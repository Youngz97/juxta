import { describe, expect, it } from 'vitest';
import { createDefaultSettings } from '@/lib/settings/defaults';
import {
  exportProfileTemplate,
  hydrateSettingsWithSecrets,
  normalizeSettings,
  parseProfileTemplates,
  stripSecretsFromSettings,
} from '@/lib/settings/storage';
import type { ProviderProfile } from '@/types';

describe('secret isolation & template transfer', () => {
  it('strips plaintext API keys while preserving hasApiKey flag and hydrates back cleanly', () => {
    const base = createDefaultSettings();
    const withKeys = {
      ...base,
      profiles: base.profiles.map((p, i) => (i === 0 ? { ...p, apiKey: 'sk-or-secret' } : p)),
    };

    const { redacted, extractedSecrets, hadInlineSecrets } = stripSecretsFromSettings(withKeys);
    expect(hadInlineSecrets).toBe(true);
    expect(extractedSecrets[base.profiles[0].id]).toBe('sk-or-secret');
    expect(redacted.profiles[0].apiKey).toBe('');
    expect(redacted.profiles[0].hasApiKey).toBe(true);
    expect(redacted.profiles[1].hasApiKey).toBeUndefined();

    const hydrated = hydrateSettingsWithSecrets(redacted, extractedSecrets);
    expect(hydrated.profiles[0].apiKey).toBe('sk-or-secret');
  });

  it('exports provider template without apiKey and imports safely', () => {
    const profile: ProviderProfile = {
      id: 'corp-1',
      name: 'Acme AI Gateway',
      apiFormat: 'openai',
      baseUrl: 'https://ai.acme.example/v1?api-version=2024-06-01&key=leaked-query-secret',
      exactEndpoint: true,
      apiKey: 'sk-must-not-leak',
      model: 'acme-fast-v2',
      authMode: 'custom-header',
      authHeaderName: 'X-Acme-Key',
      customHeaders: {
        'X-Tenant': 'search',
        Authorization: 'Bearer leaked-bearer',
        Cookie: 'session=leaked',
        'X-Cookie': 'sid=leaked-xcookie',
        'X-Session-Id': 'leaked-session-id',
        'X-Custom-Opaque': 'Bearer demo-val',
        'X-Acme-Key': 'leaked-auth-header',
        'X-Session-Token': 'leaked-token',
      },
      extraBody: { enable_thinking: false },
      inputPricePerMillion: 0.2,
      outputPricePerMillion: 0.8,
    };

    const json = exportProfileTemplate(profile);
    expect(json).not.toContain('sk-must-not-leak');
    expect(json).not.toContain('leaked-query-secret');
    expect(json).not.toContain('leaked-bearer');
    expect(json).not.toContain('session=leaked');
    expect(json).not.toContain('leaked-xcookie');
    expect(json).not.toContain('leaked-session-id');
    expect(json).not.toContain('demo-val');
    expect(json).not.toContain('leaked-auth-header');
    expect(json).not.toContain('leaked-token');

    const imported = parseProfileTemplates(json);
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      name: 'Acme AI Gateway',
      apiFormat: 'openai',
      baseUrl: 'https://ai.acme.example/v1?api-version=2024-06-01',
      exactEndpoint: true,
      apiKey: '',
      model: 'acme-fast-v2',
      authMode: 'custom-header',
      authHeaderName: 'X-Acme-Key',
      customHeaders: { 'X-Tenant': 'search' },
      extraBody: { enable_thinking: false },
      inputPricePerMillion: 0.2,
      outputPricePerMillion: 0.8,
    });
  });

  it('rejects non-http URLs when importing templates and sanitizes corrupted storage fields', () => {
    expect(() =>
      parseProfileTemplates(JSON.stringify({ name: 'Bad', baseUrl: 'javascript:alert(1)', model: 'x' })),
    ).toThrow();

    const normalized = normalizeSettings({
      targetLang: 'invalid' as never,
      displayMode: 'broken' as never,
      profiles: [
        {
          id: 'p1',
          name: 'Partial',
          baseUrl: undefined as never,
          apiKey: undefined as never,
          model: undefined as never,
          inputPricePerMillion: -5,
        },
      ],
    });
    expect(normalized.targetLang).toBe('zh-CN');
    expect(normalized.displayMode).toBe('bilingual');
    expect(normalized.theme).toBe('clean');
    expect(createDefaultSettings().theme).toBe('clean');
    expect(normalized.profiles[0].baseUrl).toBe('');
    expect(normalized.profiles[0].apiKey).toBe('');
    expect(normalized.profiles[0].inputPricePerMillion).toBeUndefined();
  });
});
