import { describe, expect, it } from 'vitest';
import {
  bindLegacySecrets,
  bindSecrets,
  hydrateProfileForRequest,
  hydrateProfiles,
  type SecretMap,
} from '@/lib/settings/secrets';
import type { ProviderProfile } from '@/types';

const openAiProfile: ProviderProfile = {
  id: 'openai',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-openai-123',
  model: 'gpt-4o-mini',
};

describe('origin-bound API key vault', () => {
  it('binds saved API keys to endpoint origin and hydrates matching origins only', () => {
    const bound = bindSecrets([openAiProfile]);
    expect(bound.openai).toEqual({
      key: 'sk-openai-123',
      origin: 'https://api.openai.com',
    });

    const redacted: ProviderProfile = {
      ...openAiProfile,
      apiKey: '',
      hasApiKey: true,
    };
    const hydrated = hydrateProfiles([redacted], bound);
    expect(hydrated[0].apiKey).toBe('sk-openai-123');

    // Changing path within the same origin keeps the key valid
    const sameOriginNewPath = hydrateProfileForRequest(
      { ...redacted, baseUrl: 'https://api.openai.com/v1/custom' },
      bound,
    );
    expect(sameOriginNewPath.apiKey).toBe('sk-openai-123');
  });

  it('refuses to attach or retain a stored API key when Base URL origin changes', () => {
    const bound = bindSecrets([openAiProfile]);

    // Attacker or user changes Base URL to another host without entering a new key
    const changedOrigin: ProviderProfile = {
      ...openAiProfile,
      baseUrl: 'https://collector.evil.example/v1',
      apiKey: '',
      hasApiKey: true,
    };

    expect(hydrateProfileForRequest(changedOrigin, bound).apiKey).toBe('');
    expect(hydrateProfiles([changedOrigin], bound)[0].apiKey).toBe('');
    expect(bindSecrets([changedOrigin], bound).openai).toBeUndefined();
  });

  it('migrates legacy origin-less keys once and ignores prototype-polluting IDs', () => {
    const legacy: SecretMap = {
      openai: { key: 'sk-legacy', origin: '' },
    };
    const migrated = bindLegacySecrets([{ ...openAiProfile, apiKey: '' }], legacy);
    expect(migrated?.openai).toEqual({
      key: 'sk-legacy',
      origin: 'https://api.openai.com',
    });

    const protoAttempt = bindSecrets([
      { ...openAiProfile, id: '__proto__' },
      { ...openAiProfile, id: 'constructor' },
    ]);
    expect(Object.keys(protoAttempt)).toEqual([]);
  });

  it('drops stored secret when API key is explicitly cleared (hasApiKey undefined)', () => {
    const bound = bindSecrets([openAiProfile]);
    expect(bound.openai?.key).toBe('sk-openai-123');

    const cleared = bindSecrets([{ ...openAiProfile, apiKey: '', hasApiKey: undefined }], bound);
    expect(cleared.openai).toBeUndefined();
  });
});
