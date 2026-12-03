import {
  MAX_TIMEDTEXT_PAYLOAD_CHARS,
  YT_CLIENT_SOURCE,
  YT_INTERCEPTOR_SOURCE,
  getActiveYouTubePlayer,
  isYouTubePlayerShowingAd,
  parseYouTubeVideoId,
} from '@/lib/subtitles/platforms';

let interceptorInstalled = false;

/**
 * YouTube MAIN-world zero-extra-request timedtext interceptor:
 * - Clones `/api/timedtext` responses already requested by the YouTube player;
 * - Skips ad tracks and bounds payload size;
 * - Uses module closure + WeakMap instead of global `window` / `xhr` properties.
 */
export default defineContentScript({
  matches: [
    '*://*.youtube.com/*',
    '*://youtube.com/*',
    '*://*.youtube-nocookie.com/*',
    '*://youtube-nocookie.com/*',
  ],
  allFrames: true,
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    if (interceptorInstalled) return;
    interceptorInstalled = true;

    const TARGET_ORIGIN = window.location.origin;
    const xhrUrls = new WeakMap<XMLHttpRequest, string>();
    let lastCapturedPayload: Record<string, unknown> | null = null;

    const getMainVideoId = (): string => {
      const byUrl = parseYouTubeVideoId(window.location.href);
      if (byUrl) return byUrl;
      const liveMatch = /^\/live\/([a-zA-Z0-9_-]{6,})/.exec(window.location.pathname);
      if (liveMatch) return liveMatch[1];
      try {
        const player = getActiveYouTubePlayer() as unknown as {
          getVideoData?: () => { video_id?: string };
        } | null;
        const id = player?.getVideoData?.()?.video_id;
        if (id) return id;
      } catch {
        // ignore player read failure
      }
      return '';
    };

    const getVideoTitle = (): string => {
      try {
        const player = getActiveYouTubePlayer() as unknown as {
          getVideoData?: () => { title?: string };
        } | null;
        const title = player?.getVideoData?.()?.title;
        if (title) return title;
      } catch {
        // ignore
      }
      return (document.title || '').replace(/\s*-\s*YouTube\s*$/i, '').trim();
    };

    const emitCapturedTimedtext = (rawUrl: string, body: string) => {
      if (!body || body.trim().length < 8 || body.length > MAX_TIMEDTEXT_PAYLOAD_CHARS) return;
      try {
        const parsed = new URL(rawUrl, window.location.origin);
        if (!parsed.pathname.includes('/api/timedtext')) return;

        const reqVideoId = parsed.searchParams.get('v') || '';
        const mainVideoId = getMainVideoId();

        if (mainVideoId && reqVideoId && reqVideoId !== mainVideoId) return;
        if (isYouTubePlayerShowingAd() && (!reqVideoId || reqVideoId !== mainVideoId)) return;

        const tlang = parsed.searchParams.get('tlang') || '';
        const payload = {
          source: YT_INTERCEPTOR_SOURCE,
          type: 'TIMEDTEXT_CAPTURED',
          videoId: reqVideoId || mainVideoId,
          lang: parsed.searchParams.get('lang') || '',
          tlang,
          kind: parsed.searchParams.get('kind') || '',
          fmt: parsed.searchParams.get('fmt') || '',
          body,
          videoTitle: getVideoTitle(),
        };
        if (!tlang || !lastCapturedPayload || lastCapturedPayload.videoId !== payload.videoId) {
          lastCapturedPayload = payload;
        }
        window.postMessage(payload, TARGET_ORIGIN);
      } catch {
        // ignore malformed URL
      }
    };

    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input?.url || '';

        const promise = origFetch.call(this, input, init);
        if (url.includes('/api/timedtext')) {
          promise
            .then((res) => {
              if (!res || !res.ok) return;
              res
                .clone()
                .text()
                .then((body) => emitCapturedTimedtext(url, body))
                .catch(() => {});
            })
            .catch(() => {});
        }
        return promise;
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ) {
      xhrUrls.set(this, typeof url === 'string' ? url : url.href);
      return origOpen.call(this, method, url, async ?? true, username, password);
    };

    XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
      const url = xhrUrls.get(this) || '';
      if (url.includes('/api/timedtext')) {
        this.addEventListener(
          'load',
          () => {
            try {
              if (this.status < 200 || this.status >= 300) return;
              if (this.responseType === '' || this.responseType === 'text') {
                if (typeof this.responseText === 'string') {
                  emitCapturedTimedtext(url, this.responseText);
                }
              } else if (this.responseType === 'json' && this.response) {
                emitCapturedTimedtext(url, JSON.stringify(this.response));
              }
            } catch {
              // ignore non-text response
            }
          },
          { once: true },
        );
      }
      return origSend.call(this, body);
    };

    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const msg = event.data as { source?: string; type?: string } | undefined;
      if (!msg || msg.source !== YT_CLIENT_SOURCE) return;

      if (msg.type === 'SWITCH_TO_SOURCE_TRACK') {
        const excludePrefix = String((msg as { excludeLangPrefix?: string }).excludeLangPrefix || '');
        try {
          const player = getActiveYouTubePlayer() as unknown as {
            getOption?: (module: string, option: string) => unknown;
            setOption?: (module: string, option: string, value: unknown) => void;
          } | null;
          const tracks = (player?.getOption?.('captions', 'tracklist') ?? []) as Array<{
            languageCode?: string;
            kind?: string;
          }>;
          const candidates = tracks.filter(
            (t) =>
              t.languageCode &&
              (!excludePrefix || !t.languageCode.toLowerCase().startsWith(excludePrefix)),
          );
          const pick =
            candidates.find((t) => t.languageCode?.startsWith('en') && t.kind !== 'asr') ??
            candidates.find((t) => t.kind !== 'asr') ??
            candidates[0];
          if (pick?.languageCode) {
            player?.setOption?.('captions', 'track', {
              languageCode: pick.languageCode,
              kind: pick.kind,
            });
          }
        } catch {
          // ignore player API change
        }
        return;
      }

      if (msg.type === 'REQUEST_BUFFERED_TIMEDTEXT' && lastCapturedPayload) {
        const curVid = getMainVideoId();
        if (!curVid || !lastCapturedPayload.videoId || lastCapturedPayload.videoId === curVid) {
          window.postMessage(lastCapturedPayload, TARGET_ORIGIN);
        }
      }
    });

    const emitNavigate = () => {
      const vid = getMainVideoId();
      if (lastCapturedPayload && lastCapturedPayload.videoId !== vid) {
        lastCapturedPayload = null;
      }
      window.postMessage(
        {
          source: YT_INTERCEPTOR_SOURCE,
          type: 'PLAYER_NAVIGATED',
          videoId: vid,
          videoTitle: getVideoTitle(),
          isShorts: window.location.pathname.startsWith('/shorts/'),
          isEmbed: window.location.pathname.startsWith('/embed/'),
        },
        TARGET_ORIGIN,
      );
    };

    window.addEventListener('yt-navigate-finish', emitNavigate);
    window.addEventListener('popstate', emitNavigate);
  },
});
