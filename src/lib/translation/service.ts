import { abortError, isRateLimitError } from '@/lib/http';
import { buildCacheKey, type TieredTranslationCache } from '@/lib/translation/cache';
import { createEmptyUsage, mergeUsage } from '@/lib/translation/usage';
import type {
  BatchItemInput,
  GlossaryEntry,
  ItemUpdate,
  ProviderProfile,
  TargetLanguage,
  TranslationContext,
  TranslationScene,
  UsageMetrics,
} from '@/types';

export type { ItemUpdate } from '@/types';

/** 实际调用模型的批量翻译函数（流式回调） */
export type BatchTranslator = (args: {
  items: BatchItemInput[];
  targetLang: TargetLanguage;
  context?: TranslationContext;
  scene?: TranslationScene;
  glossary?: GlossaryEntry[];
  profile: ProviderProfile;
  signal: AbortSignal;
  onUpdate: (update: ItemUpdate) => void;
  /** 每次模型调用结束时上报用量（机器翻译可不调用） */
  onUsage?: (usage: Partial<UsageMetrics>) => void;
}) => Promise<void>;

export interface TranslateJob {
  items: BatchItemInput[];
  targetLang: TargetLanguage;
  profile: ProviderProfile;
  signal: AbortSignal;
  /** 数值越小越优先（如：视口内 / 播放头附近 = 0，预取 = 10） */
  priority?: number;
  /** 跳过缓存读取（「重新翻译」），结果仍会写回缓存 */
  bypassCache?: boolean;
  /** 只用于提示词，不参与缓存键 */
  context?: TranslationContext;
  /** 场景：不同场景提示词不同，缓存分开 */
  scene?: TranslationScene;
  /** 本次请求的不可变术语表快照，避免排队期间全局状态变更造成缓存投毒 */
  glossary?: GlossaryEntry[];
  onUpdate: (update: ItemUpdate) => void;
}

export interface TranslateJobResult {
  cacheHits: number;
  sharedInFlight: number;
  requested: number;
  usage: UsageMetrics;
}

interface InFlightEntry {
  promise: Promise<string | null>;
  resolve: (value: string | null) => void;
  listeners: Set<(update: { text: string; done: boolean }) => void>;
}

/**
 * 带优先级与取消的信号量：控制跨标签页的全局并发模型请求数
 */
export class PrioritySemaphore {
  private active = 0;
  private seq = 0;
  private currentLimit: number;
  private consecutiveSuccesses = 0;
  private waiters: Array<{
    priority: number;
    seq: number;
    grant: () => void;
  }> = [];

  constructor(private readonly max: number) {
    this.currentLimit = Math.max(1, max);
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.waiters.length;
  }

  /** 当前实际生效的并发上限（遇到 429 会临时调低） */
  get effectiveLimit(): number {
    return this.currentLimit;
  }

  /** 遇到 429：并发减半，避免把服务商打到持续限流 */
  onRateLimit(): void {
    this.consecutiveSuccesses = 0;
    this.currentLimit = Math.max(1, Math.floor(this.currentLimit / 2));
  }

  /** 连续 4 次成功后并发 +1，逐步恢复到上限 */
  onSuccess(): void {
    if (this.currentLimit >= this.max) return;
    this.consecutiveSuccesses++;
    if (this.consecutiveSuccesses >= 4) {
      this.consecutiveSuccesses = 0;
      this.currentLimit = Math.min(this.max, this.currentLimit + 1);
      this.grantWaiters();
    }
  }

  acquire(priority = 0, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));

    if (this.active < this.currentLimit && this.waiters.length === 0) {
      this.active++;
      return Promise.resolve(this.createRelease());
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        priority,
        seq: this.seq++,
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          this.active++;
          resolve(this.createRelease());
        },
      };
      const onAbort = () => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(abortReason(signal));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
      this.waiters.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    });
  }

  private grantWaiters(): void {
    while (this.active < this.currentLimit && this.waiters.length > 0) {
      const next = this.waiters.shift();
      next?.grant();
    }
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.grantWaiters();
    };
  }
}

const abortReason = abortError;

/**
 * 后台统一翻译服务：
 * 1. 先查持久缓存，命中段落立即返回；
 * 2. 同一批次内相同原文只翻一次；跨标签页正在翻译的相同原文直接复用结果；
 * 3. 其余段落经全局优先级信号量限流后调用模型，完成后写回缓存。
 */
export class TranslationService {
  private readonly semaphore: PrioritySemaphore;
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(
    private readonly options: {
      cache: TieredTranslationCache;
      translateBatch: BatchTranslator;
      /** 缓存作用域：同一模型、同一目标语言、同一 Prompt/术语表版本共享缓存 */
      scopeFor: (
        profile: ProviderProfile,
        targetLang: TargetLanguage,
        scene?: TranslationScene,
        glossary?: GlossaryEntry[],
      ) => string;
      maxConcurrent?: number;
    },
  ) {
    this.semaphore = new PrioritySemaphore(options.maxConcurrent ?? 6);
  }

  get stats(): { active: number; pending: number; inFlight: number; effectiveLimit: number } {
    return {
      active: this.semaphore.activeCount,
      pending: this.semaphore.pendingCount,
      inFlight: this.inFlight.size,
      effectiveLimit: this.semaphore.effectiveLimit,
    };
  }

  clearCache(): Promise<void> {
    return this.options.cache.clear();
  }

  async translate(job: TranslateJob): Promise<TranslateJobResult> {
    const { items, targetLang, profile, signal, onUpdate } = job;
    const scope = this.options.scopeFor(profile, targetLang, job.scene, job.glossary);

    // 按缓存键聚合相同原文
    const groups = new Map<string, { text: string; ids: number[] }>();
    for (const item of items) {
      const key = buildCacheKey(scope, item.text);
      const group = groups.get(key);
      if (group) group.ids.push(item.id);
      else groups.set(key, { text: item.text, ids: [item.id] });
    }

    const emit = (ids: number[], text: string, done: boolean) => {
      if (signal.aborted) return;
      for (const id of ids) onUpdate({ id, text, done });
    };

    // 1. 缓存
    let cacheHits = 0;
    if (!job.bypassCache) {
      const hits = await this.options.cache.getMany([...groups.keys()]);
      if (signal.aborted) throw abortReason(signal);
      for (const [key, text] of hits) {
        const group = groups.get(key);
        if (!group) continue;
        emit(group.ids, text, true);
        cacheHits += group.ids.length;
        groups.delete(key);
      }
    }

    // 2. 复用其他请求中正在翻译的相同原文（支持 abort 立即退出、不重复发 done、Leader 失败自动兜底重翻）
    let sharedInFlight = 0;
    const followers: Array<Promise<{ key: string; group: { text: string; ids: number[] }; ok: boolean }>> = [];
    if (!job.bypassCache) {
      for (const [key, group] of [...groups]) {
        const entry = this.inFlight.get(key);
        if (!entry) continue;
        groups.delete(key);
        sharedInFlight += group.ids.length;

        let deliveredDone = false;
        const listener = (update: { text: string; done: boolean }) => {
          if (update.done) deliveredDone = true;
          emit(group.ids, update.text, update.done);
        };
        entry.listeners.add(listener);

        followers.push(
          new Promise((resolve, reject) => {
            const cleanup = () => {
              entry.listeners.delete(listener);
              signal.removeEventListener('abort', onAbort);
            };
            const onAbort = () => {
              cleanup();
              reject(abortReason(signal));
            };
            if (signal.aborted) {
              onAbort();
              return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
            entry.promise.then((final) => {
              cleanup();
              if (signal.aborted) {
                reject(abortReason(signal));
                return;
              }
              if (final !== null) {
                if (!deliveredDone) emit(group.ids, final, true);
                resolve({ key, group, ok: true });
              } else {
                // Leader 被取消或失败：回退由当前请求接管翻译
                resolve({ key, group, ok: false });
              }
            });
          }),
        );
      }
    }

    // 3. 剩余原文由本请求负责翻译
    let requested = [...groups.values()].reduce((n, g) => n + g.ids.length, 0);
    let usage = createEmptyUsage();
    if (groups.size > 0) {
      usage = await this.translateAsLeader(job, groups, emit);
    }

    const followerResults = await Promise.all(followers);
    const failedFollows = new Map<string, { text: string; ids: number[] }>();
    for (const res of followerResults) {
      if (!res.ok) {
        failedFollows.set(res.key, res.group);
        sharedInFlight -= res.group.ids.length;
      }
    }
    if (failedFollows.size > 0 && !signal.aborted) {
      requested += [...failedFollows.values()].reduce((n, g) => n + g.ids.length, 0);
      const retryUsage = await this.translateAsLeader(job, failedFollows, emit);
      usage = mergeUsage(usage, retryUsage);
    }

    usage = mergeUsage(usage, { cacheHits });
    return { cacheHits, sharedInFlight, requested, usage };
  }

  private async translateAsLeader(
    job: TranslateJob,
    groups: Map<string, { text: string; ids: number[] }>,
    emit: (ids: number[], text: string, done: boolean) => void,
  ): Promise<UsageMetrics> {
    const { targetLang, profile, signal } = job;
    const owned = new Map<number, { key: string; ids: number[]; entry: InFlightEntry }>();
    const leaderItems: BatchItemInput[] = [];

    for (const [key, group] of groups) {
      let resolve!: (value: string | null) => void;
      const promise = new Promise<string | null>((r) => {
        resolve = r;
      });
      const entry: InFlightEntry = { promise, resolve, listeners: new Set() };
      // bypassCache 时可能已有同键请求在进行，不覆盖它
      if (!this.inFlight.has(key)) this.inFlight.set(key, entry);
      const representativeId = group.ids[0];
      owned.set(representativeId, { key, ids: group.ids, entry });
      leaderItems.push({ id: representativeId, text: group.text });
    }

    const settled = new Set<number>();
    const cacheWrites: Array<[string, string]> = [];
    let release: (() => void) | null = null;
    let usage = createEmptyUsage();

    try {
      release = await this.semaphore.acquire(job.priority ?? 0, signal);
      await this.options.translateBatch({
        items: leaderItems,
        targetLang,
        context: job.context,
        scene: job.scene,
        glossary: job.glossary,
        profile,
        signal,
        onUsage: (u) => {
          usage = mergeUsage(usage, u);
        },
        onUpdate: (update) => {
          const own = owned.get(update.id);
          if (!own || settled.has(update.id)) return;
          emit(own.ids, update.text, update.done);
          for (const listener of own.entry.listeners) {
            listener({ text: update.text, done: update.done });
          }
          if (update.done) {
            settled.add(update.id);
            cacheWrites.push([own.key, update.text]);
            own.entry.resolve(update.text);
          }
        },
      });
      this.semaphore.onSuccess();
      return usage;
    } catch (err) {
      if (isRateLimitError(err)) this.semaphore.onRateLimit();
      throw err;
    } finally {
      release?.();
      for (const [id, own] of owned) {
        if (!settled.has(id)) own.entry.resolve(null);
        if (this.inFlight.get(own.key) === own.entry) this.inFlight.delete(own.key);
      }
      if (cacheWrites.length > 0) {
        await this.options.cache.setMany(cacheWrites);
      }
    }
  }
}
