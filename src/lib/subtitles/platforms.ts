/**
 * Shared YouTube and Netflix URL, language-matching, and player DOM helpers
 * (safe in both MAIN-world interceptors and isolated content scripts).
 */

// ---------------------------------------------------------------------------
// YouTube
// ---------------------------------------------------------------------------

export const YT_INTERCEPTOR_SOURCE = 'juxta-yt-interceptor';
export const YT_CLIENT_SOURCE = 'juxta-yt-client';
export const MAX_TIMEDTEXT_PAYLOAD_CHARS = 2_000_000;

export function parseYouTubeVideoId(href = window.location.href): string | null {
  try {
    const url = new URL(href);
    const v = url.searchParams.get('v');
    if (v) return v;
    const shortsMatch = /^\/shorts\/([A-Za-z0-9_-]{6,})/.exec(url.pathname);
    if (shortsMatch) return shortsMatch[1];
    const embedMatch = /^\/embed\/([A-Za-z0-9_-]{6,})/.exec(url.pathname);
    if (embedMatch) return embedMatch[1];
  } catch {
    // ignore malformed URLs
  }
  return null;
}

export function getActiveYouTubePlayer(doc: Document = document): HTMLElement | null {
  const candidates = [
    doc.getElementById('movie_player'),
    doc.getElementById('shorts-player'),
    doc.querySelector<HTMLElement>('.html5-video-player'),
  ];
  for (const el of candidates) {
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) return el;
  }
  return candidates.find(Boolean) ?? null;
}

export function isYouTubePlayerShowingAd(doc: Document = document): boolean {
  const player = getActiveYouTubePlayer(doc);
  if (!player) return false;
  return (
    player.classList.contains('ad-showing') ||
    player.classList.contains('ad-interrupting') ||
    Boolean(player.querySelector('.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout'))
  );
}

// ---------------------------------------------------------------------------
// Netflix
// ---------------------------------------------------------------------------

export const NF_INTERCEPTOR_SOURCE = 'juxta-nf-interceptor';
export const NF_CLIENT_SOURCE = 'juxta-nf-client';

export function isNetflixHost(hostname = window.location.hostname): boolean {
  const host = hostname.trim().toLowerCase();
  return host === 'netflix.com' || host.endsWith('.netflix.com');
}

export function parseNetflixWatchId(href = window.location.href): string | null {
  try {
    const url = new URL(href);
    const match = /^\/watch\/(\d+)/.exec(url.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function getActiveNetflixPlayerElement(doc: Document = document): HTMLElement | null {
  const candidates = [
    doc.querySelector<HTMLElement>('.watch-video--player-view'),
    doc.querySelector<HTMLElement>('[data-uia="watch-video"]'),
    doc.querySelector<HTMLElement>('[data-uia="player"]'),
    doc.querySelector<HTMLElement>('.NFPlayer'),
  ];
  for (const el of candidates) {
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) return el;
  }
  return candidates.find(Boolean) ?? null;
}

/**
 * Match a subtitle track's BCP-47 language tag (e.g. `zh-Hans`, `zh-CN`, `en-US`, `ja`)
 * against Juxta's configured `TargetLanguage` (`zh-CN`, `en`, `ja`, `ko`).
 * Treats Traditional Chinese (`zh-Hant` / `zh-TW` / `zh-HK`) as distinct from `zh-CN`
 * when preferring Simplified Chinese human tracks, while still matching `zh` / `zh-Hans` / `zh-CN`.
 */
export function matchesSubtitleTargetLang(trackLang: string, targetLang: string): boolean {
  const normTrack = trackLang.trim().toLowerCase().replace(/_/g, '-');
  if (!normTrack) return false;
  const normTarget = targetLang.trim().toLowerCase();

  if (normTarget === 'zh-cn') {
    if (normTrack.includes('hant') || normTrack.endsWith('-tw') || normTrack.endsWith('-hk')) {
      return false;
    }
    return normTrack === 'zh' || normTrack.startsWith('zh-');
  }

  const prefix = normTarget.split('-')[0];
  return normTrack === prefix || normTrack.startsWith(`${prefix}-`);
}

/**
 * Per-frame opt-in guard for third-party YouTube `/embed/*` iframes.
 * Keeps `subtitle.enabled` locked to `false` across initial load and `SETTINGS_CHANGED`
 * broadcasts until the user explicitly toggles subtitles on inside that iframe.
 */
export function createEmbedOptInGuard() {
  let optedIn = false;
  return {
    setOptedIn(enabled: boolean): void {
      optedIn = enabled;
    },
    isOptedIn(): boolean {
      return optedIn;
    },
    apply<T extends { subtitle: { enabled: boolean } }>(settings: T): T {
      return optedIn
        ? settings
        : { ...settings, subtitle: { ...settings.subtitle, enabled: false } };
    },
  };
}
