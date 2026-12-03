import { describe, expect, it, vi } from 'vitest';
import {
  derivePdfTitle,
  fetchSafeRemotePdf,
  getArxivHtmlUrl,
  isPdfUrl,
} from '@/lib/pdf/url';

describe('pdf-url helpers', () => {
  it('detects arXiv PDF, .pdf URLs, and OpenReview PDFs without misclassifying HTML pages or unsafe schemes', () => {
    expect(isPdfUrl('https://arxiv.org/pdf/1706.03762')).toBe(true);
    expect(isPdfUrl('https://arxiv.org/pdf/1706.03762v2.pdf')).toBe(true);
    expect(isPdfUrl('https://example.com/papers/attention.pdf?download=1')).toBe(true);
    expect(isPdfUrl('https://openreview.net/pdf?id=abc123')).toBe(true);
    expect(isPdfUrl('https://dl.acm.org/doi/pdf/10.1145/3589334.3645123')).toBe(true);
    expect(isPdfUrl('file:///tmp/demo/paper.pdf')).toBe(true);

    // 防止把普通 HTML 页面或危险协议误判为 PDF
    expect(isPdfUrl('https://arxiv.org/abs/1706.03762')).toBe(false);
    expect(isPdfUrl('https://en.wikipedia.org/wiki/PDF')).toBe(false);
    expect(isPdfUrl('https://www.reddit.com/r/pdf/')).toBe(false);
    expect(isPdfUrl('https://example.com/docs/pdf/guide')).toBe(false);
    expect(isPdfUrl('javascript://example.com/evil.pdf')).toBe(false);
    expect(isPdfUrl('chrome-extension://abc/pdf-viewer.html?src=https://arxiv.org/pdf/1')).toBe(
      false,
    );
  });

  it('converts arXiv PDF URL to HTML URL', () => {
    expect(getArxivHtmlUrl('https://arxiv.org/pdf/1706.03762')).toBe(
      'https://arxiv.org/html/1706.03762',
    );
    expect(getArxivHtmlUrl('https://arxiv.org/pdf/1706.03762v1.pdf')).toBe(
      'https://arxiv.org/html/1706.03762v1',
    );
    expect(getArxivHtmlUrl('https://example.com/file.pdf')).toBeNull();
  });

  it('derives readable PDF title', () => {
    expect(derivePdfTitle('https://arxiv.org/pdf/1706.03762')).toBe('arXiv:1706.03762');
    expect(derivePdfTitle('https://example.com/docs/Whitepaper%202026.pdf')).toBe(
      'Whitepaper 2026.pdf',
    );
  });

  it('allows safe uncredentialed redirects, cancels blocked SSRF final URLs, and restricts cookie retries to direct same-origin 401/403', async () => {
    const fakeResponse = (opts: {
      status: number;
      url?: string;
      redirected?: boolean;
      type?: ResponseType;
      bodyText?: string;
    }) => {
      const cancel = vi.fn(async () => {});
      return {
        status: opts.status,
        ok: opts.status >= 200 && opts.status < 300,
        url: opts.url ?? '',
        redirected: opts.redirected ?? false,
        type: opts.type ?? 'basic',
        body: { cancel },
        text: async () => opts.bodyText ?? '',
      } as unknown as Response;
    };

    // 1. Safe academic 301/302 redirect (e.g. arxiv .pdf -> canonical URL) succeeds uncredentialed
    const safeRedirFetch = vi.fn(async (_input: string, _init?: RequestInit) =>
      fakeResponse({
        status: 200,
        url: 'https://arxiv.org/pdf/1706.03762',
        redirected: true,
        bodyText: '%PDF-1.7',
      }),
    );
    const safeOk = await fetchSafeRemotePdf(
      new URL('https://arxiv.org/pdf/1706.03762.pdf'),
      safeRedirFetch,
    );
    expect(safeOk.status).toBe(200);
    expect(safeRedirFetch).toHaveBeenCalledTimes(1);
    expect(safeRedirFetch.mock.calls[0][1]).toMatchObject({
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'follow',
    });

    // 2. Redirect ending at cloud metadata host cancels response body and throws before any read
    const blockedRes = fakeResponse({
      status: 200,
      url: 'http://169.254.169.254/latest/meta-data/',
      redirected: true,
    });
    const ssrfFetch = vi.fn(async () => blockedRes);
    await expect(
      fetchSafeRemotePdf(new URL('https://papers.example/a.pdf'), ssrfFetch),
    ).rejects.toThrow();
    expect((blockedRes.body as unknown as { cancel: ReturnType<typeof vi.fn> }).cancel).toHaveBeenCalledTimes(1);

    // 3. Direct non-redirected same-origin 401 retries once with cookies and redirect: 'error'
    const authFetch = vi
      .fn()
      .mockResolvedValueOnce(
        fakeResponse({
          status: 401,
          url: 'https://papers.example/private.pdf',
          redirected: false,
        }),
      )
      .mockResolvedValueOnce(
        fakeResponse({
          status: 200,
          url: 'https://papers.example/private.pdf',
          redirected: false,
        }),
      );
    const okRes = await fetchSafeRemotePdf(new URL('https://papers.example/private.pdf'), authFetch);
    expect(okRes.status).toBe(200);
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'follow' });
    expect(authFetch.mock.calls[1][1]).toMatchObject({ credentials: 'include', redirect: 'error' });

    // 4. Redirected 401/403 (cross-origin OR bounce-back) must NEVER retry with cookies
    const redirectedDeniedFetch = vi.fn(async () =>
      fakeResponse({
        status: 403,
        url: 'https://papers.example/other.pdf',
        redirected: true,
      }),
    );
    const denied = await fetchSafeRemotePdf(
      new URL('https://papers.example/redir.pdf'),
      redirectedDeniedFetch,
    );
    expect(denied.status).toBe(403);
    expect(redirectedDeniedFetch).toHaveBeenCalledTimes(1);
  });
});
