import { describe, expect, it } from 'vitest';
import {
  createEmptyUsage,
  estimateCostUsd,
  estimateTextTokens,
  formatUsageSummary,
  mergeUsage,
} from '@/lib/translation/usage';
import type { ProviderProfile } from '@/types';

describe('usage-tracker', () => {
  const deepseek: ProviderProfile = {
    id: 'ds',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-chat',
  };

  const ollama: ProviderProfile = {
    id: 'ol',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    model: 'qwen2.5:7b',
  };

  const freeMs: ProviderProfile = {
    id: 'ms',
    name: '微软免费翻译',
    baseUrl: 'free://microsoft-free',
    apiKey: '',
    model: 'microsoft-free',
  };

  it('estimates tokens and costs transparently across cloud LLM, local Ollama, and free engines', () => {
    expect(estimateTextTokens('Hello world from Juxta')).toBeGreaterThan(0);
    expect(estimateCostUsd(deepseek, 1000, 500)).toBeGreaterThan(0);
    expect(estimateCostUsd(ollama, 1000, 500)).toBe(0);
    expect(estimateCostUsd(freeMs, 1000, 500)).toBe(0);

    const acc = mergeUsage(createEmptyUsage('DeepSeek', false), {
      promptTokens: 1200,
      completionTokens: 600,
      totalTokens: 1800,
      estimatedCostUsd: estimateCostUsd(deepseek, 1200, 600),
      requests: 1,
    });
    expect(formatUsageSummary(acc)).toContain('1.8k tok');
    expect(formatUsageSummary(createEmptyUsage('微软免费翻译', true))).toContain('¥0');
  });
});
