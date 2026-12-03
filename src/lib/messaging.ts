/**
 * Typed contracts across extension trust boundaries:
 * - Unprivileged `BackgroundRequest`: callable by webpage content scripts (returns sanitized data only).
 * - Extension-page `BackgroundRequest`: callable by Popup, PDF Viewer, and Options.
 * - Options-only `BackgroundRequest`: callable strictly by top-level `options.html` (secrets & arbitrary URL tests).
 * - `TabMessage`: Background / Popup -> Content Script.
 * - `StreamPortRequest` / `StreamPortEvent`: long-lived `juxta-stream` port.
 */
import type {
  BatchItemInput,
  DisplayMode,
  FetchModelsResult,
  PageTranslationState,
  ProviderProfile,
  SubtitleSettings,
  TargetLanguage,
  TestConnectionResult,
  TextActionMode,
  TranslationContext,
  TranslationScene,
  UsageMetrics,
  UserSettings,
} from '@/types';

export const STREAM_PORT_NAME = 'juxta-stream';

export function createRequestId(prefix = 'jx'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface PageSettingsPatch {
  displayMode?: DisplayMode;
  subtitle?: Partial<Pick<SubtitleSettings, 'enabled' | 'bilingual' | 'positionX' | 'positionY'>>;
  /** Hide the floating button on the sender's own hostname (derived from `sender.url`). */
  hideFloatingButtonHere?: true;
}

export interface CachedSubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
  translated?: string;
}

export interface CachedVideoSubtitle {
  videoId: string;
  updatedAt: number;
  cues: CachedSubtitleCue[];
}

export type BackgroundRequest =
  | { type: 'OPEN_OPTIONS' }
  | { type: 'GET_SETTINGS' }
  | { type: 'PATCH_SETTINGS'; patch: PageSettingsPatch }
  | { type: 'VIDEO_CACHE_GET'; key: string }
  | { type: 'VIDEO_CACHE_PUT'; key: string; entry: CachedVideoSubtitle }
  | { type: 'GET_GLOBAL_USAGE' }
  | { type: 'RESET_GLOBAL_USAGE' }
  | { type: 'CLEAR_TRANSLATION_CACHE' }
  | { type: 'LOAD_FULL_SETTINGS' }
  | { type: 'SAVE_FULL_SETTINGS'; settings: UserSettings }
  | { type: 'TEST_CONNECTION'; profile: ProviderProfile }
  | { type: 'FETCH_MODELS'; profile: ProviderProfile };

export interface BackgroundResponses {
  OPEN_OPTIONS: { ok: boolean };
  GET_SETTINGS: UserSettings;
  PATCH_SETTINGS: { ok: boolean };
  VIDEO_CACHE_GET: CachedVideoSubtitle | null;
  VIDEO_CACHE_PUT: { ok: boolean };
  GET_GLOBAL_USAGE: UsageMetrics;
  RESET_GLOBAL_USAGE: UsageMetrics;
  CLEAR_TRANSLATION_CACHE: { ok: boolean };
  LOAD_FULL_SETTINGS: UserSettings;
  SAVE_FULL_SETTINGS: { ok: boolean };
  TEST_CONNECTION: TestConnectionResult;
  FETCH_MODELS: FetchModelsResult;
}

export const EXTENSION_PAGE_REQUESTS: ReadonlySet<BackgroundRequest['type']> = new Set([
  'GET_GLOBAL_USAGE',
  'RESET_GLOBAL_USAGE',
  'CLEAR_TRANSLATION_CACHE',
]);

export const OPTIONS_ONLY_REQUESTS: ReadonlySet<BackgroundRequest['type']> = new Set([
  'LOAD_FULL_SETTINGS',
  'SAVE_FULL_SETTINGS',
  'TEST_CONNECTION',
  'FETCH_MODELS',
]);

export async function sendToBackground<T extends BackgroundRequest>(
  request: T,
): Promise<BackgroundResponses[T['type']]> {
  return (await chrome.runtime.sendMessage(request)) as BackgroundResponses[T['type']];
}

export type TabMessage =
  | { type: 'GET_PAGE_STATUS' }
  | { type: 'TOGGLE_TRANSLATE' }
  | { type: 'SET_DISPLAY_MODE'; mode: DisplayMode }
  | { type: 'RETRANSLATE_PAGE' }
  | { type: 'SETTINGS_CHANGED'; settings: UserSettings };

export type PageStatusResponse = PageTranslationState | null;

export type StreamPortRequest =
  | {
      type: 'TRANSLATE_BATCH';
      requestId: string;
      items: BatchItemInput[];
      targetLang: TargetLanguage;
      priority?: number;
      context?: TranslationContext;
      scene?: TranslationScene;
      bypassCache?: boolean;
    }
  | {
      type: 'STREAM_TEXT_ACTION';
      requestId: string;
      mode: TextActionMode;
      text: string;
      context?: string;
      pageTitle?: string;
      targetLang: TargetLanguage;
    }
  | {
      type: 'SEGMENT_SUBTITLES_LLM';
      requestId: string;
      text: string;
      targetLang: TargetLanguage;
      videoTitle?: string;
    }
  | {
      type: 'CANCEL_BATCH';
      requestId: string;
    };

export type StreamPortEvent =
  | {
      type: 'ITEM_UPDATE';
      requestId: string;
      id: number;
      text: string;
      done: boolean;
    }
  | {
      type: 'BATCH_DONE';
      requestId: string;
      usage?: UsageMetrics;
      engineLabel?: string;
    }
  | {
      type: 'BATCH_ERROR';
      requestId: string;
      error: string;
    }
  | {
      type: 'TEXT_DELTA';
      requestId: string;
      delta: string;
    }
  | {
      type: 'TEXT_DONE';
      requestId: string;
      usage?: UsageMetrics;
      engineLabel?: string;
    }
  | {
      type: 'TEXT_ERROR';
      requestId: string;
      error: string;
    }
  | {
      type: 'SEGMENT_DONE';
      requestId: string;
      sentences: string[];
      usage?: UsageMetrics;
    }
  | {
      type: 'SEGMENT_ERROR';
      requestId: string;
      error: string;
    };

/** Verify that a runtime sender belongs to a top-level page of this extension. */
export function isExtensionPageSender(
  sender: Pick<chrome.runtime.MessageSender, 'id' | 'url' | 'frameId' | 'tab'>,
  extId = chrome.runtime.id,
  extOrigin = chrome.runtime.getURL(''),
): boolean {
  if (sender.id !== extId) return false;
  if ((sender.frameId ?? 0) !== 0) return false;
  if (typeof sender.url === 'string') return sender.url.startsWith(extOrigin);
  return !sender.tab;
}

/**
 * Strictly verify that a sender is the top-level `options.html` page (allowing `?`/`#` suffix).
 * Rejects `popup.html`, `offscreen.html`, `pdf-viewer.html`, and all webpage/iframe contexts.
 */
export function isOptionsPageSender(
  sender: Pick<chrome.runtime.MessageSender, 'id' | 'url' | 'frameId'>,
  extId = chrome.runtime.id,
  optionsUrl = chrome.runtime.getURL('options.html'),
): boolean {
  if (sender.id !== extId) return false;
  if ((sender.frameId ?? 0) !== 0) return false;
  if (typeof sender.url !== 'string') return false;
  if (sender.url === optionsUrl) return true;
  if (!sender.url.startsWith(optionsUrl)) return false;
  const next = sender.url[optionsUrl.length];
  return next === '?' || next === '#';
}
