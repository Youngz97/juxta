import {
  createVideoSubtitleEngine,
  type VideoSubtitleController,
} from '@/entrypoints/content/video-subtitle-controller';
import {
  NF_CLIENT_SOURCE,
  NF_INTERCEPTOR_SOURCE,
  getActiveNetflixPlayerElement,
  isNetflixHost,
  matchesSubtitleTargetLang,
  parseNetflixWatchId,
} from '@/lib/subtitles/platforms';
import {
  MAX_SUBTITLE_PAYLOAD_BYTES,
  parseStructuredSubtitlePayload,
} from '@/lib/subtitles/ttml-vtt';
import type { UserSettings } from '@/types';

const OVERLAY_HOST_ID = 'juxta-nf-overlay-root';
const SIDEBAR_HOST_ID = 'juxta-nf-sidebar-root';
const NATIVE_HIDE_STYLE_ID = 'juxta-nf-hide-native-style';
const MAX_PARSED_CUES = 20_000;

interface CapturedNetflixSubtitleMessage {
  source: string;
  type: 'SUBTITLE_PAYLOAD_CAPTURED';
  videoId: string;
  videoTitle?: string;
  body: string;
}

interface NetflixNavigatedMessage {
  source: string;
  type: 'PLAYER_NAVIGATED';
  videoId: string;
  videoTitle?: string;
}

function getNetflixPageTitle(): string {
  const titleNode = document.querySelector('[data-uia="video-title"]');
  const domTitle = titleNode?.textContent?.replace(/\s+/g, ' ').trim();
  if (domTitle) return domTitle;
  return (document.title || '').replace(/\s*[-|–]\s*Netflix\s*$/i, '').trim();
}

function areNetflixControlsVisible(playerEl: HTMLElement | null): boolean {
  if (!playerEl) return false;
  const controls = playerEl.querySelector<HTMLElement>(
    '.watch-video--bottom-controls-container, [data-uia="controls-standard"]',
  );
  if (!controls) return false;
  const style = window.getComputedStyle(controls);
  return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.1;
}

export type NetflixSubtitleController = VideoSubtitleController;

export function createNetflixSubtitleController(
  initialSettings: UserSettings,
): NetflixSubtitleController | null {
  if (!isNetflixHost()) return null;

  let currentTargetPrefix = initialSettings.targetLang.split('-')[0].toLowerCase();

  const engine = createVideoSubtitleEngine(
    {
      platformId: 'nf',
      overlayHostId: OVERLAY_HOST_ID,
      sidebarHostId: SIDEBAR_HOST_ID,
      shadowMode: 'closed',
      defaultExportName: 'netflix-subtitles',
      nativeHideStyleId: NATIVE_HIDE_STYLE_ID,
      nativeHideCss: `
        .player-timedtext {
          opacity: 0 !important;
          pointer-events: none !important;
        }
      `,
      getPlayerElement: () =>
        parseNetflixWatchId() ? getActiveNetflixPlayerElement(document) : null,
      getVideoElement: () =>
        parseNetflixWatchId()
          ? document.querySelector<HTMLVideoElement>(
              '.watch-video--player-view video, [data-uia="watch-video"] video, .NFPlayer video, video',
            )
          : null,
      getBottomSafeOffsetPx(playerEl, positionY) {
        return areNetflixControlsVisible(playerEl) && positionY < 18 ? 64 : 0;
      },
      isToolbarDimmed: (playerEl) => !areNetflixControlsVisible(playerEl),
      onSeekToMs(timeMs) {
        // Seek strictly through Netflix's Cadmium API in MAIN world to avoid error M7375.
        window.postMessage(
          { source: NF_CLIENT_SOURCE, type: 'SEEK_TO_MS', timeMs },
          window.location.origin,
        );
      },
      onEnableWithoutCues() {
        window.postMessage(
          {
            source: NF_CLIENT_SOURCE,
            type: 'ENABLE_DEFAULT_SUBTITLE_TRACK',
            excludeLangPrefix: currentTargetPrefix,
          },
          window.location.origin,
        );
      },
      onRequestSourceTrackSwitch(excludeLangPrefix) {
        window.postMessage(
          {
            source: NF_CLIENT_SOURCE,
            type: 'SWITCH_TO_SOURCE_TRACK',
            excludeLangPrefix,
          },
          window.location.origin,
        );
      },
    },
    initialSettings,
    parseNetflixWatchId() ?? '',
    getNetflixPageTitle(),
  );

  let timedTextObserver: MutationObserver | null = null;
  let observedPlayerRoot: HTMLElement | null = null;

  const readLiveDomTimedText = () => {
    if (engine.hasCues() || !parseNetflixWatchId()) return;
    const container = document.querySelector('.player-timedtext');
    if (!container) {
      engine.ingestLiveTextFallback('');
      return;
    }
    const containers = container.querySelectorAll('.player-timedtext-text-container');
    const nodes = containers.length > 0 ? Array.from(containers) : [container];
    const text = nodes
      .map((node) => (node.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' ');
    engine.ingestLiveTextFallback(text);
  };

  const syncWatchLifecycle = () => {
    const watchId = parseNetflixWatchId();
    if (!watchId) {
      if (engine.getVideoId()) {
        engine.resetVideo('', '');
      }
      engine.unmountOverlay();
      timedTextObserver?.disconnect();
      timedTextObserver = null;
      observedPlayerRoot = null;
      return;
    }

    const playerEl = engine.ensureMounted();
    engine.setVideoTitle(getNetflixPageTitle());

    if (watchId !== engine.getVideoId()) {
      engine.resetVideo(watchId, getNetflixPageTitle());
      window.postMessage(
        { source: NF_CLIENT_SOURCE, type: 'REQUEST_BUFFERED_SUBTITLES' },
        window.location.origin,
      );
      if (engine.isSubtitleEnabled()) {
        window.postMessage(
          {
            source: NF_CLIENT_SOURCE,
            type: 'ENABLE_DEFAULT_SUBTITLE_TRACK',
            excludeLangPrefix: currentTargetPrefix,
          },
          window.location.origin,
        );
      }
    }

    if (playerEl && playerEl !== observedPlayerRoot) {
      observedPlayerRoot = playerEl;
      timedTextObserver?.disconnect();
      timedTextObserver = new MutationObserver(() => {
        engine.refreshOverlayLayout();
        readLiveDomTimedText();
      });
      timedTextObserver.observe(playerEl, { childList: true, subtree: true });
    }
  };

  const handleWindowMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as
      | CapturedNetflixSubtitleMessage
      | NetflixNavigatedMessage
      | undefined;
    if (!data || data.source !== NF_INTERCEPTOR_SOURCE) return;

    if (data.type === 'PLAYER_NAVIGATED') {
      syncWatchLifecycle();
      return;
    }

    if (data.type === 'SUBTITLE_PAYLOAD_CAPTURED') {
      if (typeof data.body !== 'string' || data.body.length > MAX_SUBTITLE_PAYLOAD_BYTES) return;
      const pageWatchId = parseNetflixWatchId();
      if (!pageWatchId) return;
      if (data.videoId && data.videoId !== pageWatchId) return;

      syncWatchLifecycle();
      if (data.videoTitle) engine.setVideoTitle(data.videoTitle);

      const parsed = parseStructuredSubtitlePayload(data.body);
      if (!parsed || parsed.cues.length === 0) return;

      const boundedCues = parsed.cues.slice(0, MAX_PARSED_CUES);
      const boundedTokens = parsed.tokens.slice(0, MAX_PARSED_CUES);

      // Official target-language human track -> display directly at zero LLM token cost!
      if (!parsed.isForced && matchesSubtitleTargetLang(parsed.lang, engine.getTargetLang())) {
        engine.ingestHumanTrack(boundedTokens);
        return;
      }

      engine.ingestSourceTrack({
        trackKey: `${pageWatchId}:${parsed.format}:${parsed.lang}:${parsed.isForced ? 'forced' : 'full'}:${boundedCues.length}`,
        tokens: boundedTokens,
        presegmentedCues: boundedCues,
        allowLlmRefinement: false,
        isForced: parsed.isForced,
      });
    }
  };

  window.addEventListener('message', handleWindowMessage);
  syncWatchLifecycle();

  if (parseNetflixWatchId()) {
    window.postMessage(
      { source: NF_CLIENT_SOURCE, type: 'REQUEST_BUFFERED_SUBTITLES' },
      window.location.origin,
    );
    if (engine.isSubtitleEnabled()) {
      window.postMessage(
        {
          source: NF_CLIENT_SOURCE,
          type: 'ENABLE_DEFAULT_SUBTITLE_TRACK',
          excludeLangPrefix: currentTargetPrefix,
        },
        window.location.origin,
      );
    }
  }

  const domWatchTimer = window.setInterval(syncWatchLifecycle, 1200);

  return {
    updateSettings(next: UserSettings) {
      currentTargetPrefix = next.targetLang.split('-')[0].toLowerCase();
      engine.updateSettings(next);
    },
    toggleSidebar: () => engine.toggleSidebar(),
    destroy() {
      window.removeEventListener('message', handleWindowMessage);
      timedTextObserver?.disconnect();
      window.clearInterval(domWatchTimer);
      engine.destroy();
    },
  };
}
