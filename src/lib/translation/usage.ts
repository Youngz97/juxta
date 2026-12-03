import { getUiLocale, t } from '@/lib/i18n';
import { isLoopbackUrl } from '@/lib/llm/transport';
import type { ProviderProfile, UsageMetrics } from '@/types';

export const GLOBAL_USAGE_STORAGE_KEY = 'juxta_global_usage_v1';

interface ModelPrice {
  pattern: RegExp;
  inputPerMillion: number;
  outputPerMillion: number;
}

const MODEL_PRICES: ModelPrice[] = [
  { pattern: /deepseek.*reasoner|deepseek-r1/i, inputPerMillion: 0.55, outputPerMillion: 2.19 },
  { pattern: /deepseek/i, inputPerMillion: 0.27, outputPerMillion: 1.1 },
  { pattern: /gpt-4o-mini|gpt-4\.1-mini|gpt-4\.1-nano|gpt-5.*nano/i, inputPerMillion: 0.15, outputPerMillion: 0.6 },
  { pattern: /gpt-4o|gpt-4\.1/i, inputPerMillion: 2.5, outputPerMillion: 10.0 },
  { pattern: /claude.*haiku/i, inputPerMillion: 0.8, outputPerMillion: 4.0 },
  { pattern: /claude.*sonnet/i, inputPerMillion: 3.0, outputPerMillion: 15.0 },
  { pattern: /gemini.*flash/i, inputPerMillion: 0.1, outputPerMillion: 0.4 },
  { pattern: /gemini.*pro/i, inputPerMillion: 1.25, outputPerMillion: 5.0 },
  { pattern: /qwen.*turbo|qwen.*flash/i, inputPerMillion: 0.08, outputPerMillion: 0.2 },
  { pattern: /qwen/i, inputPerMillion: 0.3, outputPerMillion: 0.9 },
];

export { isLoopbackUrl };

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const cjk = text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const rest = Math.max(0, text.length - cjk);
  return Math.max(1, Math.ceil(cjk * 0.85 + rest / 3.8));
}

export function estimateCostUsd(
  profile: ProviderProfile,
  promptTokens: number,
  completionTokens: number,
): number {
  if (!/^https?:/i.test(profile.baseUrl.trim())) return 0;
  if (isLoopbackUrl(profile.baseUrl)) return 0;

  let inputRate = profile.inputPricePerMillion;
  let outputRate = profile.outputPricePerMillion;

  if (inputRate === undefined || outputRate === undefined) {
    const matched = MODEL_PRICES.find((p) => p.pattern.test(profile.model));
    inputRate = inputRate ?? matched?.inputPerMillion ?? 0.3;
    outputRate = outputRate ?? matched?.outputPerMillion ?? 1.0;
  }

  return (promptTokens * inputRate + completionTokens * outputRate) / 1_000_000;
}

export function createEmptyUsage(engineLabel?: string, isFreeEngine?: boolean): UsageMetrics {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    requests: 0,
    cacheHits: 0,
    estimated: false,
    engineLabel,
    isFreeEngine,
  };
}

export function mergeUsage(base: UsageMetrics, delta: Partial<UsageMetrics>): UsageMetrics {
  const promptTokens = base.promptTokens + (delta.promptTokens ?? 0);
  const completionTokens = base.completionTokens + (delta.completionTokens ?? 0);
  const totalTokens =
    base.totalTokens +
    (delta.totalTokens ?? (delta.promptTokens ?? 0) + (delta.completionTokens ?? 0));
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedCostUsd: base.estimatedCostUsd + (delta.estimatedCostUsd ?? 0),
    requests: base.requests + (delta.requests ?? 0),
    cacheHits: base.cacheHits + (delta.cacheHits ?? 0),
    estimated: base.estimated || Boolean(delta.estimated),
    engineLabel: delta.engineLabel ?? base.engineLabel,
    isFreeEngine: delta.isFreeEngine ?? base.isFreeEngine,
  };
}

export function formatUsageSummary(usage: UsageMetrics | undefined): string {
  if (!usage) return '';
  const isZh = getUiLocale() === 'zh-CN';
  const zeroCost = isZh ? '¥0' : '$0';
  if (usage.isFreeEngine && usage.totalTokens === 0) {
    return `${usage.engineLabel || t('usage.freeEngine')} · ${zeroCost}`;
  }
  if (usage.totalTokens === 0 && usage.cacheHits > 0) {
    return t('usage.cacheHits', { count: usage.cacheHits });
  }
  const tokensStr =
    usage.totalTokens >= 1000
      ? `${(usage.totalTokens / 1000).toFixed(1)}k`
      : String(usage.totalTokens);
  let costStr: string;
  if (usage.estimatedCostUsd === 0) {
    costStr = zeroCost;
  } else if (isZh) {
    const cny = usage.estimatedCostUsd * 7.25;
    costStr = cny < 0.001 ? '<¥0.001' : `≈¥${cny.toFixed(3)}`;
  } else {
    const usd = usage.estimatedCostUsd;
    costStr = usd < 0.0005 ? '<$0.001' : `≈$${usd.toFixed(3)}`;
  }
  const prefix = usage.estimated ? '~' : '';
  return `${prefix}${tokensStr} tok · ${costStr}`;
}

/** Persistent global usage accumulator backed by `chrome.storage.local` with debounced writes. */
export function createGlobalUsageStore() {
  let current: UsageMetrics = createEmptyUsage(t('common.all'), false);
  let loaded: Promise<void> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const ensureLoaded = (): Promise<void> => {
    loaded ??= chrome.storage.local
      .get(GLOBAL_USAGE_STORAGE_KEY)
      .then((res) => {
        const stored = res[GLOBAL_USAGE_STORAGE_KEY] as Partial<UsageMetrics> | undefined;
        if (stored && typeof stored === 'object') {
          current = mergeUsage(createEmptyUsage(t('common.all'), false), stored);
        }
      })
      .catch(() => {});
    return loaded;
  };

  return {
    async get(): Promise<UsageMetrics> {
      await ensureLoaded();
      return current;
    },

    record(delta: Partial<UsageMetrics> | undefined): void {
      if (!delta) return;
      ensureLoaded().then(() => {
        current = mergeUsage(current, delta);
        if (saveTimer) return;
        saveTimer = setTimeout(() => {
          saveTimer = null;
          chrome.storage.local.set({ [GLOBAL_USAGE_STORAGE_KEY]: current }).catch(() => {});
        }, 1200);
      });
    },

    async reset(): Promise<UsageMetrics> {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      current = createEmptyUsage(t('common.all'), false);
      loaded = Promise.resolve();
      await chrome.storage.local.set({ [GLOBAL_USAGE_STORAGE_KEY]: current }).catch(() => {});
      return current;
    },
  };
}
