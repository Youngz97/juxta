import {
  HttpError,
  NetworkError,
  SafeUserError,
  abortError,
  isRetryableError,
  sleep,
  throwIfAborted,
} from '@/lib/http';
import { t } from '@/lib/i18n';
import type { BatchTranslator } from '@/lib/translation/service';
import type { FreeEngineId, TargetLanguage } from '@/types';

/**
 * Built-in free web translation engines (no API key required): Microsoft Edge Translate & Google Translate.
 *
 * - Sends only the text to translate: `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, no keys.
 * - Free web engines can mutate inline placeholders: link markers `{{L0}}...{{/L0}}` are stripped before
 *   sending while inline code tokens `{{C0}}` are preserved and repaired on return so code snippets are never lost.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Increment when placeholder handling changes so cached entries invalidate automatically. */
export const FREE_ENGINE_PIPELINE_VERSION = 1;

/** Cache scope for free translation engines: isolated by engine + target language, never mixed with LLM output. */
export function getFreeEngineCacheScope(engine: FreeEngineId, targetLang: TargetLanguage): string {
  return `free:${engine}:v${FREE_ENGINE_PIPELINE_VERSION}|${targetLang}`;
}

const MICROSOFT_ENDPOINT = 'https://edge.microsoft.com/translate/translatetext';
const GOOGLE_SINGLE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
/** Google fallback batch endpoint used when `translate_a/single` is rate-limited. */
const GOOGLE_BATCH_ENDPOINT = 'https://clients5.google.com/translate_a/t';

const MICROSOFT_LANG: Record<TargetLanguage, string> = {
  'zh-CN': 'zh-Hans',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
};

const GOOGLE_LANG: Record<TargetLanguage, string> = {
  'zh-CN': 'zh-CN',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
};

/** Free web translation engines (Chrome's on-device engine lives in chrome-offline.ts). */
export type WebFreeEngine = 'microsoft' | 'google';

function serviceName(engine: WebFreeEngine): string {
  return t(engine === 'google' ? 'service.google' : 'service.microsoft');
}

/** Max batch limits per request: 50 items / ~5000 chars (oversized single items run alone). */
export const MAX_FREE_BATCH_ITEMS = 50;
export const MAX_FREE_BATCH_CHARS = 5000;
const GOOGLE_SINGLE_CONCURRENCY = 4;
const GOOGLE_SINGLE_COOLDOWN_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Placeholder protection & recovery
// ---------------------------------------------------------------------------

const LINK_MARKER_RE = /\{\{\/?L\d+\}\}/g;
const CODE_TOKEN_RE = /\{\{C\d+\}\}/g;
const OPEN_BRACES = '[{｛](?:\\s*[{｛]){0,2}\\s*';
const CLOSE_BRACES = '\\s*[}｝](?:\\s*[}｝]){0,2}';
/** Tolerate common placeholder distortions like `{C4}}`, `{{{C2}}`, `｛｛C0｝｝`, `{{ C1 }}`. */
const LOOSE_CODE_TOKEN_RE = new RegExp(
  `${OPEN_BRACES}[cCＣｃ]\\s*(\\d+)(?:${CLOSE_BRACES})?|(?<![\\p{L}\\p{N}_])[cCＣｃ](\\d+)${CLOSE_BRACES}`,
  'gu',
);

export interface FreeEnginePreparedText {
  /** Text ready to send (link markers removed, link text preserved). */
  text: string;
  /** Inline code placeholders found in source order. */
  codeTokens: string[];
}

/** Strip link markers while keeping link text and recording inline code placeholders. */
export function prepareTextForFreeEngine(text: string): FreeEnginePreparedText {
  const stripped = text.replace(LINK_MARKER_RE, '');
  const codeTokens = Array.from(new Set(stripped.match(CODE_TOKEN_RE) ?? []));
  return { text: stripped, codeTokens };
}

/**
 * Restore distorted `{{Cn}}` placeholders, deduplicate repeated copies, and append any
 * still-missing placeholders so `buildTranslatedFragment` never drops protected code nodes.
 */
export function restoreFreeEngineOutput(translated: string, codeTokens: string[]): string {
  let out = translated.replace(LINK_MARKER_RE, '');
  if (codeTokens.length === 0) return out.trim();

  const expected = new Set(codeTokens);
  out = out.replace(LOOSE_CODE_TOKEN_RE, (match, a?: string, b?: string) => {
    const token = `{{C${Number(a ?? b)}}}`;
    return expected.has(token) ? token : match;
  });

  const seen = new Set<string>();
  out = out.replace(CODE_TOKEN_RE, (token) => {
    if (!expected.has(token)) return token;
    if (seen.has(token)) return '';
    seen.add(token);
    return token;
  });

  out = out.trim();
  const missing = codeTokens.filter((token) => !seen.has(token));
  if (missing.length > 0) out = `${out} ${missing.join(' ')}`.trim();
  return out;
}

/** Check whether any natural language letters remain after removing code placeholders. */
function hasTranslatableText(text: string): boolean {
  return /\p{L}/u.test(text.replace(CODE_TOKEN_RE, ''));
}

// ---------------------------------------------------------------------------
// Batching & response parsers
// ---------------------------------------------------------------------------

export function chunkTexts(
  texts: string[],
  maxItems = MAX_FREE_BATCH_ITEMS,
  maxChars = MAX_FREE_BATCH_CHARS,
): number[][] {
  const chunks: number[][] = [];
  let current: number[] = [];
  let chars = 0;
  texts.forEach((text, index) => {
    if (current.length > 0 && (current.length >= maxItems || chars + text.length > maxChars)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(index);
    chars += text.length;
  });
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Microsoft response shape: `[{ translations: [{ text }] }, ...]`. */
export function parseMicrosoftResponse(raw: string, expectedCount: number): string[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new SafeUserError(t('error.freeEngine.unrecognized', { service: serviceName('microsoft') }));
  }
  if (!Array.isArray(json) || json.length !== expectedCount) {
    throw new SafeUserError(t('error.freeEngine.countMismatch', { service: serviceName('microsoft') }));
  }
  return json.map((entry: { translations?: Array<{ text?: unknown }> } | null) => {
    const text = entry?.translations?.[0]?.text;
    if (typeof text !== 'string') {
      throw new SafeUserError(t('error.freeEngine.unrecognized', { service: serviceName('microsoft') }));
    }
    return text;
  });
}

/** Google `translate_a/single?dj=1` shape: `{ sentences: [{ trans }, ...] }`. */
export function parseGoogleSingleResponse(raw: string): string {
  let json: { sentences?: Array<{ trans?: unknown }> } | null;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new SafeUserError(t('error.freeEngine.captcha', { service: serviceName('google') }));
  }
  if (!json || !Array.isArray(json.sentences)) {
    throw new SafeUserError(t('error.freeEngine.unrecognized', { service: serviceName('google') }));
  }
  return json.sentences.map((s) => (typeof s?.trans === 'string' ? s.trans : '')).join('');
}

/** Google `translate_a/t` batch shape: `[["translated", "en"], ...]` or `["translated", ...]`. */
export function parseGoogleBatchResponse(raw: string, expectedCount: number): string[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new SafeUserError(t('error.freeEngine.captcha', { service: serviceName('google') }));
  }
  if (!Array.isArray(json) || json.length !== expectedCount) {
    throw new SafeUserError(t('error.freeEngine.countMismatch', { service: serviceName('google') }));
  }
  return json.map((entry: unknown) => {
    if (typeof entry === 'string') return entry;
    if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0];
    throw new SafeUserError(t('error.freeEngine.unrecognized', { service: serviceName('google') }));
  });
}

// ---------------------------------------------------------------------------
// Network client
// ---------------------------------------------------------------------------

function httpError(engine: WebFreeEngine, status: number): HttpError {
  const service = serviceName(engine);
  const detail =
    status === 429
      ? t('error.freeEngine.rateLimited', { service })
      : t('error.freeEngine.http', { service, status });
  return new HttpError(status, { detail });
}

export interface FreeEngineClientOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  now?: () => number;
}

export interface FreeEngineClient {
  translateTexts(
    engine: WebFreeEngine,
    texts: string[],
    targetLang: TargetLanguage,
    signal: AbortSignal,
    onResult?: (index: number, text: string) => void,
  ): Promise<string[]>;
  createBatchTranslator(engine: WebFreeEngine): BatchTranslator;
}

export function createFreeEngineClient(options: FreeEngineClientOptions = {}): FreeEngineClient {
  const doFetch: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRetries = options.maxRetries ?? 2;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
  const now = options.now ?? (() => Date.now());
  let googleSingleBlockedUntil = 0;

  const fetchText = async (
    engine: WebFreeEngine,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<{ status: number; ok: boolean; text: string }> => {
    throwIfAborted(signal);
    const service = serviceName(engine);
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        controller.abort(
          new NetworkError(t('error.freeEngine.timeout', { service }), {
            timeout: true,
            safeForPage: true,
          }),
        ),
      timeoutMs,
    );
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await doFetch(url, {
        ...init,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      const text = await response.text();
      return { status: response.status, ok: response.ok, text };
    } catch {
      if (signal.aborted) throw abortError(signal);
      if (controller.signal.aborted) throw abortError(controller.signal);
      throw new NetworkError(t('error.freeEngine.network', { service }), { safeForPage: true });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  };

  const withRetry = async <T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (err) {
        if (signal.aborted || !isRetryableError(err) || attempt >= maxRetries) throw err;
        await sleep(retryBaseDelayMs * Math.pow(2, attempt), signal);
      }
    }
  };

  const requestMicrosoft = async (
    texts: string[],
    targetLang: TargetLanguage,
    signal: AbortSignal,
  ): Promise<string[]> => {
    const url = `${MICROSOFT_ENDPOINT}?from=&to=${MICROSOFT_LANG[targetLang]}&isEnterpriseClient=false`;
    return withRetry(signal, async () => {
      const res = await fetchText(
        'microsoft',
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(texts),
        },
        signal,
      );
      if (!res.ok) throw httpError('microsoft', res.status);
      return parseMicrosoftResponse(res.text, texts.length);
    });
  };

  const requestGoogleSingle = async (
    text: string,
    targetLang: TargetLanguage,
    signal: AbortSignal,
  ): Promise<string> => {
    const params = new URLSearchParams({
      client: 'gtx',
      sl: 'auto',
      tl: GOOGLE_LANG[targetLang],
      dt: 't',
      dj: '1',
      q: text,
    });
    const res = await fetchText('google', `${GOOGLE_SINGLE_ENDPOINT}?${params}`, { method: 'GET' }, signal);
    if (!res.ok) throw httpError('google', res.status);
    return parseGoogleSingleResponse(res.text);
  };

  const requestGoogleBatch = async (
    texts: string[],
    targetLang: TargetLanguage,
    signal: AbortSignal,
  ): Promise<string[]> => {
    const url = `${GOOGLE_BATCH_ENDPOINT}?client=dict-chrome-ex&sl=auto&tl=${GOOGLE_LANG[targetLang]}`;
    const body = new URLSearchParams();
    for (const text of texts) body.append('q', text);
    return withRetry(signal, async () => {
      const res = await fetchText(
        'google',
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: body.toString(),
        },
        signal,
      );
      if (!res.ok) throw httpError('google', res.status);
      return parseGoogleBatchResponse(res.text, texts.length);
    });
  };

  const translateMicrosoft = async (
    texts: string[],
    targetLang: TargetLanguage,
    signal: AbortSignal,
    emit: (index: number, text: string) => void,
  ): Promise<void> => {
    for (const chunk of chunkTexts(texts)) {
      const outputs = await requestMicrosoft(
        chunk.map((i) => texts[i]),
        targetLang,
        signal,
      );
      chunk.forEach((textIndex, k) => emit(textIndex, outputs[k]));
    }
  };

  const translateGoogle = async (
    texts: string[],
    targetLang: TargetLanguage,
    signal: AbortSignal,
    emit: (index: number, text: string) => void,
    done: Set<number>,
  ): Promise<void> => {
    if (now() >= googleSingleBlockedUntil) {
      let failure: unknown = null;
      let cursor = 0;
      const worker = async () => {
        while (failure === null && cursor < texts.length) {
          const index = cursor++;
          try {
            emit(index, await requestGoogleSingle(texts[index], targetLang, signal));
          } catch (err) {
            failure ??= err;
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(GOOGLE_SINGLE_CONCURRENCY, texts.length) }, worker),
      );
      if (failure === null) return;
      throwIfAborted(signal);
      googleSingleBlockedUntil = now() + GOOGLE_SINGLE_COOLDOWN_MS;
    }

    const pending = texts.map((_, i) => i).filter((i) => !done.has(i));
    const pendingTexts = pending.map((i) => texts[i]);
    try {
      for (const chunk of chunkTexts(pendingTexts)) {
        const outputs = await requestGoogleBatch(
          chunk.map((k) => pendingTexts[k]),
          targetLang,
          signal,
        );
        chunk.forEach((k, j) => emit(pending[k], outputs[j]));
      }
    } catch (err) {
      throwIfAborted(signal);
      const detail = err instanceof Error ? err.message : String(err);
      throw new SafeUserError(t('error.freeEngine.googleUnavailable', { detail }));
    }
  };

  const translateTexts: FreeEngineClient['translateTexts'] = async (
    engine,
    texts,
    targetLang,
    signal,
    onResult,
  ) => {
    const results: string[] = new Array(texts.length).fill('');
    const done = new Set<number>();
    const emit = (index: number, text: string) => {
      if (done.has(index) || signal.aborted) return;
      done.add(index);
      results[index] = text;
      onResult?.(index, text);
    };
    if (texts.length === 0) return results;

    if (engine === 'google') await translateGoogle(texts, targetLang, signal, emit, done);
    else await translateMicrosoft(texts, targetLang, signal, emit);
    throwIfAborted(signal);
    return results;
  };

  const createBatchTranslator = (engine: WebFreeEngine): BatchTranslator => {
    return async ({ items, targetLang, signal, onUpdate }) => {
      const prepared = items.map((item) => ({ id: item.id, ...prepareTextForFreeEngine(item.text) }));
      const sendable = prepared.filter((p) => hasTranslatableText(p.text));
      for (const p of prepared) {
        if (!hasTranslatableText(p.text) && p.text.trim()) {
          onUpdate({ id: p.id, text: p.text.trim(), done: true });
        }
      }
      if (sendable.length === 0) return;

      await translateTexts(
        engine,
        sendable.map((p) => p.text),
        targetLang,
        signal,
        (index, translated) => {
          const p = sendable[index];
          const restored = restoreFreeEngineOutput(translated, p.codeTokens);
          if (restored) onUpdate({ id: p.id, text: restored, done: true });
        },
      );
    };
  };

  return { translateTexts, createBatchTranslator };
}
