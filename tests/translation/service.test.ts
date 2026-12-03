import { describe, expect, it, vi } from 'vitest';
import { MemoryCacheBackend, TieredTranslationCache, buildCacheKey } from '@/lib/translation/cache';
import {
  PrioritySemaphore,
  TranslationService,
  type BatchTranslator,
  type ItemUpdate,
} from '@/lib/translation/service';
import type { ProviderProfile } from '@/types';

const profile: ProviderProfile = {
  id: 'p1',
  name: 'test',
  baseUrl: 'https://example.com/v1',
  apiKey: 'k',
  model: 'm',
};

function createService(translateBatch: BatchTranslator, maxConcurrent = 6) {
  const cache = new TieredTranslationCache(new MemoryCacheBackend());
  const service = new TranslationService({
    cache,
    translateBatch,
    scopeFor: (p, lang) => `${p.baseUrl}|${p.model}|${lang}`,
    maxConcurrent,
  });
  return { service, cache };
}

const echoTranslator: BatchTranslator = async ({ items, onUpdate }) => {
  for (const item of items) {
    onUpdate({ id: item.id, text: `译:${item.text}`.slice(0, 3), done: false });
    onUpdate({ id: item.id, text: `译:${item.text}`, done: true });
  }
};

function collect(): { updates: ItemUpdate[]; onUpdate: (u: ItemUpdate) => void; final: () => Map<number, string> } {
  const updates: ItemUpdate[] = [];
  return {
    updates,
    onUpdate: (u) => updates.push(u),
    final: () => new Map(updates.filter((u) => u.done).map((u) => [u.id, u.text])),
  };
}

describe('TranslationService', () => {
  it('serves repeated requests from cache without calling the model again', async () => {
    const translateBatch = vi.fn(echoTranslator);
    const { service } = createService(translateBatch);

    const first = collect();
    const r1 = await service.translate({
      items: [{ id: 1, text: 'Hello' }, { id: 2, text: 'World' }],
      targetLang: 'zh-CN',
      profile,
      signal: new AbortController().signal,
      onUpdate: first.onUpdate,
    });
    expect(r1).toMatchObject({ cacheHits: 0, sharedInFlight: 0, requested: 2 });
    expect(first.final().get(1)).toBe('译:Hello');

    const second = collect();
    const r2 = await service.translate({
      items: [{ id: 7, text: 'Hello' }, { id: 8, text: 'World' }],
      targetLang: 'zh-CN',
      profile,
      signal: new AbortController().signal,
      onUpdate: second.onUpdate,
    });
    expect(r2.cacheHits).toBe(2);
    expect(second.final()).toEqual(new Map([[7, '译:Hello'], [8, '译:World']]));
    expect(translateBatch).toHaveBeenCalledTimes(1);
  });

  it('separates cache by target language and model', async () => {
    const translateBatch = vi.fn(echoTranslator);
    const { service } = createService(translateBatch);
    const base = { items: [{ id: 1, text: 'Hello' }], signal: new AbortController().signal, onUpdate: () => {} };
    await service.translate({ ...base, targetLang: 'zh-CN', profile });
    await service.translate({ ...base, targetLang: 'ja', profile });
    await service.translate({ ...base, targetLang: 'zh-CN', profile: { ...profile, model: 'other' } });
    expect(translateBatch).toHaveBeenCalledTimes(3);
  });

  it('translates duplicated source text only once and fans out to every id', async () => {
    const translateBatch = vi.fn(echoTranslator);
    const { service } = createService(translateBatch);
    const out = collect();
    await service.translate({
      items: [{ id: 1, text: 'Reply' }, { id: 2, text: 'Reply' }, { id: 3, text: 'Share' }],
      targetLang: 'zh-CN',
      profile,
      signal: new AbortController().signal,
      onUpdate: out.onUpdate,
    });
    expect(translateBatch.mock.calls[0][0].items.map((i) => i.text)).toEqual(['Reply', 'Share']);
    expect(out.final()).toEqual(new Map([[1, '译:Reply'], [2, '译:Reply'], [3, '译:Share']]));
  });

  it('shares an in-flight translation across concurrent requests', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => {
      finish = r;
    });
    const translateBatch = vi.fn<BatchTranslator>(async ({ items, onUpdate }) => {
      await gate;
      for (const item of items) onUpdate({ id: item.id, text: `译:${item.text}`, done: true });
    });
    const { service } = createService(translateBatch);

    const a = collect();
    const b = collect();
    const pa = service.translate({ items: [{ id: 1, text: 'Same' }], targetLang: 'zh-CN', profile, signal: new AbortController().signal, onUpdate: a.onUpdate });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const pb = service.translate({ items: [{ id: 9, text: 'Same' }], targetLang: 'zh-CN', profile, signal: new AbortController().signal, onUpdate: b.onUpdate });
    await new Promise((r) => setTimeout(r, 0));
    finish();
    const [, rb] = await Promise.all([pa, pb]);

    expect(translateBatch).toHaveBeenCalledTimes(1);
    expect(rb.sharedInFlight).toBe(1);
    expect(b.final().get(9)).toBe('译:Same');
    // Follower 不应收到两次 done: true
    expect(b.updates.filter((u) => u.id === 9 && u.done)).toHaveLength(1);
  });

  it('falls back to leader translation for follower when original leader aborts, and honors follower abort immediately', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let callNum = 0;
    const translateBatch = vi.fn<BatchTranslator>(async ({ items, signal, onUpdate }) => {
      const current = ++callNum;
      if (current === 1) {
        await firstGate;
        if (signal.aborted) throw new Error('leader aborted');
      }
      for (const item of items) onUpdate({ id: item.id, text: `译#${current}:${item.text}`, done: true });
    });
    const { service } = createService(translateBatch);

    const leaderCtrl = new AbortController();
    const followerDone = collect();
    const followerCancelCtrl = new AbortController();

    const pLeader = service.translate({
      items: [{ id: 1, text: 'RetryMe' }],
      targetLang: 'zh-CN',
      profile,
      signal: leaderCtrl.signal,
      onUpdate: () => {},
    });
    await new Promise((r) => setTimeout(r, 0));

    const pFollower1 = service.translate({
      items: [{ id: 2, text: 'RetryMe' }],
      targetLang: 'zh-CN',
      profile,
      signal: new AbortController().signal,
      onUpdate: followerDone.onUpdate,
    });
    const pFollowerCancelled = service.translate({
      items: [{ id: 3, text: 'RetryMe' }],
      targetLang: 'zh-CN',
      profile,
      signal: followerCancelCtrl.signal,
      onUpdate: () => {},
    });
    await new Promise((r) => setTimeout(r, 0));

    // 取消的 follower 立即退出，不等 leader
    followerCancelCtrl.abort(new Error('follower cancelled'));
    await expect(pFollowerCancelled).rejects.toThrow('follower cancelled');

    // Leader 取消后，存活的 follower 自动接管重翻而不丢失译文
    leaderCtrl.abort(new Error('leader aborted'));
    releaseFirst();
    await expect(pLeader).rejects.toThrow();
    const res = await pFollower1;
    expect(translateBatch).toHaveBeenCalledTimes(2);
    expect(followerDone.final().get(2)).toBe('译#2:RetryMe');
    expect(res.requested).toBe(1);
  });

  it('bypassCache forces a fresh model call and refreshes the cache', async () => {
    let version = 1;
    const translateBatch = vi.fn<BatchTranslator>(async ({ items, onUpdate }) => {
      for (const item of items) onUpdate({ id: item.id, text: `v${version}`, done: true });
    });
    const { service } = createService(translateBatch);
    const run = (bypassCache = false) => {
      const out = collect();
      return service
        .translate({ items: [{ id: 1, text: 'X' }], targetLang: 'zh-CN', profile, signal: new AbortController().signal, bypassCache, onUpdate: out.onUpdate })
        .then(() => out.final().get(1));
    };
    expect(await run()).toBe('v1');
    version = 2;
    expect(await run()).toBe('v1');
    expect(await run(true)).toBe('v2');
    expect(await run()).toBe('v2');
  });

  it('does not cache failed items and propagates model errors', async () => {
    const translateBatch = vi.fn<BatchTranslator>(async () => {
      throw new Error('HTTP 500');
    });
    const { service, cache } = createService(translateBatch);
    await expect(
      service.translate({ items: [{ id: 1, text: 'Boom' }], targetLang: 'zh-CN', profile, signal: new AbortController().signal, onUpdate: () => {} }),
    ).rejects.toThrow('HTTP 500');
    const key = buildCacheKey(`${profile.baseUrl}|${profile.model}|zh-CN`, 'Boom');
    expect((await cache.getMany([key])).size).toBe(0);
    expect(service.stats.inFlight).toBe(0);
  });
});

describe('PrioritySemaphore', () => {
  it('halves concurrency on 429 and recovers after consecutive successes', async () => {
    const sem = new PrioritySemaphore(6);
    sem.onRateLimit();
    expect(sem.effectiveLimit).toBe(3);
    sem.onRateLimit();
    sem.onRateLimit();
    expect(sem.effectiveLimit).toBe(1);
    for (let i = 0; i < 4; i++) sem.onSuccess();
    expect(sem.effectiveLimit).toBe(2);

    const r1 = await sem.acquire();
    const r2 = await sem.acquire();
    let third = false;
    const p3 = sem.acquire().then((release) => {
      third = true;
      release();
    });
    await Promise.resolve();
    expect(third).toBe(false);
    r1();
    await p3;
    expect(third).toBe(true);
    r2();
  });

  it('limits concurrency and grants waiters by priority', async () => {
    const sem = new PrioritySemaphore(1);
    const order: string[] = [];
    const r0 = await sem.acquire(0);
    const low = sem.acquire(10).then((release) => {
      order.push('low');
      release();
    });
    const high = sem.acquire(0).then((release) => {
      order.push('high');
      release();
    });
    expect(sem.pendingCount).toBe(2);
    r0();
    await Promise.all([low, high]);
    expect(order).toEqual(['high', 'low']);
    expect(sem.activeCount).toBe(0);
  });

  it('removes aborted waiters from the queue', async () => {
    const sem = new PrioritySemaphore(1);
    const release = await sem.acquire();
    const controller = new AbortController();
    const waiting = sem.acquire(0, controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(waiting).rejects.toThrow('cancelled');
    expect(sem.pendingCount).toBe(0);
    release();
    expect(sem.activeCount).toBe(0);
  });
});

describe('TieredTranslationCache', () => {
  it('falls back to memory when the persistent backend fails', async () => {
    const broken = {
      getMany: vi.fn(async () => {
        throw new Error('idb unavailable');
      }),
      setMany: vi.fn(async () => {
        throw new Error('idb unavailable');
      }),
      clear: vi.fn(async () => {}),
    };
    const cache = new TieredTranslationCache(broken);
    await cache.setMany([['k', 'v']]);
    expect((await cache.getMany(['k', 'missing'])).get('k')).toBe('v');
  });

  it('evicts least recently used entries beyond the memory limit', async () => {
    const cache = new TieredTranslationCache(null, 2);
    await cache.setMany([['a', '1'], ['b', '2']]);
    await cache.getMany(['a']);
    await cache.setMany([['c', '3']]);
    const got = await cache.getMany(['a', 'b', 'c']);
    expect([...got.keys()].sort()).toEqual(['a', 'c']);
  });
});

describe('TranslationService rate limiting and usage', () => {
  it('reports model usage and lowers concurrency after a 429', async () => {
    let calls = 0;
    const translateBatch = vi.fn<BatchTranslator>(async ({ items, onUpdate, onUsage }) => {
      calls++;
      if (calls === 1) throw new Error('HTTP 429: Too Many Requests');
      onUsage?.({ promptTokens: 100, completionTokens: 50, totalTokens: 150, estimatedCostUsd: 0.001, requests: 1 });
      for (const item of items) onUpdate({ id: item.id, text: 'ok', done: true });
    });
    const { service } = createService(translateBatch, 4);
    await expect(
      service.translate({ items: [{ id: 1, text: 'A' }], targetLang: 'zh-CN', profile, signal: new AbortController().signal, onUpdate: () => {} }),
    ).rejects.toThrow('429');
    expect(service.stats.effectiveLimit).toBe(2);

    const r = await service.translate({ items: [{ id: 2, text: 'B' }], targetLang: 'zh-CN', profile, signal: new AbortController().signal, onUpdate: () => {} });
    expect(r.usage.totalTokens).toBe(150);
    expect(r.usage.requests).toBe(1);
  });
});
