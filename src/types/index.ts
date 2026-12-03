export const DISPLAY_MODES = ['bilingual', 'replace'] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];

export const TRANSLATION_THEMES = ['clean', 'weakening', 'border', 'subtle'] as const;
export type TranslationTheme = (typeof TRANSLATION_THEMES)[number];

export const TARGET_LANGUAGE_IDS = ['zh-CN', 'en', 'ja', 'ko'] as const;
export type TargetLanguage = (typeof TARGET_LANGUAGE_IDS)[number];

export const FLOATING_BUTTON_MODE_IDS = ['auto', 'always', 'never'] as const;
export type FloatingButtonMode = (typeof FLOATING_BUTTON_MODE_IDS)[number];

export const SELECTION_TRIGGER_MODE_IDS = ['icon', 'direct'] as const;
export type SelectionTriggerMode = (typeof SELECTION_TRIGGER_MODE_IDS)[number];

export const HOVER_TRIGGER_KEYS = ['Alt', 'Shift', 'Control', 'off'] as const;
export type HoverTriggerKey = (typeof HOVER_TRIGGER_KEYS)[number];

export const TEXT_ACTION_MODES = ['translate', 'explain'] as const;
export type TextActionMode = (typeof TEXT_ACTION_MODES)[number];

export const FREE_ENGINE_IDS = ['microsoft', 'google', 'chrome'] as const;
export type FreeEngineId = (typeof FREE_ENGINE_IDS)[number];

export const TRANSLATION_MODE_IDS = ['auto', 'free'] as const;
export type TranslationMode = (typeof TRANSLATION_MODE_IDS)[number];

export const PROVIDER_API_FORMATS = ['openai', 'anthropic', 'gemini'] as const;
export type ProviderApiFormat = (typeof PROVIDER_API_FORMATS)[number];

export const PROVIDER_AUTH_MODES = [
  'bearer',
  'api-key',
  'x-api-key',
  'custom-header',
  'none',
] as const;
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number];

export const SITE_POLICIES = ['auto', 'always', 'never'] as const;
export type SitePolicy = (typeof SITE_POLICIES)[number];

export const TRANSLATION_SCENES = ['webpage', 'subtitle', 'pdf'] as const;
export type TranslationScene = (typeof TRANSLATION_SCENES)[number];

export interface ProviderProfile {
  id: string;
  name: string;
  /** 接口协议格式，默认 openai */
  apiFormat?: ProviderApiFormat;
  baseUrl: string;
  /** 为 true 时原样请求 baseUrl，不自动拼接 /v1/chat/completions 等路径后缀 */
  exactEndpoint?: boolean;
  /** 仅扩展特权上下文持有明文；写入共享存储或下发网页前会被剥离为空串 */
  apiKey: string;
  /** 脱敏存储态布尔标记，供界面与引擎解析判断是否已绑定有效密钥 */
  hasApiKey?: boolean;
  model: string;
  /** 鉴权头格式：OpenAI 默认 bearer，Anthropic/Gemini 默认 x-api-key，本地模型可选 none */
  authMode?: ProviderAuthMode;
  /** authMode === 'custom-header' 时的自定义请求头名称 */
  authHeaderName?: string;
  /** 附加请求头（仅保存在受信存储，不下发普通网页 Content Script） */
  customHeaders?: Record<string, string>;
  /** 附加 JSON 请求体字段（例如 {"enable_thinking": false}） */
  extraBody?: Record<string, unknown>;
  /** 可选自定义成本（美元 / 百万 tokens） */
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
}

export interface ProviderModelOption {
  id: string;
  name?: string;
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
}

export interface FetchModelsResult {
  ok: boolean;
  models: ProviderModelOption[];
  error?: string;
}

export interface TestConnectionResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
  note?: string;
  enabled: boolean;
}

export interface InputTranslateSettings {
  enabled: boolean;
  triggerByTripleSpace: boolean;
  targetLang: TargetLanguage;
}

export interface SubtitleSettings {
  enabled: boolean;
  bilingual: boolean;
  fontSize: number;
  bgOpacity: number;
  useLlmSegmentation: boolean;
  positionX: number;
  positionY: number;
}

export interface UsageMetrics {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  requests: number;
  cacheHits: number;
  estimated: boolean;
  engineLabel?: string;
  isFreeEngine?: boolean;
}

export interface UserSettings {
  activeProfileId: string;
  profiles: ProviderProfile[];
  targetLang: TargetLanguage;
  displayMode: DisplayMode;
  theme: TranslationTheme;
  floatingButtonMode: FloatingButtonMode;
  hiddenFloatingDomains: string[];
  enableSelectionTranslate: boolean;
  selectionTriggerMode: SelectionTriggerMode;
  enableHoverTranslate: boolean;
  hoverTriggerKey: HoverTriggerKey;
  translationMode: TranslationMode;
  freeEngine: FreeEngineId;
  subtitle: SubtitleSettings;
  sitePolicies: Record<string, SitePolicy>;
  glossary: GlossaryEntry[];
  inputTranslate: InputTranslateSettings;
}

export interface TranslationContext {
  pageTitle?: string;
  preceding?: string;
}

export interface BatchItemInput {
  id: number;
  text: string;
}

export interface ItemUpdate {
  id: number;
  text: string;
  done: boolean;
}

export interface PageTranslationState {
  active: boolean;
  displayMode: DisplayMode;
  totalBlocks: number;
  translatedBlocks: number;
  translatingBlocks: number;
  errorCount: number;
  hostname?: string;
  pageIsTargetLang?: boolean;
  usage?: UsageMetrics;
  engineLabel?: string;
  sitePolicy?: SitePolicy;
}
