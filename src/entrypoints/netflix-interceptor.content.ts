import {
  NF_CLIENT_SOURCE,
  NF_INTERCEPTOR_SOURCE,
  parseNetflixWatchId,
} from '@/lib/subtitles/platforms';
import {
  MAX_SUBTITLE_PAYLOAD_BYTES,
  sniffSubtitleBytes,
  sniffSubtitleText,
} from '@/lib/subtitles/ttml-vtt';

let interceptorInstalled = false;

interface CadmiumTextTrack {
  bcp47?: string;
  language?: string;
  trackId?: string;
  isNoneTrack?: boolean;
  isForcedNarrative?: boolean;
  rawTrackType?: string;
}

interface CadmiumAudioTrack {
  bcp47?: string;
  language?: string;
}

interface CadmiumPlayer {
  getMovieId?: () => number | string;
  seek?: (timeMs: number) => void;
  getTimedTextTrackList?: () => CadmiumTextTrack[];
  getTextTrackList?: () => CadmiumTextTrack[];
  getTimedTextTrack?: () => CadmiumTextTrack | null;
  getTextTrack?: () => CadmiumTextTrack | null;
  setTimedTextTrack?: (track: CadmiumTextTrack) => void;
  setTextTrack?: (track: CadmiumTextTrack) => void;
  getAudioTrack?: () => CadmiumAudioTrack | null;
}

interface CapturedSubtitleEntry {
  source: typeof NF_INTERCEPTOR_SOURCE;
  type: 'SUBTITLE_PAYLOAD_CAPTURED';
  videoId: string;
  videoTitle: string;
  body: string;
}

/**
 * Netflix MAIN-world zero-extra-request subtitle interceptor & Cadmium player bridge:
 * - Passively inspects only the first 96 bytes of responses so 4K MP4/CMAF video & audio chunks
 *   are skipped immediately with zero buffering or Widevine EME interference;
 * - Captures TTML / DFXP (`<?xml ... <tt`) and WebVTT (`WEBVTT`) payloads up to 2 MB;
 * - Executes frame-accurate `player.seek(ms)` and non-destructive track selection via Cadmium API.
 */
export default defineContentScript({
  matches: ['*://*.netflix.com/*', '*://netflix.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    if (interceptorInstalled) return;
    interceptorInstalled = true;

    const TARGET_ORIGIN = window.location.origin;
    const xhrMeta = new WeakMap<XMLHttpRequest, { url: string }>();
    const bufferedByMovie = new Map<string, CapturedSubtitleEntry[]>();

    const getCadmiumPlayer = (): CadmiumPlayer | null => {
      try {
        const win = window as unknown as {
          netflix?: {
            appContext?: {
              state?: {
                playerApp?: {
                  getAPI?: () => {
                    videoPlayer?: {
                      getAllPlayerSessionIds?: () => string[];
                      getVideoPlayerBySessionId?: (id: string) => CadmiumPlayer | null;
                    };
                  };
                };
              };
            };
          };
        };
        const vp = win.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
        const ids = vp?.getAllPlayerSessionIds?.() ?? [];
        if (ids.length === 0) return null;
        const watchSession = ids.find((id) => id.startsWith('watch')) ?? ids[0];
        return vp?.getVideoPlayerBySessionId?.(watchSession) ?? null;
      } catch {
        return null;
      }
    };

    const getActiveVideoId = (): string => {
      const fromUrl = parseNetflixWatchId(window.location.href);
      if (fromUrl) return fromUrl;
      try {
        const movieId = getCadmiumPlayer()?.getMovieId?.();
        if (movieId !== undefined && movieId !== null) return String(movieId);
      } catch {
        // ignore
      }
      return '';
    };

    const getVideoTitle = (): string => {
      const titleNode = document.querySelector('[data-uia="video-title"]');
      const domTitle = titleNode?.textContent?.replace(/\s+/g, ' ').trim();
      if (domTitle) return domTitle;
      return (document.title || '').replace(/\s*[-|–]\s*Netflix\s*$/i, '').trim();
    };

    const emitCapturedSubtitle = (body: string) => {
      if (!body || body.length > MAX_SUBTITLE_PAYLOAD_BYTES) return;
      if (!sniffSubtitleText(body)) return;

      const videoId = getActiveVideoId();
      const entry: CapturedSubtitleEntry = {
        source: NF_INTERCEPTOR_SOURCE,
        type: 'SUBTITLE_PAYLOAD_CAPTURED',
        videoId,
        videoTitle: getVideoTitle(),
        body,
      };

      const bucketKey = videoId || '__pending__';
      const list = bufferedByMovie.get(bucketKey) ?? [];
      if (!list.some((item) => item.body.length === body.length && item.body.slice(0, 256) === body.slice(0, 256))) {
        list.push(entry);
        if (list.length > 6) list.shift();
        bufferedByMovie.set(bucketKey, list);
        if (bufferedByMovie.size > 4) {
          const oldest = bufferedByMovie.keys().next().value;
          if (oldest && oldest !== bucketKey) bufferedByMovie.delete(oldest);
        }
      }

      window.postMessage(entry, TARGET_ORIGIN);
    };

    const readStreamIfSubtitle = async (res: Response): Promise<void> => {
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (/^(?:video|audio|image|font)\//.test(contentType)) return;

      const contentLen = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_SUBTITLE_PAYLOAD_BYTES) return;

      const cloned = res.clone();
      if (!cloned.body) {
        const buf = await cloned.arrayBuffer();
        if (sniffSubtitleBytes(new Uint8Array(buf))) {
          emitCapturedSubtitle(new TextDecoder('utf-8').decode(buf));
        }
        return;
      }

      const reader = cloned.body.getReader();
      try {
        const first = await reader.read();
        if (first.done || !first.value || !sniffSubtitleBytes(first.value)) {
          await reader.cancel().catch(() => {});
          return;
        }

        const chunks: Uint8Array[] = [first.value];
        let total = first.value.byteLength;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_SUBTITLE_PAYLOAD_BYTES) {
            await reader.cancel().catch(() => {});
            return;
          }
          chunks.push(value);
        }

        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        emitCapturedSubtitle(new TextDecoder('utf-8').decode(merged));
      } finally {
        reader.releaseLock();
      }
    };

    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
        const promise = origFetch.call(this, input, init);
        promise
          .then((res) => {
            if (res && res.ok) {
              void readStreamIfSubtitle(res).catch(() => {});
            }
          })
          .catch(() => {});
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
      xhrMeta.set(this, { url: typeof url === 'string' ? url : url.href });
      return origOpen.call(this, method, url, async ?? true, username, password);
    };

    XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
      if (xhrMeta.has(this)) {
        this.addEventListener(
          'load',
          () => {
            try {
              if (this.status < 200 || this.status >= 300) return;
              const contentType = (this.getResponseHeader('content-type') || '').toLowerCase();
              if (/^(?:video|audio|image|font)\//.test(contentType)) return;

              if (this.responseType === 'arraybuffer' && this.response instanceof ArrayBuffer) {
                if (this.response.byteLength <= MAX_SUBTITLE_PAYLOAD_BYTES) {
                  const view = new Uint8Array(this.response);
                  if (sniffSubtitleBytes(view)) {
                    emitCapturedSubtitle(new TextDecoder('utf-8').decode(view));
                  }
                }
              } else if (this.responseType === '' || this.responseType === 'text') {
                if (
                  typeof this.responseText === 'string' &&
                  this.responseText.length <= MAX_SUBTITLE_PAYLOAD_BYTES &&
                  sniffSubtitleText(this.responseText)
                ) {
                  emitCapturedSubtitle(this.responseText);
                }
              } else if (this.responseType === 'blob' && this.response instanceof Blob) {
                const blob = this.response;
                if (blob.size >= 6 && blob.size <= MAX_SUBTITLE_PAYLOAD_BYTES) {
                  blob
                    .slice(0, 96)
                    .arrayBuffer()
                    .then((headBuf) => {
                      if (sniffSubtitleBytes(new Uint8Array(headBuf))) {
                        return blob.text().then(emitCapturedSubtitle);
                      }
                    })
                    .catch(() => {});
                }
              }
            } catch {
              // ignore non-readable XHR responses
            }
          },
          { once: true },
        );
      }
      return origSend.call(this, body);
    };

    const pickAndActivateTrack = (excludeLangPrefix: string, onlyWhenOff: boolean) => {
      try {
        const player = getCadmiumPlayer();
        if (!player) return;
        const current = player.getTimedTextTrack?.() ?? player.getTextTrack?.() ?? null;
        const isOff =
          !current ||
          current.isNoneTrack === true ||
          current.isForcedNarrative === true ||
          current.rawTrackType === 'off';
        if (onlyWhenOff && !isOff) return;

        const rawList = player.getTimedTextTrackList?.() ?? player.getTextTrackList?.() ?? [];
        const usable = rawList.filter(
          (t) =>
            !t.isNoneTrack &&
            !t.isForcedNarrative &&
            t.rawTrackType !== 'off' &&
            Boolean(t.bcp47 || t.language),
        );
        if (usable.length === 0) return;

        const langOf = (t: CadmiumTextTrack) => (t.bcp47 || t.language || '').toLowerCase();
        const nonTarget = excludeLangPrefix
          ? usable.filter((t) => !langOf(t).startsWith(excludeLangPrefix))
          : usable;
        const pool = nonTarget.length > 0 ? nonTarget : usable;

        const audioLang = (
          player.getAudioTrack?.()?.bcp47 ||
          player.getAudioTrack?.()?.language ||
          ''
        )
          .toLowerCase()
          .split('-')[0];

        const pick =
          (audioLang ? pool.find((t) => langOf(t).startsWith(audioLang)) : undefined) ??
          pool.find((t) => langOf(t).startsWith('en')) ??
          pool[0];

        if (pick) {
          if (player.setTimedTextTrack) player.setTimedTextTrack(pick);
          else player.setTextTrack?.(pick);
        }
      } catch {
        // ignore Cadmium API mismatch
      }
    };

    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const msg = event.data as
        | { source?: string; type?: string; timeMs?: number; excludeLangPrefix?: string }
        | undefined;
      if (!msg || msg.source !== NF_CLIENT_SOURCE) return;

      if (msg.type === 'SEEK_TO_MS' && typeof msg.timeMs === 'number' && Number.isFinite(msg.timeMs)) {
        try {
          const player = getCadmiumPlayer();
          if (player?.seek) {
            player.seek(Math.max(0, Math.round(msg.timeMs)));
          }
        } catch {
          // ignore seek error
        }
        return;
      }

      if (msg.type === 'SWITCH_TO_SOURCE_TRACK') {
        pickAndActivateTrack(String(msg.excludeLangPrefix || '').toLowerCase(), false);
        return;
      }

      if (msg.type === 'ENABLE_DEFAULT_SUBTITLE_TRACK') {
        pickAndActivateTrack(String(msg.excludeLangPrefix || '').toLowerCase(), true);
        return;
      }

      if (msg.type === 'REQUEST_BUFFERED_SUBTITLES') {
        const vid = getActiveVideoId();
        const entries = [
          ...(bufferedByMovie.get('__pending__') ?? []),
          ...(vid ? bufferedByMovie.get(vid) ?? [] : []),
        ];
        for (const item of entries) {
          window.postMessage(
            { ...item, videoId: item.videoId || vid, videoTitle: getVideoTitle() },
            TARGET_ORIGIN,
          );
        }
      }
    });

    let lastHref = window.location.href;
    const notifyRouteCheck = () => {
      if (window.location.href === lastHref) return;
      lastHref = window.location.href;
      window.postMessage(
        {
          source: NF_INTERCEPTOR_SOURCE,
          type: 'PLAYER_NAVIGATED',
          videoId: parseNetflixWatchId(lastHref) || '',
          videoTitle: getVideoTitle(),
        },
        TARGET_ORIGIN,
      );
    };

    const origPushState = history.pushState;
    const origReplaceState = history.replaceState;
    history.pushState = function (...args) {
      const ret = origPushState.apply(this, args);
      notifyRouteCheck();
      return ret;
    };
    history.replaceState = function (...args) {
      const ret = origReplaceState.apply(this, args);
      notifyRouteCheck();
      return ret;
    };
    window.addEventListener('popstate', notifyRouteCheck);
  },
});
