import { SafeUserError } from '@/lib/http';
import { t } from '@/lib/i18n';
import { getFreeEngineCacheScope } from '@/lib/free-engines/web-engines';
import { isLoopbackUrl } from '@/lib/llm/transport';
import { getFreeEngineShortLabel } from '@/lib/settings/defaults';
import { getActiveProfile } from '@/lib/settings/storage';
import type { TieredTranslationCache } from '@/lib/translation/cache';
import {
  TranslationService,
  type BatchTranslator,
  type TranslateJob,
  type TranslateJobResult,
} from '@/lib/translation/service';
import {
  FREE_ENGINE_IDS,
  type FreeEngineId,
  type GlossaryEntry,
  type ProviderProfile,
  type TargetLanguage,
  type TranslationScene,
  type UserSettings,
} from '@/types';

const FALLBACK_FREE_PROFILE: ProviderProfile = {
  id: 'free',
  name: 'Free',
  baseUrl: '',
  apiKey: '',
  model: '',
};

export type ResolvedEngine =
  | { kind: 'llm'; profile: ProviderProfile }
  | { kind: 'free'; engine: FreeEngineId; profile?: ProviderProfile };

export function hasApiKey(profile: ProviderProfile | null | undefined): boolean {
  return Boolean(profile?.apiKey?.trim() || profile?.hasApiKey);
}

export function profileRequiresApiKey(profile: ProviderProfile | null | undefined): boolean {
  if (!profile) return true;
  if (profile.authMode === 'none') return false;
  if (isLoopbackUrl(profile.baseUrl ?? '')) return false;
  return true;
}

export function isProfileReady(profile: ProviderProfile | null | undefined): boolean {
  if (!profile) return false;
  if (!profile.baseUrl?.trim() || !profile.model?.trim()) return false;
  return !profileRequiresApiKey(profile) || hasApiKey(profile);
}

export function getReadyProfiles(settings: UserSettings): ProviderProfile[] {
  return settings.profiles.filter(isProfileReady);
}

/** Return the active profile if ready, otherwise fall back to the first ready profile (for Explain mode). */
export function resolveLlmProfile(
  settings: UserSettings,
  profileId?: string,
): ProviderProfile | undefined {
  const primary = getActiveProfile(settings, profileId);
  if (isProfileReady(primary)) return primary;
  return settings.profiles.find(isProfileReady);
}

/** Disambiguate duplicate profile names in compact selectors by appending the model name. */
export function formatProfileOptionLabel(
  profile: ProviderProfile,
  allProfiles: readonly ProviderProfile[],
): string {
  const baseName = profile.name.trim() || profile.model.trim() || 'LLM';
  const duplicateCount = allProfiles.filter((p) => (p.name.trim() || p.model.trim()) === baseName).length;
  if (duplicateCount > 1 && profile.model.trim()) {
    return `${baseName} (${profile.model.trim()})`;
  }
  return baseName;
}

export function resolveEngine(settings: UserSettings, profileId?: string): ResolvedEngine {
  const profile = getActiveProfile(settings, profileId);
  if (settings.translationMode !== 'free' && profile && isProfileReady(profile)) {
    return { kind: 'llm', profile };
  }
  return { kind: 'free', engine: settings.freeEngine, profile };
}

export function getEngineScopeKey(
  resolved: ResolvedEngine,
  glossaryFingerprint?: string,
): string {
  if (resolved.kind === 'free') return `free:${resolved.engine}`;
  const base = [
    'llm',
    resolved.profile.id,
    resolved.profile.apiFormat ?? 'openai',
    resolved.profile.baseUrl.trim().replace(/\/+$/, ''),
    resolved.profile.model.trim(),
  ].join(':');
  return glossaryFingerprint && glossaryFingerprint !== 'g:none'
    ? `${base}:${glossaryFingerprint}`
    : base;
}

export function getEngineLabel(resolved: ResolvedEngine): string {
  if (resolved.kind === 'free') {
    return t('engine.freeLabel', { name: getFreeEngineShortLabel(resolved.engine) });
  }
  return `${resolved.profile.name} · ${resolved.profile.model}`;
}

export function toFreeEngineOptionValue(engine: FreeEngineId): string {
  return `free:${engine}`;
}

export function toProfileOptionValue(profileId: string): string {
  return `llm:${profileId}`;
}

/** Selected `<option>` value reflecting the engine currently in effect (`free:<id>` or `llm:<profileId>`). */
export function getSelectedEngineOptionValue(settings: UserSettings): string {
  const resolved = resolveEngine(settings);
  return resolved.kind === 'llm'
    ? toProfileOptionValue(resolved.profile.id)
    : toFreeEngineOptionValue(resolved.engine);
}

/**
 * Convert a `<select>` option value from Popup / PDF Viewer into a `UserSettings` patch.
 * Returns `needsKeySetup: true` when the user picks an unconfigured LLM profile so the caller
 * can open Settings directly on that profile.
 */
export function resolveEngineSelectionPatch(
  settings: UserSettings,
  optionValue: string,
): { patch: Partial<UserSettings>; needsKeySetup: boolean } | null {
  if (optionValue.startsWith('free:')) {
    const engineId = optionValue.slice(5);
    if (!(FREE_ENGINE_IDS as readonly string[]).includes(engineId)) return null;
    return {
      patch: { translationMode: 'free', freeEngine: engineId as FreeEngineId },
      needsKeySetup: false,
    };
  }

  if (optionValue.startsWith('llm:')) {
    const profileId = optionValue.slice(4);
    const profile = settings.profiles.find((p) => p.id === profileId);
    if (!profile) return null;
    if (!isProfileReady(profile)) {
      return {
        patch: {},
        needsKeySetup: true,
      };
    }
    return {
      patch: { translationMode: 'auto', activeProfileId: profile.id },
      needsKeySetup: false,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Multi-engine translation router
// ---------------------------------------------------------------------------

export interface TranslationRouter {
  translate(engine: ResolvedEngine, job: Omit<TranslateJob, 'profile'>): Promise<TranslateJobResult>;
  clearCache(): Promise<void>;
}

export function createTranslationRouter(options: {
  cache: TieredTranslationCache;
  llm: {
    translateBatch: BatchTranslator;
    scopeFor: (
      profile: ProviderProfile,
      targetLang: TargetLanguage,
      scene?: TranslationScene,
      glossary?: GlossaryEntry[],
    ) => string;
  };
  freeEngines: Record<FreeEngineId, BatchTranslator>;
  maxConcurrent?: number;
  freeMaxConcurrent?: Partial<Record<FreeEngineId, number>>;
}): TranslationRouter {
  const { cache, maxConcurrent, freeMaxConcurrent } = options;
  const llmService = new TranslationService({
    cache,
    translateBatch: options.llm.translateBatch,
    scopeFor: options.llm.scopeFor,
    maxConcurrent,
  });

  const freeServices = new Map<FreeEngineId, TranslationService>();
  for (const engine of Object.keys(options.freeEngines) as FreeEngineId[]) {
    freeServices.set(
      engine,
      new TranslationService({
        cache,
        translateBatch: options.freeEngines[engine],
        scopeFor: (_profile, targetLang) => getFreeEngineCacheScope(engine, targetLang),
        maxConcurrent: freeMaxConcurrent?.[engine] ?? maxConcurrent,
      }),
    );
  }

  return {
    translate(engine, job) {
      if (engine.kind === 'llm') {
        return llmService.translate({ ...job, profile: engine.profile });
      }
      const service = freeServices.get(engine.engine);
      if (!service) {
        return Promise.reject(
          new SafeUserError(t('error.unsupportedFreeEngine', { engine: engine.engine })),
        );
      }
      return service.translate({ ...job, profile: engine.profile ?? FALLBACK_FREE_PROFILE });
    },
    clearCache: () => cache.clear(),
  };
}
