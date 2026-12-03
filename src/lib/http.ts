/** Shared HTTP, error classification, and safe page-facing error helpers. */
import { t } from '@/lib/i18n';

/** A non-2xx response. `detail` may contain upstream text and must NEVER be injected into web pages. */
export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  readonly detail?: string;

  constructor(status: number, options: { detail?: string; retryAfterMs?: number; label?: string } = {}) {
    const prefix = options.label ? `${options.label}: HTTP ${status}` : `HTTP ${status}`;
    super(options.detail ? `${prefix}: ${options.detail}` : prefix);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfterMs = options.retryAfterMs;
    this.detail = options.detail;
  }

  get retryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

/** A network failure or timeout that is worth retrying. */
export class NetworkError extends Error {
  readonly timeout: boolean;

  constructor(message: string, options: { timeout?: boolean; safeForPage?: boolean } = {}) {
    super(message);
    this.name = 'NetworkError';
    this.timeout = options.timeout ?? false;
    this.safeForPage = options.safeForPage ?? false;
  }

  readonly safeForPage: boolean;
}

/** An intentional user-facing error generated locally (no raw upstream response body). */
export class SafeUserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeUserError';
  }
}

export function isRateLimitError(err: unknown): boolean {
  if (err instanceof HttpError) return err.status === 429;
  if (err instanceof Error) return /\b429\b|Too Many Requests|rate.?limit/i.test(err.message);
  return false;
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof HttpError) return err.retryable;
  if (err instanceof NetworkError) return true;
  if (err instanceof TypeError) {
    return !/Invalid value|ISO-8859-1|Invalid URL|Failed to construct/i.test(err.message);
  }
  return false;
}

export class AbortedError extends Error {
  constructor(message = t('error.cancelled')) {
    super(message);
    this.name = 'AbortError';
  }
}

export function abortError(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new AbortedError();
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(15_000, Math.round(seconds * 1000));
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) return Math.min(15_000, dateMs - Date.now());
  return undefined;
}

export async function readErrorDetail(response: Response): Promise<string | undefined> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    const detail =
      (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ?? parsed.message;
    if (detail) return String(detail).slice(0, 300);
  } catch {
    // non-JSON response
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Convert an internal error into a message safe to return over `juxta-stream` to content scripts.
 * Never exposes raw upstream `HttpError.detail` (which can echo masked API keys or internal hosts).
 */
export function sanitizeErrorForPage(err: unknown): string {
  if (err instanceof SafeUserError) return err.message;
  if (err instanceof NetworkError) {
    if (err.safeForPage) return err.message;
    return err.timeout ? t('error.page.timeout') : t('error.page.network');
  }
  if (err instanceof HttpError) {
    if (err.status === 401 || err.status === 403) {
      return t('error.page.auth', { status: err.status });
    }
    if (err.status === 404) return t('error.page.notFound');
    if (err.status === 429) return t('error.page.rateLimited');
    if (err.status >= 500) return t('error.page.server', { status: err.status });
    return t('error.page.http', { status: err.status });
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return t('error.cancelled');
  }
  return t('error.page.generic');
}

/** Sanitize a user/page title into a safe download filename. */
export function sanitizeFileName(raw: string, fallback = 'juxta-export'): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

/** Trigger a client-side UTF-8 text download (used by SRT and Markdown exports). */
export function downloadTextFile(
  content: string,
  fileName: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
