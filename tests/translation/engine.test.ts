import { describe, expect, it } from 'vitest';
import {
  getEngineLabel,
  getEngineScopeKey,
  getSelectedEngineOptionValue,
  resolveEngine,
  resolveEngineSelectionPatch,
} from '@/lib/translation/engine';
import { createDefaultSettings } from '@/lib/settings/defaults';
import { normalizeSettings } from '@/lib/settings/storage';
import type { UserSettings } from '@/types';

function withKey(settings: UserSettings, apiKey: string): UserSettings {
  return {
    ...settings,
    profiles: settings.profiles.map((p) =>
      p.id === settings.activeProfileId ? { ...p, apiKey } : p,
    ),
  };
}

describe('normalizeSettings (free engine fields)', () => {
  it('defaults to auto + microsoft for legacy settings without the new fields', () => {
    const legacy = { ...createDefaultSettings() } as Partial<UserSettings>;
    delete legacy.translationMode;
    delete legacy.freeEngine;
    const normalized = normalizeSettings(legacy);
    expect(normalized.translationMode).toBe('auto');
    expect(normalized.freeEngine).toBe('microsoft');
    // 其他旧字段保持不变
    expect(normalized.profiles).toEqual(legacy.profiles);
    expect(normalized.activeProfileId).toBe(legacy.activeProfileId);
  });

  it('keeps valid values and rejects invalid ones', () => {
    const valid = normalizeSettings({
      ...createDefaultSettings(),
      translationMode: 'free',
      freeEngine: 'google',
    });
    expect(valid.translationMode).toBe('free');
    expect(valid.freeEngine).toBe('google');

    const invalid = normalizeSettings({
      ...createDefaultSettings(),
      translationMode: 'llm' as never,
      freeEngine: 'deepl' as never,
    });
    expect(invalid.translationMode).toBe('auto');
    expect(invalid.freeEngine).toBe('microsoft');
  });

  it('fills defaults for empty storage', () => {
    const normalized = normalizeSettings(undefined);
    expect(normalized.translationMode).toBe('auto');
    expect(normalized.freeEngine).toBe('microsoft');
  });
});

describe('resolveEngine', () => {
  const defaults = createDefaultSettings();

  it('uses the free engine when the active profile has no key', () => {
    const engine = resolveEngine(defaults);
    expect(engine.kind).toBe('free');
    expect(engine.kind === 'free' && engine.engine).toBe('microsoft');
    expect(getEngineScopeKey(engine)).toBe('free:microsoft');
    expect(getEngineLabel(engine)).toBe('免费机器翻译（微软）');
  });

  it('upgrades to the LLM automatically when a key is configured', () => {
    const engine = resolveEngine(withKey(defaults, ' sk-test '));
    expect(engine.kind).toBe('llm');
    expect(getEngineScopeKey(engine)).toBe(
      'llm:preset-openrouter:openai:https://openrouter.ai/api/v1:deepseek/deepseek-v3.2',
    );
    expect(getEngineLabel(engine)).toBe('OpenRouter · deepseek/deepseek-v3.2');
  });

  it('recognizes secret-isolated redacted profiles via hasApiKey and local Ollama without key', () => {
    const redactedSettings: UserSettings = {
      ...defaults,
      profiles: defaults.profiles.map((p) =>
        p.id === defaults.activeProfileId ? { ...p, apiKey: '', hasApiKey: true } : p,
      ),
    };
    expect(resolveEngine(redactedSettings).kind).toBe('llm');

    const ollamaSettings: UserSettings = {
      ...defaults,
      activeProfileId: 'ollama-local',
      profiles: [
        {
          id: 'ollama-local',
          name: 'Ollama',
          baseUrl: 'http://localhost:11434/v1',
          apiKey: '',
          model: 'qwen2.5:7b',
        },
      ],
    };
    expect(resolveEngine(ollamaSettings).kind).toBe('llm');
  });

  it('treats whitespace-only keys as missing', () => {
    expect(resolveEngine(withKey(defaults, '   ')).kind).toBe('free');
  });

  it('honours "always free" mode and the chosen free engine', () => {
    const engine = resolveEngine({
      ...withKey(defaults, 'sk-test'),
      translationMode: 'free',
      freeEngine: 'google',
    });
    expect(engine).toMatchObject({ kind: 'free', engine: 'google' });
    expect(getEngineLabel(engine)).toBe('免费机器翻译（谷歌）');
  });

  it('resolves an explicit profile id (e.g. the PDF viewer)', () => {
    const settings = {
      ...defaults,
      profiles: defaults.profiles.map((p) =>
        p.id === 'preset-deepseek' ? { ...p, apiKey: 'k' } : p,
      ),
    };
    expect(resolveEngine(settings).kind).toBe('free');
    expect(resolveEngine(settings, 'preset-deepseek').kind).toBe('llm');
  });

  it('maps unified dropdown option values cleanly between free engines and BYOK profiles', () => {
    // Default keyless settings show free:microsoft as active
    expect(getSelectedEngineOptionValue(defaults)).toBe('free:microsoft');

    // Configured DeepSeek shows llm:preset-deepseek as active
    const readyDeepSeek: UserSettings = {
      ...defaults,
      activeProfileId: 'preset-deepseek',
      profiles: defaults.profiles.map((p) =>
        p.id === 'preset-deepseek' ? { ...p, hasApiKey: true } : p,
      ),
    };
    expect(getSelectedEngineOptionValue(readyDeepSeek)).toBe('llm:preset-deepseek');

    // Switching from LLM to free:google switches translationMode to 'free' even when keys exist
    const toGoogle = resolveEngineSelectionPatch(readyDeepSeek, 'free:google');
    expect(toGoogle).toEqual({
      patch: { translationMode: 'free', freeEngine: 'google' },
      needsKeySetup: false,
    });
    const afterGoogle = { ...readyDeepSeek, ...toGoogle!.patch };
    expect(getSelectedEngineOptionValue(afterGoogle)).toBe('free:google');
    expect(resolveEngine(afterGoogle)).toMatchObject({ kind: 'free', engine: 'google' });

    // Switching back to configured DeepSeek restores translationMode: 'auto'
    const backToLlm = resolveEngineSelectionPatch(afterGoogle, 'llm:preset-deepseek');
    expect(backToLlm).toEqual({
      patch: { translationMode: 'auto', activeProfileId: 'preset-deepseek' },
      needsKeySetup: false,
    });

    // Selecting an unconfigured profile flags needsKeySetup: true so UI opens Options on that card
    const unconfiguredPick = resolveEngineSelectionPatch(readyDeepSeek, 'llm:preset-openrouter');
    expect(unconfiguredPick).toEqual({
      patch: { translationMode: 'auto', activeProfileId: 'preset-openrouter' },
      needsKeySetup: true,
    });
  });
});
