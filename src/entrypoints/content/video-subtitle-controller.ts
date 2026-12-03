import { UI_FONT_STACK, mountShadowHost } from '@/entrypoints/content/shadow-ui';
import { createSubtitleSidebar } from '@/entrypoints/content/subtitle-sidebar';
import subtitleStyles from '@/entrypoints/content/subtitle-overlay.css?inline';
import { AbortedError } from '@/lib/http';
import { getUiLocale, t } from '@/lib/i18n';
import { sendToBackground } from '@/lib/messaging';
import { createStreamClient } from '@/lib/stream-client';
import { SubtitleTranslationScheduler } from '@/lib/subtitles/scheduler';
import {
  findActiveCueIndex,
  segmentTokensIntoSentences,
  type RawWordToken,
  type SubtitleCue,
} from '@/lib/subtitles/segmenter';
import {
  createSubtitleTrackRefiner,
  inheritCompletedTranslations,
} from '@/lib/subtitles/track-refiner';
import { getEngineScopeKey, resolveEngine } from '@/lib/translation/engine';
import { getGlossaryFingerprint } from '@/lib/translation/glossary';
import { createEmptyUsage, mergeUsage } from '@/lib/translation/usage';
import type { SubtitleSettings, UsageMetrics, UserSettings } from '@/types';

export interface VideoSubtitleController {
  updateSettings(settings: UserSettings): void;
  toggleSidebar(): void;
  destroy(): void;
}

export interface VideoSubtitleAdapter {
  platformId: 'yt' | 'nf';
  overlayHostId: string;
  sidebarHostId: string;
  shadowMode: 'open' | 'closed';
  defaultExportName: string;
  nativeHideStyleId: string;
  nativeHideCss: string;
  getPlayerElement: () => HTMLElement | null;
  getVideoElement: () => HTMLVideoElement | null;
  getBottomSafeOffsetPx: (playerEl: HTMLElement | null, positionY: number) => number;
  isToolbarDimmed?: (playerEl: HTMLElement | null) => boolean;
  onSeekToMs?: (timeMs: number, videoEl: HTMLVideoElement | null) => void;
  onEnableWithoutCues?: (playerEl: HTMLElement | null) => void;
  onRequestSourceTrackSwitch?: (excludeLangPrefix: string) => void;
  onUserToggle?: (enabled: boolean) => void;
}

export interface IngestSourceTrackInput {
  trackKey: string;
  tokens: RawWordToken[];
  /** Human-timed cues already segmented by the source format (e.g. Netflix TTML / WebVTT). */
  presegmentedCues?: SubtitleCue[];
  allowLlmRefinement: boolean;
  isForced?: boolean;
}

function findNearestCueIndex(list: SubtitleCue[], curMs: number): number {
  if (list.length === 0) return 0;
  const active = findActiveCueIndex(list, curMs);
  if (active >= 0) return active;
  const next = list.findIndex((c) => c.startMs >= curMs);
  return next >= 0 ? next : list.length - 1;
}

export function createVideoSubtitleEngine(
  adapter: VideoSubtitleAdapter,
  initialSettings: UserSettings,
  initialVideoId = '',
  initialVideoTitle = '',
) {
  let settings = initialSettings;
  let currentVideoId = initialVideoId;
  let currentVideoTitle = initialVideoTitle;
  let currentTrackKey = '';
  let currentTrackIsForced = false;
  let currentAllowRefinement = false;
  let cues: SubtitleCue[] = [];
  let activeCueIndex = -1;
  let humanActiveIndex = -1;
  let switchRequested = false;
  let isAdActive = false;
  let videoUsage: UsageMetrics = createEmptyUsage();
  let engineLabel = '';

  // Live single-cue DOM fallback state (used only while `cues.length === 0`)
  let liveOrigText = '';
  let liveTransText = '';
  let liveStatus: 'idle' | 'translating' | 'done' = 'idle';
  let liveAbort: AbortController | null = null;
  const liveTranslationMemo = new Map<string, string>();

  let videoEl: HTMLVideoElement | null = null;
  let playerEl: HTMLElement | null = null;
  let persistTimer: number | null = null;
  let refineAbort: AbortController | null = null;
  let detachDragListeners: (() => void) | null = null;

  let overlayHost: HTMLDivElement | null = null;
  let toolbarEl: HTMLDivElement | null = null;
  let overlayBox: HTMLDivElement | null = null;
  let overlayTransEl: HTMLDivElement | null = null;
  let overlayOrigEl: HTMLDivElement | null = null;
  let overlayToggleBtn: HTMLButtonElement | null = null;
  let lastTrackAcceptAt = 0;

  const streamClient = createStreamClient();
  const batchControllers = new Map<string, AbortController>();
  const refiner = createSubtitleTrackRefiner();

  const patchSubtitleSettings = (patch: Partial<SubtitleSettings>) => {
    settings = { ...settings, subtitle: { ...settings.subtitle, ...patch } };
    sendToBackground({ type: 'PATCH_SETTINGS', patch: { subtitle: patch } }).catch(() => {});
  };

  const ensureNativeCaptionHideStyle = (hide: boolean) => {
    let styleEl = document.getElementById(adapter.nativeHideStyleId) as HTMLStyleElement | null;
    if (hide) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = adapter.nativeHideStyleId;
        styleEl.textContent = adapter.nativeHideCss;
        (document.head || document.documentElement).appendChild(styleEl);
      }
    } else {
      styleEl?.remove();
    }
  };

  const sidebar = createSubtitleSidebar({
    hostId: adapter.sidebarHostId,
    defaultFileBase: adapter.defaultExportName,
    getCues: () => cues,
    getActiveIndex: () => activeCueIndex,
    getVideoTitle: () => currentVideoTitle,
    getSubtitleSettings: () => settings.subtitle,
    getUsageState: () => ({ usage: videoUsage, engineLabel }),
    onSeekToCue(cue) {
      if (adapter.onSeekToMs) {
        adapter.onSeekToMs(cue.startMs, videoEl);
      } else if (videoEl) {
        videoEl.currentTime = cue.startMs / 1000;
        if (videoEl.paused) videoEl.play().catch(() => {});
      }
      if (settings.subtitle.enabled) {
        scheduler.onSeekToIndex(cue.index);
      }
    },
    onPatchSubtitleSettings(patch) {
      patchSubtitleSettings(patch);
      updateOverlayPosition();
      renderOverlayCue();
      sidebar.updateMeta();
    },
  });

  const scheduler = new SubtitleTranslationScheduler({
    sendBatch(req) {
      if (!settings.subtitle.enabled) return;
      const ac = new AbortController();
      batchControllers.set(req.requestId, ac);
      streamClient
        .translateBatch({
          items: req.items,
          targetLang: settings.targetLang,
          priority: req.priority,
          scene: 'subtitle',
          context: req.context,
          signal: ac.signal,
          onItemUpdate(u) {
            scheduler.handleItemUpdate(req.requestId, u.id, u.text, u.done);
          },
        })
        .then((res) => {
          scheduler.handleBatchDone(req.requestId, res.usage, res.engineLabel);
        })
        .catch(() => {
          if (!ac.signal.aborted) scheduler.handleBatchError(req.requestId);
        })
        .finally(() => {
          if (batchControllers.get(req.requestId) === ac) {
            batchControllers.delete(req.requestId);
          }
        });
    },
    cancelBatch(requestId) {
      const ac = batchControllers.get(requestId);
      if (ac) {
        batchControllers.delete(requestId);
        ac.abort();
      }
    },
    onCueUpdated(cueIndex, cue) {
      if (cueIndex === activeCueIndex) renderOverlayCue();
      sidebar.updateRow(cueIndex, cue);
      sidebar.updateMeta();
      if (cue.status === 'done') schedulePersistVideoCache();
    },
    onUsage(usage, label) {
      videoUsage = mergeUsage(videoUsage, usage);
      if (label) engineLabel = label;
      sidebar.updateMeta();
    },
  });
  if (!settings.subtitle.enabled) scheduler.pause();

  const getCurrentVideoCacheScope = (): string =>
    getEngineScopeKey(resolveEngine(settings), getGlossaryFingerprint(settings.glossary));

  const buildVideoCacheKey = (videoId: string): string =>
    `${adapter.platformId}:${videoId}:${settings.targetLang}:${getCurrentVideoCacheScope()}`;

  const schedulePersistVideoCache = () => {
    if (!currentVideoId || cues.length === 0 || persistTimer !== null) return;
    const snapVideoId = currentVideoId;
    const snapKey = buildVideoCacheKey(snapVideoId);
    persistTimer = window.setTimeout(() => {
      persistTimer = null;
      if (currentVideoId !== snapVideoId || cues.length === 0) return;
      const doneCues = cues.map((c) => ({
        startMs: c.startMs,
        endMs: c.endMs,
        text: c.text,
        translated: c.status === 'done' ? c.translated : undefined,
      }));
      sendToBackground({
        type: 'VIDEO_CACHE_PUT',
        key: snapKey,
        entry: { videoId: snapVideoId, updatedAt: Date.now(), cues: doneCues },
      }).catch(() => {});
    }, 1500);
  };

  const tryHydrateFromVideoCache = async (videoId: string): Promise<boolean> => {
    if (!videoId) return false;
    const expectedKey = buildVideoCacheKey(videoId);
    try {
      const cached = await sendToBackground({ type: 'VIDEO_CACHE_GET', key: expectedKey });
      if (currentVideoId !== videoId || cues.length > 0) return false;
      if (!cached || !Array.isArray(cached.cues) || cached.cues.length === 0) return false;
      cues = cached.cues.map((c, idx) => ({
        index: idx,
        startMs: c.startMs,
        endMs: c.endMs,
        text: c.text,
        translated: c.translated,
        status: c.translated ? 'done' : 'idle',
      }));
      const curMs = (videoEl?.currentTime ?? 0) * 1000;
      if (settings.subtitle.enabled) {
        scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
      } else {
        scheduler.pause();
      }
      sidebar.renderList();
      syncActiveCueFromVideo();
      return true;
    } catch {
      return false;
    }
  };

  const pumpRefinement = () => {
    if (!videoEl || refineAbort || !currentAllowRefinement || !settings.subtitle.enabled) return;
    const allow =
      settings.subtitle.enabled &&
      settings.subtitle.useLlmSegmentation &&
      resolveEngine(settings).kind === 'llm';
    const text = refiner.nextRefinementBatch(videoEl.currentTime * 1000, cues, allow);
    if (!text) return;

    const ac = new AbortController();
    refineAbort = ac;
    streamClient
      .segmentSubtitles({
        text,
        targetLang: settings.targetLang,
        videoTitle: currentVideoTitle,
        signal: ac.signal,
      })
      .then((res) => {
        if (refineAbort !== ac) return;
        refineAbort = null;
        if (res.usage) videoUsage = mergeUsage(videoUsage, res.usage);
        const composed = refiner.commitRefinedSentences(
          res.sentences,
          cues,
          settings.targetLang,
        );
        if (!composed) return;
        cues = composed;
        if (settings.subtitle.enabled) {
          const curMs = (videoEl?.currentTime ?? 0) * 1000;
          scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
        } else {
          scheduler.pause();
        }
        sidebar.renderList();
        syncActiveCueFromVideo();
        if (settings.subtitle.enabled) pumpRefinement();
      })
      .catch(() => {
        if (refineAbort !== ac) return;
        refineAbort = null;
        if (ac.signal.aborted) refiner.cancelPendingWindow();
        else refiner.disableRefinement();
      });
  };

  const clearLiveFallback = () => {
    liveAbort?.abort();
    liveAbort = null;
    liveOrigText = '';
    liveTransText = '';
    liveStatus = 'idle';
  };

  const formatToggleLabel = (enabled: boolean): string => {
    if (getUiLocale() === 'zh-CN') {
      return enabled ? `${t('yt.pillLabel')} · 开` : `${t('yt.pillLabel')} · 关`;
    }
    return enabled ? `${t('yt.pillLabel')} · ON` : `${t('yt.pillLabel')} · OFF`;
  };

  const attachDragBehavior = (box: HTMLDivElement) => {
    detachDragListeners?.();
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origPosX = settings.subtitle.positionX;
    let origPosY = settings.subtitle.positionY;

    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !playerEl) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origPosX = settings.subtitle.positionX;
      origPosY = settings.subtitle.positionY;
      box.classList.add('dragging');
      e.preventDefault();
      e.stopPropagation();
    });

    const onMouseMove = (e: MouseEvent) => {
      if (!dragging || !playerEl) return;
      const rect = playerEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dxPct = ((e.clientX - startX) / rect.width) * 100;
      const dyPct = ((startY - e.clientY) / rect.height) * 100;
      const nextX = Math.max(10, Math.min(90, Math.round(origPosX + dxPct)));
      const nextY = Math.max(4, Math.min(82, Math.round(origPosY + dyPct)));
      settings = {
        ...settings,
        subtitle: { ...settings.subtitle, positionX: nextX, positionY: nextY },
      };
      updateOverlayPosition();
    };

    const onMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      box.classList.remove('dragging');
      patchSubtitleSettings({
        positionX: settings.subtitle.positionX,
        positionY: settings.subtitle.positionY,
      });
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    detachDragListeners = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      detachDragListeners = null;
    };
  };

  const updateOverlayPosition = () => {
    if (toolbarEl && adapter.isToolbarDimmed) {
      toolbarEl.classList.toggle('idle-dim', adapter.isToolbarDimmed(playerEl));
    }
    if (!overlayBox || !overlayTransEl || !overlayOrigEl) return;
    const bottomOffsetPx = adapter.getBottomSafeOffsetPx(playerEl, settings.subtitle.positionY);

    overlayBox.style.left = `${settings.subtitle.positionX}%`;
    overlayBox.style.bottom = `calc(${settings.subtitle.positionY}% + ${bottomOffsetPx}px)`;
    overlayBox.style.backgroundColor = `rgba(10, 14, 24, ${settings.subtitle.bgOpacity})`;
    overlayTransEl.style.fontSize = `${settings.subtitle.fontSize}px`;
    overlayOrigEl.style.fontSize = `${Math.max(12, Math.round(settings.subtitle.fontSize * 0.78))}px`;
  };

  const renderOverlayCue = () => {
    if (overlayToggleBtn) {
      overlayToggleBtn.textContent = formatToggleLabel(settings.subtitle.enabled);
      overlayToggleBtn.classList.toggle('active', settings.subtitle.enabled);
    }
    if (!overlayBox || !overlayTransEl || !overlayOrigEl) return;

    if (!settings.subtitle.enabled || isAdActive) {
      overlayBox.classList.remove('visible');
      ensureNativeCaptionHideStyle(false);
      return;
    }

    // Live single-cue DOM fallback when no full network track is present yet
    if (cues.length === 0 && liveOrigText) {
      const hasLiveTrans = Boolean(liveTransText.trim());
      if (hasLiveTrans) {
        overlayTransEl.textContent = liveTransText;
        overlayTransEl.style.display = 'block';
      } else if (liveStatus === 'translating') {
        overlayTransEl.textContent = '…';
        overlayTransEl.style.display = 'block';
      } else {
        overlayTransEl.textContent = '';
        overlayTransEl.style.display = 'none';
      }

      if (settings.subtitle.bilingual || !hasLiveTrans) {
        overlayOrigEl.textContent = liveOrigText;
        overlayOrigEl.style.display = 'block';
      } else {
        overlayOrigEl.textContent = '';
        overlayOrigEl.style.display = 'none';
      }

      overlayBox.classList.add('visible');
      ensureNativeCaptionHideStyle(true);
      return;
    }

    if (activeCueIndex < 0 || activeCueIndex >= cues.length) {
      overlayBox.classList.remove('visible');
      ensureNativeCaptionHideStyle(cues.length > 0);
      return;
    }

    const cue = cues[activeCueIndex];
    const nowMs = (videoEl?.currentTime ?? 0) * 1000;
    const humanText = refiner.hasHumanTrack() ? refiner.getHumanTextAt(nowMs) : null;
    const displayTrans = humanText ?? cue.translated;
    const hasTrans = Boolean(displayTrans?.trim());

    if (hasTrans) {
      overlayTransEl.textContent = displayTrans!;
      overlayTransEl.style.display = 'block';
    } else if (cue.status === 'translating') {
      overlayTransEl.textContent = '…';
      overlayTransEl.style.display = 'block';
    } else {
      overlayTransEl.textContent = '';
      overlayTransEl.style.display = 'none';
    }

    if (settings.subtitle.bilingual || !hasTrans) {
      overlayOrigEl.textContent = cue.text;
      overlayOrigEl.style.display = 'block';
    } else {
      overlayOrigEl.textContent = '';
      overlayOrigEl.style.display = 'none';
    }

    overlayBox.classList.add('visible');
    ensureNativeCaptionHideStyle(true);
  };

  const syncActiveCueFromVideo = () => {
    if (!videoEl || cues.length === 0) return;
    if (isAdActive) {
      if (activeCueIndex !== -1) {
        activeCueIndex = -1;
        renderOverlayCue();
      }
      return;
    }

    const nowMs = videoEl.currentTime * 1000;
    const nextIdx = findActiveCueIndex(cues, nowMs);
    if (refiner.hasHumanTrack()) {
      const humanIdx = refiner.getHumanIndexAt(nowMs);
      if (humanIdx !== humanActiveIndex) {
        humanActiveIndex = humanIdx;
        if (nextIdx === activeCueIndex) renderOverlayCue();
      }
    }
    if (nextIdx !== activeCueIndex) {
      const prev = activeCueIndex;
      activeCueIndex = nextIdx;
      renderOverlayCue();
      sidebar.highlightActiveRow(prev, nextIdx);
      if (settings.subtitle.enabled && nextIdx >= 0) {
        scheduler.updatePlayheadIndex(nextIdx);
      }
    }
  };

  let lastRefinePumpAt = 0;
  const handleVideoTimeUpdate = () => {
    syncActiveCueFromVideo();
    if (!settings.subtitle.enabled) return;
    const now = Date.now();
    if (now - lastRefinePumpAt > 2000) {
      lastRefinePumpAt = now;
      pumpRefinement();
    }
  };

  const handleVideoSeeked = () => {
    if (!videoEl || cues.length === 0 || isAdActive) return;
    const idx = findNearestCueIndex(cues, videoEl.currentTime * 1000);
    if (settings.subtitle.enabled) {
      scheduler.onSeekToIndex(idx);
    }
    syncActiveCueFromVideo();
    if (settings.subtitle.enabled) pumpRefinement();
  };

  const bindVideoElement = () => {
    const found = adapter.getVideoElement();
    if (found && found !== videoEl) {
      videoEl?.removeEventListener('timeupdate', handleVideoTimeUpdate);
      videoEl?.removeEventListener('seeked', handleVideoSeeked);
      videoEl = found;
      videoEl.addEventListener('timeupdate', handleVideoTimeUpdate);
      videoEl.addEventListener('seeked', handleVideoSeeked);
    }
  };

  const ensureMounted = (): HTMLElement | null => {
    const targetPlayer = adapter.getPlayerElement();
    if (!targetPlayer) return null;

    playerEl = targetPlayer;
    bindVideoElement();

    if (overlayHost && overlayHost.parentElement === playerEl) {
      updateOverlayPosition();
      return playerEl;
    }
    overlayHost?.remove();

    const mounted = mountShadowHost({
      id: adapter.overlayHostId,
      cssText: `position:absolute;inset:0;pointer-events:none;z-index:62;overflow:hidden;font-family:${UI_FONT_STACK};`,
      styles: subtitleStyles,
      mode: adapter.shadowMode,
      parent: playerEl,
    });
    overlayHost = mounted.host;

    toolbarEl = document.createElement('div');
    toolbarEl.className = 'jx-yt-bar';

    overlayToggleBtn = document.createElement('button');
    overlayToggleBtn.type = 'button';
    overlayToggleBtn.className = 'jx-yt-pill-btn';
    overlayToggleBtn.title = t('yt.pillTitle');
    overlayToggleBtn.textContent = formatToggleLabel(settings.subtitle.enabled);
    overlayToggleBtn.classList.toggle('active', settings.subtitle.enabled);
    overlayToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextEnabled = !settings.subtitle.enabled;
      adapter.onUserToggle?.(nextEnabled);
      patchSubtitleSettings({ enabled: nextEnabled });
      if (nextEnabled && cues.length === 0) {
        adapter.onEnableWithoutCues?.(playerEl);
      } else if (nextEnabled && cues.length > 0) {
        const curMs = (videoEl?.currentTime ?? 0) * 1000;
        scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
      } else if (!nextEnabled) {
        scheduler.pause();
        refineAbort?.abort();
        refineAbort = null;
        clearLiveFallback();
      }
      renderOverlayCue();
    });

    const sidebarBtn = document.createElement('button');
    sidebarBtn.type = 'button';
    sidebarBtn.className = 'jx-yt-pill-btn';
    sidebarBtn.textContent = t('yt.sidebarTitle');
    sidebarBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      sidebar.toggle();
    });

    toolbarEl.append(overlayToggleBtn, sidebarBtn);

    overlayBox = document.createElement('div');
    overlayBox.className = 'jx-yt-sub-box';

    overlayTransEl = document.createElement('div');
    overlayTransEl.className = 'jx-yt-trans';
    overlayOrigEl = document.createElement('div');
    overlayOrigEl.className = 'jx-yt-orig';
    overlayBox.append(overlayTransEl, overlayOrigEl);
    attachDragBehavior(overlayBox);

    mounted.shadow.append(toolbarEl, overlayBox);
    updateOverlayPosition();
    renderOverlayCue();
    return playerEl;
  };

  const unmountOverlay = () => {
    detachDragListeners?.();
    overlayHost?.remove();
    overlayHost = null;
    toolbarEl = null;
    overlayBox = null;
    overlayTransEl = null;
    overlayOrigEl = null;
    overlayToggleBtn = null;
    sidebar.close();
    ensureNativeCaptionHideStyle(false);
  };

  const resetVideo = (newVideoId: string, newTitle = '') => {
    scheduler.cancelAll();
    clearLiveFallback();
    liveTranslationMemo.clear();
    refineAbort?.abort();
    refineAbort = null;
    refiner.reset();

    currentVideoId = newVideoId;
    currentVideoTitle = newTitle;
    currentTrackKey = '';
    currentTrackIsForced = false;
    currentAllowRefinement = false;
    switchRequested = false;
    humanActiveIndex = -1;
    cues = [];
    activeCueIndex = -1;
    videoUsage = createEmptyUsage();
    engineLabel = '';

    renderOverlayCue();
    sidebar.renderList();
    ensureNativeCaptionHideStyle(false);

    if (newVideoId && settings.subtitle.enabled) {
      tryHydrateFromVideoCache(newVideoId).catch(() => {});
    }
  };

  const handleFullscreenChange = () => {
    sidebar.syncFullscreenParent();
    updateOverlayPosition();
  };
  document.addEventListener('fullscreenchange', handleFullscreenChange);

  return {
    ensureMounted,
    unmountOverlay,
    bindVideoElement,
    resetVideo,

    getVideoId: () => currentVideoId,
    hasCues: () => cues.length > 0,
    getTargetLang: () => settings.targetLang,
    isSubtitleEnabled: () => settings.subtitle.enabled,

    setVideoTitle(title: string) {
      if (title && title !== currentVideoTitle) {
        currentVideoTitle = title;
      }
    },

    setAdActive(nextAd: boolean) {
      if (nextAd !== isAdActive) {
        isAdActive = nextAd;
        renderOverlayCue();
      }
    },

    refreshOverlayLayout() {
      updateOverlayPosition();
    },

    ingestHumanTrack(tokens: RawWordToken[]) {
      if (tokens.length === 0) return;
      refiner.setHumanTokens(tokens);
      if (cues.length > 0) {
        refiner.applyHumanToCues(cues, settings.targetLang);
        if (settings.subtitle.enabled) {
          const curMs = (videoEl?.currentTime ?? 0) * 1000;
          scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
        }
        sidebar.renderList();
        renderOverlayCue();
      } else if (settings.subtitle.enabled && !switchRequested) {
        switchRequested = true;
        const targetPrefix = settings.targetLang.split('-')[0].toLowerCase();
        adapter.onRequestSourceTrackSwitch?.(targetPrefix);
      }
    },

    ingestSourceTrack(input: IngestSourceTrackInput) {
      if (input.tokens.length === 0) return;
      if (input.trackKey === currentTrackKey && cues.length > 0) return;

      // Never let a sparse forced-narrative track overwrite a full dialogue subtitle track
      if (input.isForced && cues.length >= 20 && !currentTrackIsForced) {
        return;
      }

      const now = Date.now();
      if (cues.length > 0 && !currentTrackIsForced && now - lastTrackAcceptAt < 350) return;
      lastTrackAcceptAt = now;

      let segmented: SubtitleCue[];
      if (input.presegmentedCues && input.presegmentedCues.length > 0) {
        segmented = input.presegmentedCues.map((c, index) => ({
          ...c,
          index,
          status: 'idle' as const,
        }));
      } else if (refiner.hasHumanTrack() && !input.allowLlmRefinement) {
        segmented = input.tokens
          .filter((tok) => tok.text.trim())
          .map((tok, index) => ({
            index,
            startMs: tok.startMs,
            endMs: Math.max(tok.endMs, tok.startMs + 300),
            text: tok.text.replace(/\s+/g, ' ').trim(),
            status: 'idle' as const,
          }));
      } else {
        segmented = segmentTokensIntoSentences(input.tokens);
      }
      if (segmented.length === 0) return;

      clearLiveFallback();
      currentTrackKey = input.trackKey;
      currentTrackIsForced = Boolean(input.isForced);
      currentAllowRefinement = input.allowLlmRefinement;
      refiner.setSourceTokens(input.tokens);

      cues = inheritCompletedTranslations(cues, segmented);
      refiner.applyHumanToCues(cues, settings.targetLang);

      const curMs = (videoEl?.currentTime ?? 0) * 1000;
      if (settings.subtitle.enabled) {
        scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
        if (currentAllowRefinement) pumpRefinement();
      }

      sidebar.renderList();
      syncActiveCueFromVideo();
    },

    ingestLiveTextFallback(rawText: string) {
      if (cues.length > 0 || !settings.subtitle.enabled) return;
      const cleaned = rawText.replace(/\s+/g, ' ').trim();
      if (cleaned === liveOrigText) return;

      liveAbort?.abort();
      liveAbort = null;
      liveOrigText = cleaned;

      if (!cleaned) {
        liveTransText = '';
        liveStatus = 'idle';
        renderOverlayCue();
        return;
      }

      const memoKey = `${settings.targetLang}::${cleaned}`;
      const memoized = liveTranslationMemo.get(memoKey);
      if (memoized) {
        liveTransText = memoized;
        liveStatus = 'done';
        renderOverlayCue();
        return;
      }

      liveTransText = '';
      liveStatus = 'translating';
      renderOverlayCue();

      const ac = new AbortController();
      liveAbort = ac;
      streamClient
        .translateBatch({
          items: [{ id: 1, text: cleaned }],
          targetLang: settings.targetLang,
          priority: 0,
          scene: 'subtitle',
          context: currentVideoTitle ? { pageTitle: currentVideoTitle } : undefined,
          signal: ac.signal,
          onItemUpdate(u) {
            if (liveAbort !== ac) return;
            liveTransText = u.text;
            liveStatus = u.done ? 'done' : 'translating';
            if (u.done && u.text.trim()) {
              if (liveTranslationMemo.size > 400) liveTranslationMemo.clear();
              liveTranslationMemo.set(memoKey, u.text);
            }
            renderOverlayCue();
          },
        })
        .then((res) => {
          if (res.usage) videoUsage = mergeUsage(videoUsage, res.usage);
          if (res.engineLabel) engineLabel = res.engineLabel;
          sidebar.updateMeta();
        })
        .catch((err) => {
          if (err instanceof AbortedError || liveAbort !== ac) return;
          liveStatus = 'idle';
          renderOverlayCue();
        });
    },

    updateSettings(next: UserSettings) {
      const prevScope = getCurrentVideoCacheScope();
      const langChanged = next.targetLang !== settings.targetLang;
      const enabledChanged = next.subtitle.enabled !== settings.subtitle.enabled;
      const segChanged = next.subtitle.useLlmSegmentation !== settings.subtitle.useLlmSegmentation;
      settings = next;
      const scopeChanged = prevScope !== getCurrentVideoCacheScope();
      updateOverlayPosition();

      if (langChanged || scopeChanged) {
        clearLiveFallback();
        liveTranslationMemo.clear();
      }

      if ((langChanged || scopeChanged) && cues.length > 0) {
        if (langChanged) {
          refiner.clearHumanTrack();
          switchRequested = false;
          humanActiveIndex = -1;
        }
        for (const c of cues) {
          c.translated = undefined;
          c.status = 'idle';
        }
        const curMs = (videoEl?.currentTime ?? 0) * 1000;
        if (settings.subtitle.enabled) {
          scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
        } else {
          scheduler.pause();
          refineAbort?.abort();
          refineAbort = null;
        }
        sidebar.renderList();
      } else if (enabledChanged) {
        if (settings.subtitle.enabled && cues.length > 0) {
          const curMs = (videoEl?.currentTime ?? 0) * 1000;
          scheduler.setTrack(cues, currentVideoTitle, findNearestCueIndex(cues, curMs));
        } else if (!settings.subtitle.enabled) {
          scheduler.pause();
          refineAbort?.abort();
          refineAbort = null;
          clearLiveFallback();
        }
      }

      if (
        segChanged &&
        currentAllowRefinement &&
        settings.subtitle.enabled &&
        settings.subtitle.useLlmSegmentation &&
        refiner.getRawTokenCount() > 0
      ) {
        refiner.enableRefinement();
        pumpRefinement();
      }

      renderOverlayCue();
      sidebar.updateMeta();
    },

    toggleSidebar: () => sidebar.toggle(),

    destroy() {
      detachDragListeners?.();
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      videoEl?.removeEventListener('timeupdate', handleVideoTimeUpdate);
      videoEl?.removeEventListener('seeked', handleVideoSeeked);
      if (persistTimer !== null) window.clearTimeout(persistTimer);
      clearLiveFallback();
      refineAbort?.abort();
      scheduler.cancelAll();
      streamClient.dispose();
      overlayHost?.remove();
      sidebar.destroy();
      ensureNativeCaptionHideStyle(false);
    },
  };
}
