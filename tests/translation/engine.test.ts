import { describe, expect, it } from 'vitest';
import {
  formatProfileOptionLabel,
  getEngineLabel,
  getEngineScopeKey,
  getReadyProfiles,
  getSelectedEngineOptionValue,
  resolveEngine,
  resolveEngineSelectionPatch,
  resolveLlmProfile,
} from '@/lib/translation/engine';
import { createDefaultSettings } from '@/lib/settings/defaults';
import { normalizeSettings } from '@/lib/settings/storage';
import type { ProviderProfile, UserSettings } from '@/types';

const sampleOpenRouter: ProviderProfile = {
  id: 'profile-openrouter',
  name: 'OpenRouter',
  apiFormat: 'openai',
  baseUrl: 'https://openrouter.ai/api/v1',
  apiKey: '',
  model: 'deepseek/deepseek-v3.2',
  authMode: 'bearer',
};

const sampleDeepSeek: ProviderProfile = {
  id: 'profile-deepseek',
  name: 'DeepSeek',
  apiFormat: 'openai',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  authMode: 'bearer',
};

function settingsWithSampleProfiles(): UserSettings {
  return {
    ...createDefaultSettings(),
    activeProfileId: sampleOpenRouter.id,
    profiles: [{ ...sampleOpenRouter }, { ...sampleDeepSeek }],
  };
}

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
    expect(normalized.profiles).toEqual([]);
    expect(normalized.activeProfileId).toBe('');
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
    expect(normalized.profiles).toEqual([]);
  });
});

describe('resolveEngine', () => {
  const defaults = createDefaultSettings();
  const sample = settingsWithSampleProfiles();

  it('uses the free engine when no profiles or no key is configured', () => {
    const engine = resolveEngine(defaults);
    expect(engine.kind).toBe('free');
    expect(engine.kind === 'free' && engine.engine).toBe('microsoft');
    expect(getEngineScopeKey(engine)).toBe('free:microsoft');
    expect(getEngineLabel(engine)).toBe('免费机器翻译（微软）');
  });

  it('upgrades to the LLM automatically when a key is configured', () => {
    const engine = resolveEngine(withKey(sample, ' sk-test '));
    expect(engine.kind).toBe('llm');
    expect(getEngineScopeKey(engine)).toBe(
      'llm:profile-openrouter:openai:https://openrouter.ai/api/v1:deepseek/deepseek-v3.2',
    );
    expect(getEngineLabel(engine)).toBe('OpenRouter · deepseek/deepseek-v3.2');
  });

  it('recognizes secret-isolated redacted profiles via hasApiKey and local Ollama without key', () => {
    const redactedSettings: UserSettings = {
      ...sample,
      profiles: sample.profiles.map((p) =>
        p.id === sample.activeProfileId ? { ...p, apiKey: '', hasApiKey: true } : p,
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
    expect(resolveEngine(withKey(sample, '   ')).kind).toBe('free');
  });

  it('honours "always free" mode and the chosen free engine', () => {
    const engine = resolveEngine({
      ...withKey(sample, 'sk-test'),
      translationMode: 'free',
      freeEngine: 'google',
    });
    expect(engine).toMatchObject({ kind: 'free', engine: 'google' });
    expect(getEngineLabel(engine)).toBe('免费机器翻译（谷歌）');
  });

  it('resolves an explicit profile id (e.g. the PDF viewer)', () => {
    const settings = {
      ...sample,
      profiles: sample.profiles.map((p) =>
        p.id === sampleDeepSeek.id ? { ...p, apiKey: 'k' } : p,
      ),
    };
    expect(resolveEngine(settings).kind).toBe('free');
    expect(resolveEngine(settings, sampleDeepSeek.id).kind).toBe('llm');
  });

  it('filters ready profiles, falls back for Explain mode, and disambiguates duplicate names', () => {
    const settings: UserSettings = {
      ...sample,
      translationMode: 'free',
      activeProfileId: sampleOpenRouter.id, // unconfigured
      profiles: [
        sampleOpenRouter,
        { ...sampleDeepSeek, id: 'ds-1', hasApiKey: true, model: 'deepseek-chat' },
        { ...sampleDeepSeek, id: 'ds-2', hasApiKey: true, model: 'deepseek-reasoner' },
      ],
    };

    const ready = getReadyProfiles(settings);
    expect(ready.map((p) => p.id)).toEqual(['ds-1', 'ds-2']);
    expect(resolveLlmProfile(settings)?.id).toBe('ds-1');
    expect(formatProfileOptionLabel(ready[0], ready)).toBe('DeepSeek (deepseek-chat)');
    expect(formatProfileOptionLabel(ready[1], ready)).toBe('DeepSeek (deepseek-reasoner)');
    expect(formatProfileOptionLabel(sampleOpenRouter, [sampleOpenRouter, ready[0]])).toBe(
      'OpenRouter',
    );
  });

  it('maps unified dropdown option values cleanly without hijacking activeProfileId on unconfigured picks', () => {
    expect(getSelectedEngineOptionValue(defaults)).toBe('free:microsoft');

    const readyDeepSeek: UserSettings = {
      ...sample,
      activeProfileId: sampleDeepSeek.id,
      profiles: sample.profiles.map((p) =>
        p.id === sampleDeepSeek.id ? { ...p, hasApiKey: true } : p,
      ),
    };
    expect(getSelectedEngineOptionValue(readyDeepSeek)).toBe(`llm:${sampleDeepSeek.id}`);

    const toGoogle = resolveEngineSelectionPatch(readyDeepSeek, 'free:google');
    expect(toGoogle).toEqual({
      patch: { translationMode: 'free', freeEngine: 'google' },
      needsKeySetup: false,
    });
    const afterGoogle = { ...readyDeepSeek, ...toGoogle!.patch };
    expect(getSelectedEngineOptionValue(afterGoogle)).toBe('free:google');
    expect(resolveEngine(afterGoogle)).toMatchObject({ kind: 'free', engine: 'google' });

    const backToLlm = resolveEngineSelectionPatch(afterGoogle, `llm:${sampleDeepSeek.id}`);
    expect(backToLlm).toEqual({
      patch: { translationMode: 'auto', activeProfileId: sampleDeepSeek.id },
      needsKeySetup: false,
    });

    // Selecting an unconfigured profile does NOT overwrite activeProfileId
    const unconfiguredPick = resolveEngineSelectionPatch(
      readyDeepSeek,
      `llm:${sampleOpenRouter.id}`,
    );
    expect(unconfiguredPick).toEqual({
      patch: {},
      needsKeySetup: true,
    });
  });
});
