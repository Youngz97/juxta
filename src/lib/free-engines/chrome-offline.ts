/**
 * Chrome's on-device Translator / LanguageDetector APIs (desktop Chrome 138+)
 * and the background-side bridge to the offscreen document.
 *
 * Strictly offline: fails with a clear user message when unavailable and never sends text externally.
 */
import { SafeUserError, throwIfAborted } from '@/lib/http';
import { t } from '@/lib/i18n';
import { prepareTextForFreeEngine, restoreFreeEngineOutput } from '@/lib/free-engines/web-engines';
import type { BatchTranslator } from '@/lib/translation/service';
import type { TargetLanguage } from '@/types';

export type ChromeAiAvailability =
  | 'unavailable'
  | 'downloadable'
  | 'downloading'
  | 'available'
  | 'unsupported';

interface TranslatorInstance {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy?: () => void;
}

export interface TranslatorApi {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: EventTarget) => void;
    signal?: AbortSignal;
  }): Promise<TranslatorInstance>;
}

export interface LanguageDetectorApi {
  create(): Promise<{
    detect(text: string): Promise<Array<{ detectedLanguage: string; confidence: number }>>;
  }>;
}

export const CHROME_AI_TARGET_CODE: Record<TargetLanguage, string> = {
  'zh-CN': 'zh',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
};

export function getTranslatorApi(scope: unknown = globalThis): TranslatorApi | null {
  return ((scope as { Translator?: TranslatorApi }).Translator ?? null) as TranslatorApi | null;
}

export function getLanguageDetectorApi(scope: unknown = globalThis): LanguageDetectorApi | null {
  return ((scope as { LanguageDetector?: LanguageDetectorApi }).LanguageDetector ??
    null) as LanguageDetectorApi | null;
}

export async function checkChromeAiAvailability(
  targetLang: TargetLanguage,
  sourceLanguage = 'en',
  api: TranslatorApi | null = getTranslatorApi(),
): Promise<ChromeAiAvailability> {
  if (!api) return 'unsupported';
  const targetLanguage = CHROME_AI_TARGET_CODE[targetLang];
  if (!targetLanguage) return 'unavailable';
  try {
    const result = await api.availability({ sourceLanguage, targetLanguage });
    const known: string[] = ['unavailable', 'downloadable', 'downloading', 'available'];
    return known.includes(result) ? (result as ChromeAiAvailability) : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export async function detectSourceLanguage(
  text: string,
  detectorApi: LanguageDetectorApi | null = getLanguageDetectorApi(),
): Promise<string> {
  if (detectorApi) {
    try {
      const detector = await detectorApi.create();
      const [top] = await detector.detect(text.slice(0, 1000));
      if (top && top.confidence > 0.5 && top.detectedLanguage !== 'und') {
        return top.detectedLanguage.split('-')[0];
      }
    } catch {
      // fall back to script detection
    }
  }
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
  return 'en';
}

export function createChromeAiTranslator(
  api: TranslatorApi | null = getTranslatorApi(),
  detectorApi: LanguageDetectorApi | null = getLanguageDetectorApi(),
) {
  const pool = new Map<string, Promise<TranslatorInstance>>();

  const getInstance = (sourceLanguage: string, targetLanguage: string) => {
    const key = `${sourceLanguage}>${targetLanguage}`;
    let instance = pool.get(key);
    if (!instance) {
      if (!api) throw new SafeUserError(t('error.chromeAi.unsupported'));
      instance = api.create({ sourceLanguage, targetLanguage });
      instance.catch(() => pool.delete(key));
      pool.set(key, instance);
    }
    return instance;
  };

  return async function translateTexts(texts: string[], targetLang: TargetLanguage): Promise<string[]> {
    if (!api) throw new SafeUserError(t('error.chromeAi.unsupported'));
    const targetLanguage = CHROME_AI_TARGET_CODE[targetLang];
    if (!targetLanguage) throw new SafeUserError(t('error.chromeAi.unavailable'));
    const sourceLanguage = await detectSourceLanguage(texts.join('\n'), detectorApi);
    if (sourceLanguage === targetLanguage) return texts.slice();

    const availability = await api.availability({ sourceLanguage, targetLanguage });
    if (availability !== 'available') {
      throw new SafeUserError(
        availability === 'unavailable'
          ? t('error.chromeAi.pairUnsupported', { source: sourceLanguage, target: targetLanguage })
          : t('error.chromeAi.notDownloaded'),
      );
    }
    const translator = await getInstance(sourceLanguage, targetLanguage);
    const results: string[] = [];
    for (const text of texts) {
      results.push(text.trim() ? await translator.translate(text) : text);
    }
    return results;
  };
}

// ---------------------------------------------------------------------------
// Background-side offscreen document bridge
// ---------------------------------------------------------------------------

export const OFFSCREEN_TRANSLATE = 'CHROME_AI_TRANSLATE';

export interface OffscreenTranslateRequest {
  target: 'offscreen';
  type: typeof OFFSCREEN_TRANSLATE;
  texts: string[];
  targetLang: TargetLanguage;
}

export type OffscreenTranslateResponse =
  | { ok: true; results: string[] }
  | { ok: false; error: string };

let creating: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL('offscreen.html')],
  });
  if (contexts.length > 0) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.DOM_PARSER],
      justification: "Run Chrome's on-device Translator API, which requires a DOM window context.",
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

export async function translateWithChromeAi(
  texts: string[],
  targetLang: TargetLanguage,
  signal: AbortSignal,
): Promise<string[]> {
  throwIfAborted(signal);
  await ensureOffscreenDocument();
  const request: OffscreenTranslateRequest = {
    target: 'offscreen',
    type: OFFSCREEN_TRANSLATE,
    texts,
    targetLang,
  };
  const response = (await chrome.runtime.sendMessage(request)) as
    | OffscreenTranslateResponse
    | undefined;
  throwIfAborted(signal);
  if (response?.ok) return response.results;
  throw new SafeUserError(response?.error || t('error.chromeAi.unavailable'));
}

export const chromeAiBatchTranslator: BatchTranslator = async ({
  items,
  targetLang,
  signal,
  onUpdate,
}) => {
  const prepared = items.map((item) => prepareTextForFreeEngine(item.text));
  const outputs = await translateWithChromeAi(
    prepared.map((p) => p.text),
    targetLang,
    signal,
  );
  items.forEach((item, i) => {
    const restored = restoreFreeEngineOutput(outputs[i] ?? '', prepared[i].codeTokens);
    if (restored) onUpdate({ id: item.id, text: restored, done: true });
  });
};
