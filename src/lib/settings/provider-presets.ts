import { t } from '@/lib/i18n';
import type { ProviderApiFormat, ProviderAuthMode } from '@/types';

export interface ProviderPreset {
  key: string;
  readonly label: string;
  readonly badge: string;
  readonly description: string;
  defaultName: string;
  apiFormat: ProviderApiFormat;
  baseUrl: string;
  model: string;
  authMode: ProviderAuthMode;
  authHeaderName?: string;
  readonly baseUrlHint?: string;
}

export const API_FORMAT_OPTIONS: ReadonlyArray<{
  value: ProviderApiFormat;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: 'openai',
    get label() {
      return t('provider.format.openai');
    },
    get description() {
      return t('provider.format.openai.desc');
    },
  },
  {
    value: 'anthropic',
    get label() {
      return t('provider.format.anthropic');
    },
    get description() {
      return t('provider.format.anthropic.desc');
    },
  },
  {
    value: 'gemini',
    get label() {
      return t('provider.format.gemini');
    },
    get description() {
      return t('provider.format.gemini.desc');
    },
  },
];

export const AUTH_MODE_OPTIONS: ReadonlyArray<{
  value: ProviderAuthMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: 'bearer',
    get label() {
      return t('provider.auth.bearer');
    },
    get description() {
      return t('provider.auth.bearer.desc');
    },
  },
  {
    value: 'api-key',
    get label() {
      return t('provider.auth.apiKey');
    },
    get description() {
      return t('provider.auth.apiKey.desc');
    },
  },
  {
    value: 'x-api-key',
    get label() {
      return t('provider.auth.xApiKey');
    },
    get description() {
      return t('provider.auth.xApiKey.desc');
    },
  },
  {
    value: 'custom-header',
    get label() {
      return t('provider.auth.custom');
    },
    get description() {
      return t('provider.auth.custom.desc');
    },
  },
  {
    value: 'none',
    get label() {
      return t('provider.auth.none');
    },
    get description() {
      return t('provider.auth.none.desc');
    },
  },
];

export const PROVIDER_PRESETS: ReadonlyArray<ProviderPreset> = [
  {
    key: 'openrouter',
    label: 'OpenRouter',
    get badge() {
      return t('provider.preset.openrouter.badge');
    },
    get description() {
      return t('provider.preset.openrouter.desc');
    },
    defaultName: 'OpenRouter',
    apiFormat: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-v3.2',
    authMode: 'bearer',
    get baseUrlHint() {
      return t('provider.preset.openrouter.hint');
    },
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    get badge() {
      return t('provider.preset.openaiCompatible.badge');
    },
    get description() {
      return t('provider.preset.deepseek.desc');
    },
    defaultName: 'DeepSeek',
    apiFormat: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    authMode: 'bearer',
    get baseUrlHint() {
      return t('provider.preset.deepseek.hint');
    },
  },
  {
    key: 'openai',
    label: 'OpenAI',
    get badge() {
      return t('provider.preset.openaiCompatible.badge');
    },
    get description() {
      return t('provider.preset.openai.desc');
    },
    defaultName: 'OpenAI',
    apiFormat: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    authMode: 'bearer',
  },
  {
    key: 'anthropic',
    label: 'Anthropic Claude',
    get badge() {
      return t('provider.preset.anthropic.badge');
    },
    get description() {
      return t('provider.preset.anthropic.desc');
    },
    defaultName: 'Claude',
    apiFormat: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-haiku-4-5',
    authMode: 'x-api-key',
  },
  {
    key: 'gemini',
    label: 'Google Gemini',
    get badge() {
      return t('provider.preset.gemini.badge');
    },
    get description() {
      return t('provider.preset.gemini.desc');
    },
    defaultName: 'Gemini',
    apiFormat: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    authMode: 'x-api-key',
  },
  {
    key: 'ollama',
    get label() {
      return t('provider.preset.ollama.label');
    },
    get badge() {
      return t('provider.preset.ollama.badge');
    },
    get description() {
      return t('provider.preset.ollama.desc');
    },
    defaultName: 'Ollama',
    apiFormat: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
    authMode: 'none',
    get baseUrlHint() {
      return t('provider.preset.ollama.hint');
    },
  },
  {
    key: 'custom-gateway',
    get label() {
      return t('provider.preset.custom.label');
    },
    get badge() {
      return t('provider.preset.custom.badge');
    },
    get description() {
      return t('provider.preset.custom.desc');
    },
    defaultName: 'Custom Gateway',
    apiFormat: 'openai',
    baseUrl: 'https://gateway.example.com/v1',
    model: 'gpt-4o-mini',
    authMode: 'bearer',
    get baseUrlHint() {
      return t('provider.preset.custom.hint');
    },
  },
];
