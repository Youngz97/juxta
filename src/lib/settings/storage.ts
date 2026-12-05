import { SafeUserError } from '@/lib/http';
import { t } from '@/lib/i18n';
import { endpointOrigin, isLoopbackUrl, isSensitiveHeaderEntry, parseHttpUrl } from '@/lib/llm/transport';
import { createDefaultSettings } from '@/lib/settings/defaults';
import {
  DISPLAY_MODES,
  FLOATING_BUTTON_MODE_IDS,
  FREE_ENGINE_IDS,
  HOVER_TRIGGER_KEYS,
  PROVIDER_API_FORMATS,
  PROVIDER_AUTH_MODES,
  SELECTION_TRIGGER_MODE_IDS,
  SITE_POLICIES,
  TARGET_LANGUAGE_IDS,
  TRANSLATION_MODE_IDS,
  TRANSLATION_THEMES,
  type GlossaryEntry,
  type InputTranslateSettings,
  type ProviderProfile,
  type SitePolicy,
  type SubtitleSettings,
  type UserSettings,
} from '@/types';

export const SETTINGS_STORAGE_KEY = 'juxta_settings_v1';
const TEMPLATE_SCHEMA = 'juxta-provider-v1';
const MAX_GLOSSARY_ENTRIES = 500;
const MAX_GLOSSARY_TEXT_LEN = 200;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeRecordKey(key: string): boolean {
  return Boolean(key && !UNSAFE_KEYS.has(key));
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function optionalNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function sanitizeCustomHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!Object.hasOwn(raw, key)) continue;
    const cleanKey = key.trim();
    if (!cleanKey || UNSAFE_KEYS.has(cleanKey.toLowerCase()) || typeof val !== 'string') continue;
    const cleanVal = val.trim();
    if (cleanVal) out[cleanKey] = cleanVal;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeExtraBody(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!Object.hasOwn(raw, key)) continue;
    const cleanKey = key.trim();
    if (cleanKey && isSafeRecordKey(cleanKey)) out[cleanKey] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeProfile(raw: unknown, index = 0): ProviderProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<ProviderProfile>;
  if (typeof p.id !== 'string' || !p.id.trim() || !isSafeRecordKey(p.id.trim()) || typeof p.name !== 'string') {
    return null;
  }
  const apiKey = typeof p.apiKey === 'string' ? p.apiKey : '';
  const hasApiKey = Boolean(apiKey.trim() || p.hasApiKey === true);
  const apiFormat = pickEnum(p.apiFormat, PROVIDER_API_FORMATS, 'openai');
  const defaultAuth = apiFormat === 'anthropic' || apiFormat === 'gemini' ? 'x-api-key' : 'bearer';
  const authMode = pickEnum(p.authMode, PROVIDER_AUTH_MODES, defaultAuth);

  return {
    id: p.id.trim() || `profile-${index}`,
    name: p.name.slice(0, 80),
    apiFormat,
    baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '',
    exactEndpoint: p.exactEndpoint === true ? true : undefined,
    apiKey,
    hasApiKey: hasApiKey || undefined,
    model: typeof p.model === 'string' ? p.model.slice(0, 160) : '',
    authMode,
    authHeaderName:
      typeof p.authHeaderName === 'string' && p.authHeaderName.trim()
        ? p.authHeaderName.trim().slice(0, 80)
        : undefined,
    customHeaders: sanitizeCustomHeaders(p.customHeaders),
    extraBody: sanitizeExtraBody(p.extraBody),
    inputPricePerMillion: optionalNonNegativeNumber(p.inputPricePerMillion),
    outputPricePerMillion: optionalNonNegativeNumber(p.outputPricePerMillion),
  };
}

export function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/^www\./, '');
}

function isProfileConfigured(profile: ProviderProfile): boolean {
  if (!profile.baseUrl.trim() || !profile.model.trim()) return false;
  if (profile.authMode === 'none' || isLoopbackUrl(profile.baseUrl)) return true;
  return Boolean(profile.apiKey.trim() || profile.hasApiKey);
}

/**
 * Legacy v0.1 installs seeded empty OpenRouter / DeepSeek shells and users could also leave
 * unedited placeholder `gateway.example.com` shells behind. Strip untouched keyless shells so
 * they do not clutter Settings or duplicate real profiles.
 */
function isUntouchedPlaceholderShell(profile: ProviderProfile): boolean {
  if (profile.apiKey.trim() || profile.hasApiKey) return false;
  if (profile.exactEndpoint || profile.customHeaders || profile.extraBody) return false;
  if (profile.authMode && profile.authMode !== 'bearer') return false;
  if (profile.apiFormat && profile.apiFormat !== 'openai') return false;
  if (
    profile.id === 'preset-openrouter' &&
    profile.name === 'OpenRouter' &&
    profile.baseUrl === 'https://openrouter.ai/api/v1' &&
    profile.model === 'deepseek/deepseek-v3.2'
  ) {
    return true;
  }
  if (
    profile.id === 'preset-deepseek' &&
    profile.name === 'DeepSeek' &&
    profile.baseUrl === 'https://api.deepseek.com/v1' &&
    profile.model === 'deepseek-chat'
  ) {
    return true;
  }
  if (
    profile.name === 'Custom Gateway' &&
    profile.baseUrl === 'https://gateway.example.com/v1' &&
    profile.model === 'gpt-4o-mini'
  ) {
    return true;
  }
  return false;
}

export function normalizeSettings(raw: Partial<UserSettings> | undefined): UserSettings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return defaults;

  const profiles = Array.isArray(raw.profiles)
    ? raw.profiles
        .map((p, idx) => normalizeProfile(p, idx))
        .filter((p): p is ProviderProfile => p !== null && !isUntouchedPlaceholderShell(p))
    : defaults.profiles;

  const validProfiles = profiles;
  const activeProfileId = validProfiles.some((p) => p.id === raw.activeProfileId)
    ? (raw.activeProfileId as string)
    : (validProfiles.find(isProfileConfigured)?.id ?? validProfiles[0]?.id ?? '');

  const legacyShowFloating = (raw as { showFloatingButton?: unknown }).showFloatingButton;
  const floatingButtonMode = raw.floatingButtonMode
    ? pickEnum(raw.floatingButtonMode, FLOATING_BUTTON_MODE_IDS, defaults.floatingButtonMode)
    : legacyShowFloating === false
      ? 'never'
      : defaults.floatingButtonMode;

  const hiddenFloatingDomains = Array.isArray(raw.hiddenFloatingDomains)
    ? Array.from(
        new Set(
          raw.hiddenFloatingDomains
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .map(normalizeHostname)
            .filter(isSafeRecordKey),
        ),
      ).slice(0, 500)
    : defaults.hiddenFloatingDomains;

  const rawSub: Partial<SubtitleSettings> = raw.subtitle ?? {};
  const pickBool = (value: unknown, fallback: boolean) =>
    typeof value === 'boolean' ? value : fallback;
  const subtitle: SubtitleSettings = {
    enabled: pickBool(rawSub.enabled, defaults.subtitle.enabled),
    bilingual: pickBool(rawSub.bilingual, defaults.subtitle.bilingual),
    fontSize: clampNumber(rawSub.fontSize, 13, 36, defaults.subtitle.fontSize),
    bgOpacity: clampNumber(rawSub.bgOpacity, 0, 1, defaults.subtitle.bgOpacity),
    useLlmSegmentation: pickBool(rawSub.useLlmSegmentation, defaults.subtitle.useLlmSegmentation),
    positionX: clampNumber(rawSub.positionX, 5, 95, defaults.subtitle.positionX),
    positionY: clampNumber(rawSub.positionY, 4, 85, defaults.subtitle.positionY),
  };

  const sitePolicies: Record<string, SitePolicy> = {};
  if (raw.sitePolicies && typeof raw.sitePolicies === 'object' && !Array.isArray(raw.sitePolicies)) {
    for (const [host, policy] of Object.entries(raw.sitePolicies)) {
      if (!Object.hasOwn(raw.sitePolicies, host) || typeof host !== 'string' || !host.trim()) continue;
      const cleanHost = normalizeHostname(host);
      const validPolicy = pickEnum(policy, SITE_POLICIES, 'auto');
      if (isSafeRecordKey(cleanHost) && validPolicy !== 'auto') {
        sitePolicies[cleanHost] = validPolicy;
      }
    }
  }

  const glossary: GlossaryEntry[] = Array.isArray(raw.glossary)
    ? raw.glossary
        .filter(
          (e): e is GlossaryEntry =>
            Boolean(e && typeof e.source === 'string' && typeof e.target === 'string'),
        )
        .slice(0, MAX_GLOSSARY_ENTRIES)
        .map((e, i) => ({
          id: typeof e.id === 'string' && e.id ? e.id.slice(0, 64) : `gloss-${i}`,
          source: e.source.replace(/[\r\n]+/g, ' ').slice(0, MAX_GLOSSARY_TEXT_LEN),
          target: e.target.replace(/[\r\n]+/g, ' ').slice(0, MAX_GLOSSARY_TEXT_LEN),
          note:
            typeof e.note === 'string'
              ? e.note.replace(/[\r\n]+/g, ' ').slice(0, MAX_GLOSSARY_TEXT_LEN)
              : undefined,
          enabled: e.enabled !== false,
        }))
    : defaults.glossary;

  const rawInput: Partial<InputTranslateSettings> = raw.inputTranslate ?? {};
  const inputTranslate: InputTranslateSettings = {
    enabled: pickBool(rawInput.enabled, defaults.inputTranslate.enabled),
    triggerByTripleSpace: pickBool(rawInput.triggerByTripleSpace, defaults.inputTranslate.triggerByTripleSpace),
    targetLang: pickEnum(rawInput.targetLang, TARGET_LANGUAGE_IDS, defaults.inputTranslate.targetLang),
  };

  return {
    activeProfileId,
    profiles: validProfiles,
    targetLang: pickEnum(raw.targetLang, TARGET_LANGUAGE_IDS, defaults.targetLang),
    displayMode: pickEnum(raw.displayMode, DISPLAY_MODES, defaults.displayMode),
    theme: pickEnum(raw.theme, TRANSLATION_THEMES, defaults.theme),
    floatingButtonMode,
    hiddenFloatingDomains,
    enableSelectionTranslate: pickBool(raw.enableSelectionTranslate, defaults.enableSelectionTranslate),
    selectionTriggerMode: pickEnum(raw.selectionTriggerMode, SELECTION_TRIGGER_MODE_IDS, defaults.selectionTriggerMode),
    enableHoverTranslate: pickBool(raw.enableHoverTranslate, defaults.enableHoverTranslate),
    hoverTriggerKey: pickEnum(raw.hoverTriggerKey, HOVER_TRIGGER_KEYS, defaults.hoverTriggerKey),
    translationMode: pickEnum(raw.translationMode, TRANSLATION_MODE_IDS, defaults.translationMode),
    freeEngine: pickEnum(raw.freeEngine, FREE_ENGINE_IDS, defaults.freeEngine),
    subtitle,
    sitePolicies,
    glossary,
    inputTranslate,
  };
}

/** Strip plaintext `apiKey` before writing to `chrome.storage.local`. */
export function stripSecretsFromSettings(settings: UserSettings): {
  redacted: UserSettings;
  extractedSecrets: Record<string, string>;
  hadInlineSecrets: boolean;
} {
  const extractedSecrets: Record<string, string> = {};
  let hadInlineSecrets = false;

  const profiles = settings.profiles.map((p) => {
    const trimmed = p.apiKey.trim();
    if (trimmed && isSafeRecordKey(p.id)) {
      extractedSecrets[p.id] = trimmed;
      hadInlineSecrets = true;
    }
    const hasKey = Boolean(trimmed || p.hasApiKey);
    return {
      ...p,
      apiKey: '',
      hasApiKey: hasKey || undefined,
    };
  });

  return {
    redacted: { ...settings, profiles },
    extractedSecrets,
    hadInlineSecrets,
  };
}

/** Sanitize settings sent to untrusted webpage content scripts (strips keys, customHeaders, extraBody). */
export function sanitizeSettingsForPage(settings: UserSettings): UserSettings {
  return {
    ...settings,
    profiles: settings.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      apiFormat: p.apiFormat,
      baseUrl: p.baseUrl,
      exactEndpoint: p.exactEndpoint,
      apiKey: '',
      hasApiKey: Boolean(p.apiKey.trim() || p.hasApiKey) || undefined,
      model: p.model,
      authMode: p.authMode,
    })),
  };
}

/** Backwards-compatible helper for unit tests with plain string secret maps. */
export function hydrateSettingsWithSecrets(
  settings: UserSettings,
  secrets: Record<string, string>,
): UserSettings {
  return {
    ...settings,
    profiles: settings.profiles.map((p) => {
      const stored = isSafeRecordKey(p.id) && Object.hasOwn(secrets, p.id) ? secrets[p.id]?.trim() : '';
      const apiKey = p.apiKey.trim() || stored || '';
      return {
        ...p,
        apiKey,
        hasApiKey: Boolean(apiKey || p.hasApiKey) || undefined,
      };
    }),
  };
}

const SENSITIVE_QUERY_PARAM_RE = /^(?:api[_-]?key|key|token|access[_-]?token|auth|secret|password|passwd)$/i;

/** Strip any credential-bearing custom headers before exporting a shareable provider template. */
export function sanitizeTemplateCustomHeaders(
  headers: Record<string, string> | undefined,
  authHeaderName?: string,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const authNameLower = authHeaderName?.trim().toLowerCase() ?? '';
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.trim().toLowerCase();
    if (!lower) continue;
    if ((authNameLower && lower === authNameLower) || isSensitiveHeaderEntry(k, v)) {
      continue;
    }
    cleaned[k] = v;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

function sanitizeTemplateBaseUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    let mutated = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
        parsed.searchParams.delete(key);
        mutated = true;
      }
    }
    return mutated ? parsed.toString() : trimmed;
  } catch {
    return trimmed;
  }
}

/** Export a shareable, key-free provider configuration template. */
export function exportProfileTemplate(profile: ProviderProfile): string {
  const clean: Record<string, unknown> = {
    name: profile.name,
    apiFormat: profile.apiFormat ?? 'openai',
    baseUrl: sanitizeTemplateBaseUrl(profile.baseUrl),
    model: profile.model,
    authMode: profile.authMode ?? 'bearer',
  };
  if (profile.exactEndpoint) clean.exactEndpoint = true;
  if (profile.authMode === 'custom-header' && profile.authHeaderName) {
    clean.authHeaderName = profile.authHeaderName;
  }
  const safeCustomHeaders = sanitizeTemplateCustomHeaders(
    profile.customHeaders,
    profile.authHeaderName,
  );
  if (safeCustomHeaders) {
    clean.customHeaders = safeCustomHeaders;
  }
  if (profile.extraBody && Object.keys(profile.extraBody).length > 0) {
    clean.extraBody = profile.extraBody;
  }
  if (profile.inputPricePerMillion !== undefined) {
    clean.inputPricePerMillion = profile.inputPricePerMillion;
  }
  if (profile.outputPricePerMillion !== undefined) {
    clean.outputPricePerMillion = profile.outputPricePerMillion;
  }

  return JSON.stringify({ schema: TEMPLATE_SCHEMA, profiles: [clean] }, null, 2);
}

/** Parse shared provider JSON templates (never accepts imported `apiKey` or restricted SSRF endpoints). */
export function parseProfileTemplates(rawJson: string): ProviderProfile[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new SafeUserError(t('error.template.invalidJson'));
  }

  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { profiles?: unknown }).profiles)
  ) {
    list = (parsed as { profiles: unknown[] }).profiles;
  } else if (parsed && typeof parsed === 'object') {
    list = [parsed];
  } else {
    throw new SafeUserError(t('error.template.invalidShape'));
  }

  const now = Date.now();
  const imported: ProviderProfile[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Partial<ProviderProfile>;
    const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '';
    const model = typeof raw.model === 'string' ? raw.model.trim() : '';
    if (!baseUrl) continue;

    let urlObj: URL;
    try {
      urlObj = parseHttpUrl(baseUrl);
    } catch {
      continue;
    }

    const normalized = normalizeProfile(
      {
        ...raw,
        id: `imported-${now}-${i}`,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : urlObj.hostname,
        baseUrl,
        model: model || 'gpt-4o-mini',
        apiKey: '',
        hasApiKey: false,
      },
      i,
    );
    if (normalized) imported.push(normalized);
  }

  if (imported.length === 0) {
    throw new SafeUserError(t('error.template.noValidProfile'));
  }
  return imported;
}

/** Decode an optional `#import=<base64url>` hash on the Options page for 1-click team onboarding. */
export function parseProfileImportHash(hash: string): ProviderProfile[] | null {
  const match = /^#import=([A-Za-z0-9+/_=-]+)$/.exec(hash.trim());
  if (!match) return null;
  try {
    const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const json = new TextDecoder('utf-8').decode(bytes);
    return parseProfileTemplates(json);
  } catch {
    return null;
  }
}

export async function getSettings(): Promise<UserSettings> {
  const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const current = result[SETTINGS_STORAGE_KEY] as Partial<UserSettings> | undefined;
  return normalizeSettings(current);
}

export async function saveSettings(settings: UserSettings): Promise<UserSettings> {
  const { redacted } = stripSecretsFromSettings(normalizeSettings(settings));
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: redacted });
  return redacted;
}

export async function updateSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  const current = await getSettings();
  return saveSettings({ ...current, ...patch });
}

export function getActiveProfile(
  settings: UserSettings,
  overrideProfileId?: string,
): ProviderProfile | undefined {
  const id = overrideProfileId ?? settings.activeProfileId;
  if (id) {
    const matched = settings.profiles.find((p) => p.id === id);
    if (matched) return matched;
  }
  return settings.profiles[0];
}

export function onSettingsChanged(callback: (settings: UserSettings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
    callback(normalizeSettings(changes[SETTINGS_STORAGE_KEY].newValue as Partial<UserSettings>));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function getSitePolicy(settings: UserSettings, hostname: string): SitePolicy {
  const host = normalizeHostname(hostname);
  return isSafeRecordKey(host) && Object.hasOwn(settings.sitePolicies, host)
    ? settings.sitePolicies[host]
    : 'auto';
}

export async function setSitePolicy(hostname: string, policy: SitePolicy): Promise<UserSettings> {
  const current = await getSettings();
  const host = normalizeHostname(hostname);
  if (!isSafeRecordKey(host)) return current;
  const sitePolicies = { ...current.sitePolicies };
  if (policy === 'auto') delete sitePolicies[host];
  else sitePolicies[host] = policy;
  return saveSettings({ ...current, sitePolicies });
}

/** Disable all interactive translation features when a site's policy is `'never'`. */
export function applySitePolicyToSettings(settings: UserSettings, hostname: string): UserSettings {
  if (getSitePolicy(settings, hostname) !== 'never') return settings;
  return {
    ...settings,
    floatingButtonMode: 'never',
    enableSelectionTranslate: false,
    enableHoverTranslate: false,
    subtitle: { ...settings.subtitle, enabled: false },
    inputTranslate: { ...settings.inputTranslate, enabled: false },
  };
}

export { endpointOrigin };
