import { SafeUserError } from '@/lib/http';
import { t } from '@/lib/i18n';
import { parseHttpUrl } from '@/lib/llm/transport';

const ARXIV_PDF_REGEX = /^https?:\/\/(?:www\.)?arxiv\.org\/pdf\/([^/?#]+?)(?:\.pdf)?(?:[?#].*)?$/i;
const ALLOWED_PDF_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

export function isPdfUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  // 避免把插件自身的阅读器页面再次识别成外部 PDF
  if (trimmed.includes('pdf-viewer.html')) return false;

  if (ARXIV_PDF_REGEX.test(trimmed)) return true;

  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_PDF_PROTOCOLS.has(parsed.protocol)) return false;

    const pathLower = parsed.pathname.toLowerCase();
    if (pathLower.endsWith('.pdf')) return true;

    const host = parsed.hostname.toLowerCase();
    // OpenReview 等学术平台无 .pdf 后缀的 PDF 直链
    if ((host === 'openreview.net' || host.endsWith('.openreview.net')) && pathLower === '/pdf') {
      return true;
    }
    if (
      (host === 'ieeexplore.ieee.org' || host === 'dl.acm.org') &&
      /\/(?:stamp\/stamp\.jsp|doi\/pdf\/)/i.test(pathLower)
    ) {
      return true;
    }
    // 仅匹配带数字编号的学术论文 PDF 路径（如 /pdf/1706.03762），避免把 /wiki/PDF、/r/pdf/ 误判成 PDF
    if (/\/pdf\/[^/]*\d[^/]*$/i.test(pathLower)) return true;
    return false;
  } catch {
    return false;
  }
}

export function getArxivHtmlUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const match = ARXIV_PDF_REGEX.exec(rawUrl.trim());
  if (!match) return null;
  const paperId = match[1];
  return `https://arxiv.org/html/${paperId}`;
}

export function buildPdfViewerUrl(srcUrl?: string): string {
  const base = chrome.runtime.getURL('pdf-viewer.html');
  if (!srcUrl) return base;
  return `${base}?src=${encodeURIComponent(srcUrl)}`;
}

export function derivePdfTitle(rawUrl: string): string {
  const arxivMatch = ARXIV_PDF_REGEX.exec(rawUrl.trim());
  if (arxivMatch) {
    return `arXiv:${arxivMatch[1]}`;
  }
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) return decodeURIComponent(last);
    return parsed.hostname;
  } catch {
    return rawUrl.slice(0, 48);
  }
}

/**
 * Fetch a remote PDF safely in Chrome extension pages:
 * 1. Validates the initial URL via `parseHttpUrl()` before issuing any request (blocks metadata/SSRF hosts).
 * 2. Sends the first request uncredentialed (`credentials: 'omit'`, `referrerPolicy: 'no-referrer'`,
 *    `redirect: 'follow'`) so legitimate academic 301/302 redirects (e.g. arXiv/DOI/OpenReview) work in
 *    real Chrome without hitting opaque-redirect (`status: 0`) failures, and validates the final
 *    `response.url` BEFORE reading a single byte (canceling the body immediately if redirected to a
 *    blocked host).
 * 3. Only retries once with session cookies (`credentials: 'include'`, `redirect: 'error'`) when a
 *    direct, non-redirected same-origin request returns 401/403 (authenticated academic/intranet PDFs).
 */
export async function fetchSafeRemotePdf(
  initialUrl: URL,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = (i, init) => fetch(i, init),
): Promise<Response> {
  const safeInitial = parseHttpUrl(initialUrl.toString());
  let response = await fetchImpl(safeInitial.toString(), {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'follow',
  });

  if (response.type === 'opaqueredirect') {
    throw new SafeUserError(t('error.baseUrl.invalid'));
  }

  let finalUrl = safeInitial;
  if (response.url) {
    try {
      finalUrl = parseHttpUrl(response.url);
    } catch (err) {
      await response.body?.cancel?.().catch(() => {});
      throw err;
    }
  }

  if (
    (response.status === 401 || response.status === 403) &&
    !response.redirected &&
    finalUrl.origin === safeInitial.origin
  ) {
    await response.body?.cancel?.().catch(() => {});
    response = await fetchImpl(safeInitial.toString(), {
      credentials: 'include',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
    if (response.url) {
      try {
        parseHttpUrl(response.url);
      } catch (err) {
        await response.body?.cancel?.().catch(() => {});
        throw err;
      }
    }
  }
  return response;
}
