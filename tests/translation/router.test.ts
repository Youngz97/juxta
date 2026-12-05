import { describe, expect, it, vi } from 'vitest';
import { createFreeEngineClient, type FetchLike } from '@/lib/free-engines/web-engines';
import { createDefaultSettings } from '@/lib/settings/defaults';
import { MemoryCacheBackend, TieredTranslationCache } from '@/lib/translation/cache';
import { createTranslationRouter, resolveEngine } from '@/lib/translation/engine';
import type { BatchTranslator, ItemUpdate } from '@/lib/translation/service';
import type { UserSettings } from '@/types';

/** 模拟微软端点：译文 = 「微软:」+ 原文 */
function createMicrosoftFetch() {
  return vi.fn<FetchLike>(async (url, init) => {
    if (!url.startsWith('https://edge.microsoft.com/')) {
      return new Response('unexpected', { status: 404 });
    }
    const texts = JSON.parse(String(init?.body)) as string[];
    return new Response(
      JSON.stringify(texts.map((t) => ({ translations: [{ text: `微软:${t}` }] }))),
      { status: 200 },
    );
  });
}

function setup() {
  const fetchImpl = createMicrosoftFetch();
  const client = createFreeEngineClient({ fetchImpl });
  const llm = vi.fn<BatchTranslator>(async ({ items, onUpdate }) => {
    for (const item of items) onUpdate({ id: item.id, text: `模型:${item.text}`, done: true });
  });
  const router = createTranslationRouter({
    cache: new TieredTranslationCache(new MemoryCacheBackend()),
    llm: { translateBatch: llm, scopeFor: (p, lang) => `llm|${p.baseUrl}|${p.model}|${lang}` },
    freeEngines: {
      microsoft: client.createBatchTranslator('microsoft'),
      google: client.createBatchTranslator('google'),
      chrome: client.createBatchTranslator('microsoft'),
    },
  });
  return { router, fetchImpl, llm };
}

async function run(router: ReturnType<typeof setup>['router'], settings: UserSettings, text: string) {
  const updates: ItemUpdate[] = [];
  const result = await router.translate(resolveEngine(settings), {
    items: [{ id: 1, text }],
    targetLang: 'zh-CN',
    signal: new AbortController().signal,
    onUpdate: (u) => updates.push(u),
  });
  return { result, final: updates.filter((u) => u.done).map((u) => u.text) };
}

const noKey = createDefaultSettings();
const withKey: UserSettings = {
  ...noKey,
  activeProfileId: 'test-llm',
  profiles: [
    {
      id: 'test-llm',
      name: 'OpenRouter',
      apiFormat: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-test',
      model: 'deepseek/deepseek-v3.2',
      authMode: 'bearer',
    },
  ],
};

describe('translation router', () => {
  it('routes to the free engine without a key', async () => {
    const { router, fetchImpl, llm } = setup();
    const { final } = await run(router, noKey, 'Hello {{L0}}world{{/L0}}');
    expect(final).toEqual(['微软:Hello world']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(llm).not.toHaveBeenCalled();
  });

  it('routes to the LLM once a key is configured', async () => {
    const { router, fetchImpl, llm } = setup();
    const { final } = await run(router, withKey, 'Hello');
    expect(final).toEqual(['模型:Hello']);
    expect(llm).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never mixes free-engine and LLM results in the cache', async () => {
    const { router, fetchImpl, llm } = setup();

    expect((await run(router, noKey, 'Same text')).final).toEqual(['微软:Same text']);
    // 同一原文改用大模型：不能命中机翻缓存
    expect((await run(router, withKey, 'Same text')).final).toEqual(['模型:Same text']);
    expect(llm).toHaveBeenCalledTimes(1);

    // 回到机翻：命中机翻自己的缓存，不再请求
    const again = await run(router, noKey, 'Same text');
    expect(again.final).toEqual(['微软:Same text']);
    expect(again.result.cacheHits).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps Microsoft and Google caches apart', async () => {
    const { router, fetchImpl } = setup();
    await run(router, noKey, 'Hi');
    // 谷歌端点在模拟里不可用：说明没有误用微软的缓存，而是真的去请求了谷歌
    await expect(run(router, { ...noKey, freeEngine: 'google' }, 'Hi')).rejects.toThrow('谷歌翻译');
    expect(fetchImpl.mock.calls.some(([url]) => url.includes('google'))).toBe(true);
  });
});
