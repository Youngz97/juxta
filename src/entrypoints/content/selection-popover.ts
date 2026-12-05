import popoverStyles from '@/entrypoints/content/selection-popover.css?inline';
import { UI_FONT_STACK, mountShadowHost } from '@/entrypoints/content/shadow-ui';
import { t } from '@/lib/i18n';
import { sendToBackground } from '@/lib/messaging';
import { shouldTranslateText } from '@/lib/page/dom-extractor';
import { createStreamClient } from '@/lib/stream-client';
import {
  getEngineLabel,
  getEngineScopeKey,
  resolveEngine,
  resolveLlmProfile,
  type ResolvedEngine,
} from '@/lib/translation/engine';
import { getGlossaryFingerprint } from '@/lib/translation/glossary';
import { extractSelectionContext } from '@/lib/translation/text-action-prompt';
import type { TextActionMode, UserSettings } from '@/types';

const SELECTION_HOST_ID = 'juxta-selection-root';
const MIN_SELECTION_CHARS = 2;
const MAX_SELECTION_CHARS = 1500;

interface SelectionSnapshot {
  text: string;
  context: string;
  pageTitle: string;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(target.closest('input, textarea, select, [contenteditable="true"], [data-juxta-ui]'))
  );
}

function clampPosition(
  left: number,
  top: number,
  width: number,
  height: number,
  margin = 10,
): { left: number; top: number } {
  return {
    left: Math.max(margin, Math.min(left, window.innerWidth - width - margin)),
    top: Math.max(margin, Math.min(top, window.innerHeight - height - margin)),
  };
}

export interface SelectionPopoverController {
  updateSettings(settings: UserSettings): void;
  destroy(): void;
}

export function createSelectionPopoverController(
  initialSettings: UserSettings,
): SelectionPopoverController {
  let settings = initialSettings;
  let host: HTMLDivElement | null = null;
  let container: HTMLDivElement | null = null;

  const streamClient = createStreamClient();
  let activeAbort: AbortController | null = null;
  let mouseUpTimer: number | null = null;

  let currentSnapshot: SelectionSnapshot | null = null;
  let currentMode: TextActionMode = 'translate';
  let viewState: 'hidden' | 'icon' | 'card' = 'hidden';
  let resultText = '';
  let status: 'idle' | 'streaming' | 'done' | 'error' | 'needKey' = 'idle';
  let errorText = '';
  let copied = false;
  let copyTimer: number | null = null;

  const cache = new Map<string, string>();

  let iconBtn: HTMLButtonElement | null = null;
  let cardEl: HTMLDivElement | null = null;
  let tabTranslateBtn: HTMLButtonElement | null = null;
  let tabExplainBtn: HTMLButtonElement | null = null;
  let copyBtn: HTMLButtonElement | null = null;
  let sourceEl: HTMLDivElement | null = null;
  let bodyEl: HTMLDivElement | null = null;
  let footerModelEl: HTMLSpanElement | null = null;

  const getModeEngine = (mode: TextActionMode): ResolvedEngine => {
    const resolved = resolveEngine(settings);
    if (mode === 'explain' && resolved.kind === 'free') {
      const llmProfile = resolveLlmProfile(settings);
      return llmProfile ? { kind: 'llm', profile: llmProfile } : resolved;
    }
    return resolved;
  };

  const getCacheKey = (snap: SelectionSnapshot, mode: TextActionMode): string => {
    const scope = getEngineScopeKey(getModeEngine(mode), getGlossaryFingerprint(settings.glossary));
    return `${scope}:${settings.targetLang}:${mode}:${snap.text}::${snap.context.slice(0, 120)}`;
  };

  const cancelActiveRequest = () => {
    activeAbort?.abort();
    activeAbort = null;
  };

  const ensureMounted = () => {
    if (host && host.isConnected) return;
    if (!document.body) return;

    const mounted = mountShadowHost({
      id: SELECTION_HOST_ID,
      cssText: `position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;font-family:${UI_FONT_STACK};`,
      styles: popoverStyles,
      mode: 'closed',
    });
    host = mounted.host;

    container = document.createElement('div');
    container.className = 'jx-anchor';

    iconBtn = document.createElement('button');
    iconBtn.type = 'button';
    iconBtn.className = 'jx-trigger-btn';
    iconBtn.title = t('selection.triggerTitle');
    const dot = document.createElement('span');
    dot.className = 'jx-trigger-dot';
    const iconLabel = document.createElement('span');
    iconLabel.textContent = t('selection.triggerLabel');
    iconBtn.append(dot, iconLabel);
    iconBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    iconBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCardAndRun('translate');
    });

    cardEl = document.createElement('div');
    cardEl.className = 'jx-card';

    const header = document.createElement('div');
    header.className = 'jx-header';

    const tabs = document.createElement('div');
    tabs.className = 'jx-tabs';

    tabTranslateBtn = document.createElement('button');
    tabTranslateBtn.type = 'button';
    tabTranslateBtn.className = 'jx-tab';
    tabTranslateBtn.textContent = t('selection.tabTranslate');
    tabTranslateBtn.addEventListener('click', () => openCardAndRun('translate'));

    tabExplainBtn = document.createElement('button');
    tabExplainBtn.type = 'button';
    tabExplainBtn.className = 'jx-tab';
    tabExplainBtn.textContent = t('selection.tabExplain');
    tabExplainBtn.addEventListener('click', () => openCardAndRun('explain'));

    tabs.append(tabTranslateBtn, tabExplainBtn);

    const actions = document.createElement('div');
    actions.className = 'jx-actions';

    copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'jx-icon-btn';
    copyBtn.textContent = t('common.copy');
    copyBtn.addEventListener('click', () => {
      if (!resultText.trim()) return;
      navigator.clipboard
        ?.writeText(resultText.trim())
        .then(() => {
          copied = true;
          renderCardContent();
          if (copyTimer !== null) window.clearTimeout(copyTimer);
          copyTimer = window.setTimeout(() => {
            copied = false;
            renderCardContent();
          }, 1500);
        })
        .catch(() => {});
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'jx-icon-btn';
    closeBtn.textContent = '✕';
    closeBtn.title = `${t('common.close')} (Esc)`;
    closeBtn.addEventListener('click', () => hide());

    actions.append(copyBtn, closeBtn);
    header.append(tabs, actions);

    sourceEl = document.createElement('div');
    sourceEl.className = 'jx-source';

    bodyEl = document.createElement('div');
    bodyEl.className = 'jx-body';

    const footer = document.createElement('div');
    footer.className = 'jx-footer';
    footerModelEl = document.createElement('span');
    const escHint = document.createElement('span');
    escHint.textContent = 'Esc';
    footer.append(footerModelEl, escHint);

    cardEl.append(header, sourceEl, bodyEl, footer);
    container.append(iconBtn, cardEl);
    mounted.shadow.appendChild(container);
  };

  const positionContainer = (width: number, height: number) => {
    if (!container || !currentSnapshot) return;
    const { rect } = currentSnapshot;
    const spaceBelow = window.innerHeight - rect.bottom;
    const preferTop = spaceBelow >= height + 14 ? rect.bottom + 8 : rect.top - height - 8;
    const preferLeft = viewState === 'icon' ? rect.right + 4 : rect.left;
    const pos = clampPosition(preferLeft, preferTop, width, height);
    container.style.left = `${Math.round(pos.left)}px`;
    container.style.top = `${Math.round(pos.top)}px`;
  };

  const renderCardContent = () => {
    if (!tabTranslateBtn || !tabExplainBtn || !sourceEl || !bodyEl || !copyBtn || !footerModelEl) {
      return;
    }

    tabTranslateBtn.classList.toggle('active', currentMode === 'translate');
    tabExplainBtn.classList.toggle('active', currentMode === 'explain');
    copyBtn.textContent = copied ? t('common.copied') : t('common.copy');
    copyBtn.style.visibility = resultText.trim() ? 'visible' : 'hidden';

    const modeEngine = getModeEngine(currentMode);
    footerModelEl.textContent = status === 'needKey' ? '' : getEngineLabel(modeEngine);

    if (currentSnapshot) {
      sourceEl.textContent = currentSnapshot.text;
    }

    bodyEl.classList.remove('jx-cursor');
    bodyEl.replaceChildren();

    if (status === 'needKey') {
      const wrap = document.createElement('div');
      wrap.className = 'jx-need-key';
      const msg = document.createElement('span');
      msg.textContent = t('error.noLlm');
      const setup = document.createElement('button');
      setup.type = 'button';
      setup.className = 'jx-setup';
      setup.textContent = t('selection.openSettings');
      setup.addEventListener('click', () => {
        sendToBackground({ type: 'OPEN_OPTIONS' }).catch(() => {});
        hide();
      });
      wrap.append(msg, setup);
      bodyEl.appendChild(wrap);
      return;
    }

    if (status === 'error') {
      const errWrap = document.createElement('div');
      errWrap.className = 'jx-error';
      const msg = document.createElement('span');
      msg.textContent = errorText;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'jx-retry';
      retry.textContent = t('common.retry');
      retry.addEventListener('click', () => openCardAndRun(currentMode, true));
      errWrap.append(msg, retry);
      bodyEl.appendChild(errWrap);
      return;
    }

    if (status === 'streaming' && !resultText) {
      const loading = document.createElement('span');
      loading.className = 'jx-loading';
      loading.textContent =
        currentMode === 'explain'
          ? t('selection.loadingExplain')
          : t('selection.loadingTranslate');
      bodyEl.appendChild(loading);
      return;
    }

    bodyEl.textContent = resultText;
    if (status === 'streaming') {
      bodyEl.classList.add('jx-cursor');
    }
  };

  const openCardAndRun = (mode: TextActionMode, force = false) => {
    if (!currentSnapshot) return;
    const snap = currentSnapshot;
    const modeEngine = getModeEngine(mode);

    ensureMounted();
    if (!container || !iconBtn || !cardEl) return;

    cancelActiveRequest();
    currentMode = mode;
    viewState = 'card';
    copied = false;
    iconBtn.style.display = 'none';
    cardEl.style.display = 'flex';
    container.classList.add('visible');

    positionContainer(372, 220);

    if (mode === 'explain' && modeEngine.kind !== 'llm') {
      resultText = '';
      errorText = '';
      status = 'needKey';
      renderCardContent();
      return;
    }

    const cacheKey = getCacheKey(snap, mode);
    if (!force && cache.has(cacheKey)) {
      resultText = cache.get(cacheKey) ?? '';
      status = 'done';
      errorText = '';
      renderCardContent();
      return;
    }

    resultText = '';
    errorText = '';
    status = 'streaming';
    renderCardContent();

    const abortController = new AbortController();
    activeAbort = abortController;

    streamClient
      .streamTextAction({
        mode,
        text: snap.text,
        context: snap.context,
        pageTitle: snap.pageTitle,
        targetLang: settings.targetLang,
        signal: abortController.signal,
        onDelta(delta) {
          if (activeAbort !== abortController) return;
          resultText += delta;
          status = 'streaming';
          renderCardContent();
        },
      })
      .then(() => {
        if (activeAbort !== abortController) return;
        activeAbort = null;
        status = 'done';
        if (resultText.trim()) cache.set(cacheKey, resultText.trim());
        renderCardContent();
      })
      .catch((err) => {
        if (activeAbort !== abortController || abortController.signal.aborted) return;
        activeAbort = null;
        status = 'error';
        errorText = err instanceof Error ? err.message : t('error.page.generic');
        renderCardContent();
      });
  };

  const showIcon = () => {
    ensureMounted();
    if (!container || !iconBtn || !cardEl) return;
    viewState = 'icon';
    iconBtn.style.display = 'inline-flex';
    cardEl.style.display = 'none';
    container.classList.add('visible');
    positionContainer(52, 32);
  };

  const hide = () => {
    cancelActiveRequest();
    viewState = 'hidden';
    currentSnapshot = null;
    container?.classList.remove('visible');
  };

  const handleMouseUp = (event: MouseEvent) => {
    if (!settings.enableSelectionTranslate || event.button !== 0) return;
    if (isEditableTarget(event.target)) return;
    if (host && event.composedPath().includes(host)) return;

    if (mouseUpTimer !== null) window.clearTimeout(mouseUpTimer);
    mouseUpTimer = window.setTimeout(() => {
      mouseUpTimer = null;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

      const selectedText = selection.toString().replace(/\s+/g, ' ').trim();
      if (selectedText.length < MIN_SELECTION_CHARS || selectedText.length > MAX_SELECTION_CHARS) {
        return;
      }
      if (!shouldTranslateText(selectedText, settings.targetLang)) return;

      const range = selection.getRangeAt(0);
      const rawRect = range.getBoundingClientRect();
      const rect =
        rawRect.width === 0 && rawRect.height === 0
          ? {
              left: event.clientX,
              top: event.clientY,
              right: event.clientX,
              bottom: event.clientY,
              width: 0,
              height: 0,
            }
          : {
              left: rawRect.left,
              top: rawRect.top,
              right: rawRect.right,
              bottom: rawRect.bottom,
              width: rawRect.width,
              height: rawRect.height,
            };

      currentSnapshot = {
        text: selectedText,
        context: extractSelectionContext(selection),
        pageTitle: document.title || '',
        rect,
      };

      if (settings.selectionTriggerMode === 'direct') openCardAndRun('translate');
      else showIcon();
    }, 16);
  };

  const handleMouseDown = (event: MouseEvent) => {
    if (viewState === 'hidden') return;
    if (host && event.composedPath().includes(host)) return;
    hide();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && viewState !== 'hidden') hide();
  };

  document.addEventListener('mouseup', handleMouseUp, true);
  document.addEventListener('mousedown', handleMouseDown, true);
  document.addEventListener('keydown', handleKeyDown, true);

  return {
    updateSettings(next: UserSettings) {
      settings = next;
      if (!settings.enableSelectionTranslate && viewState !== 'hidden') hide();
    },
    destroy() {
      hide();
      if (mouseUpTimer !== null) window.clearTimeout(mouseUpTimer);
      if (copyTimer !== null) window.clearTimeout(copyTimer);
      document.removeEventListener('mouseup', handleMouseUp, true);
      document.removeEventListener('mousedown', handleMouseDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      streamClient.dispose();
      host?.remove();
      host = null;
    },
  };
}
