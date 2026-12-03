import {
  createVideoSubtitleEngine,
  type VideoSubtitleController,
} from '@/entrypoints/content/video-subtitle-controller';
import {
  MAX_TIMEDTEXT_PAYLOAD_CHARS,
  YT_CLIENT_SOURCE,
  YT_INTERCEPTOR_SOURCE,
  matchesSubtitleTargetLang,
  parseYouTubeVideoId,
} from '@/lib/subtitles/platforms';
import { parseYouTubeTimedtext } from '@/lib/subtitles/segmenter';
import type { UserSettings } from '@/types';

const OVERLAY_HOST_ID = 'juxta-yt-overlay-root';
const SIDEBAR_HOST_ID = 'juxta-yt-sidebar-root';
const NATIVE_HIDE_STYLE_ID = 'juxta-yt-hide-native-style';
const MAX_PARSED_TOKENS = 60_000;

interface CapturedTimedtextMessage {
  source: string;
  type: 'TIMEDTEXT_CAPTURED';
  videoId: string;
  lang: string;
  tlang?: string;
  kind?: string;
  body: string;
  videoTitle?: string;
}

interface PlayerNavigatedMessage {
  source: string;
  type: 'PLAYER_NAVIGATED';
  videoId: string;
  videoTitle?: string;
}

function getCurrentPageVideoId(): string {
  const byStandard = parseYouTubeVideoId(window.location.href);
  if (byStandard) return byStandard;
  const liveMatch = /^\/live\/([a-zA-Z0-9_-]{6,})/.exec(window.location.pathname);
  return liveMatch ? liveMatch[1] : '';
}

function isYouTubeHost(): boolean {
  const host = window.location.hostname.toLowerCase();
  return (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com')
  );
}

function getTargetPlayerElement(): HTMLElement | null {
  if (window.location.pathname.startsWith('/shorts/')) {
    return document.getElementById('shorts-player') || document.getElementById('movie_player');
  }
  return document.getElementById('movie_player') || document.getElementById('shorts-player');
}

function getPageVideoTitle(): string {
  return (document.title || '').replace(/\s*-\s*YouTube\s*$/i, '').trim();
}

export type YouTubeSubtitleController = VideoSubtitleController;

export function createYouTubeSubtitleController(
  initialSettings: UserSettings,
  options?: { onUserToggle?: (enabled: boolean) => void },
): YouTubeSubtitleController | null {
  if (!isYouTubeHost()) return null;

  const engine = createVideoSubtitleEngine(
    {
      platformId: 'yt',
      overlayHostId: OVERLAY_HOST_ID,
      sidebarHostId: SIDEBAR_HOST_ID,
      // Keep `#juxta-yt-overlay-root` `open` (zero profile/key metadata inside) for YouTube benchmark runner.
      shadowMode: 'open',
      defaultExportName: 'youtube-subtitles',
      nativeHideStyleId: NATIVE_HIDE_STYLE_ID,
      nativeHideCss: `
        #movie_player:not(.ad-showing):not(.ad-interrupting) .ytp-caption-window-container,
        #shorts-player:not(.ad-showing):not(.ad-interrupting) .ytp-caption-window-container {
          opacity: 0 !important;
          pointer-events: none !important;
        }
      `,
      getPlayerElement: getTargetPlayerElement,
      getVideoElement() {
        const isShorts = window.location.pathname.startsWith('/shorts/');
        const selector = isShorts
          ? '#shorts-player video, #movie_player video.html5-main-video, #movie_player video'
          : '#movie_player video.html5-main-video, #movie_player video, #shorts-player video';
        return document.querySelector<HTMLVideoElement>(selector);
      },
      getBottomSafeOffsetPx(playerEl, positionY) {
        const controlsVisible = playerEl !== null && !playerEl.classList.contains('ytp-autohide');
        return controlsVisible && positionY < 16 ? 44 : 0;
      },
      onEnableWithoutCues(playerEl) {
        const ccBtn = playerEl?.querySelector(
          '.ytp-subtitles-button[aria-pressed="false"]',
        ) as HTMLButtonElement | null;
        ccBtn?.click();
      },
      onRequestSourceTrackSwitch(excludeLangPrefix) {
        window.postMessage(
          {
            source: YT_CLIENT_SOURCE,
            type: 'SWITCH_TO_SOURCE_TRACK',
            excludeLangPrefix,
          },
          window.location.origin,
        );
      },
      onUserToggle: options?.onUserToggle,
    },
    initialSettings,
    getCurrentPageVideoId(),
    getPageVideoTitle(),
  );

  let observedPlayer: HTMLElement | null = null;
  let playerClassObserver: MutationObserver | null = null;

  const syncPlayerObserver = () => {
    const playerEl = engine.ensureMounted();
    if (!playerEl || playerEl === observedPlayer) return;
    observedPlayer = playerEl;
    playerClassObserver?.disconnect();
    const checkAd = () =>
      Boolean(
        playerEl.classList.contains('ad-showing') ||
          playerEl.classList.contains('ad-interrupting'),
      );
    playerClassObserver = new MutationObserver(() => {
      engine.setAdActive(checkAd());
      engine.refreshOverlayLayout();
    });
    playerClassObserver.observe(playerEl, { attributes: true, attributeFilter: ['class'] });
    engine.setAdActive(checkAd());
  };

  const handleWindowMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as CapturedTimedtextMessage | PlayerNavigatedMessage | undefined;
    if (!data || data.source !== YT_INTERCEPTOR_SOURCE) return;

    if (data.type === 'PLAYER_NAVIGATED') {
      syncPlayerObserver();
      if (data.videoId !== engine.getVideoId()) {
        engine.resetVideo(data.videoId, data.videoTitle || getPageVideoTitle());
      }
      return;
    }

    if (data.type === 'TIMEDTEXT_CAPTURED') {
      if (typeof data.body !== 'string' || data.body.length > MAX_TIMEDTEXT_PAYLOAD_CHARS) return;
      const pageVid = getCurrentPageVideoId();
      const vid = data.videoId || pageVid;
      if (pageVid && vid && vid !== pageVid) return;

      syncPlayerObserver();

      if (vid !== engine.getVideoId()) {
        engine.resetVideo(vid, data.videoTitle || getPageVideoTitle());
      } else if (data.videoTitle) {
        engine.setVideoTitle(data.videoTitle);
      }

      if (data.tlang) return;

      const parsedTokens = parseYouTubeTimedtext(data.body).slice(0, MAX_PARSED_TOKENS);
      if (parsedTokens.length === 0) return;

      if (matchesSubtitleTargetLang(data.lang || '', engine.getTargetLang()) && data.kind !== 'asr') {
        engine.ingestHumanTrack(parsedTokens);
        return;
      }

      engine.ingestSourceTrack({
        trackKey: `${vid}:${data.lang}:${data.kind ?? ''}:${data.body.length}`,
        tokens: parsedTokens,
        allowLlmRefinement: true,
      });
    }
  };

  window.addEventListener('message', handleWindowMessage);
  window.postMessage(
    { source: YT_CLIENT_SOURCE, type: 'REQUEST_BUFFERED_TIMEDTEXT' },
    window.location.origin,
  );

  const bootstrapDom = () => {
    syncPlayerObserver();
    const vid = getCurrentPageVideoId();
    if (vid !== engine.getVideoId()) {
      engine.resetVideo(vid, getPageVideoTitle());
    }
  };
  bootstrapDom();
  const domWatchTimer = window.setInterval(bootstrapDom, 1500);

  return {
    updateSettings: (next) => engine.updateSettings(next),
    toggleSidebar: () => engine.toggleSidebar(),
    destroy() {
      window.removeEventListener('message', handleWindowMessage);
      playerClassObserver?.disconnect();
      window.clearInterval(domWatchTimer);
      engine.destroy();
    },
  };
}
