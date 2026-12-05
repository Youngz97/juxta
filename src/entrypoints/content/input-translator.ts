import { UI_FONT_STACK, mountShadowHost } from '@/entrypoints/content/shadow-ui';
import { getUiLocale, t } from '@/lib/i18n';
import { getLanguageDisplayLabel } from '@/lib/settings/defaults';
import { createStreamClient } from '@/lib/stream-client';
import type { UserSettings } from '@/types';

const INPUT_TOAST_HOST_ID = 'juxta-input-toast-root';
const TRIPLE_SPACE_WINDOW_MS = 700;

const TOAST_STYLES = `
  .jx-in-toast {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 999px;
    background: #0f172a;
    color: #f8fafc;
    font-size: 12px;
    box-shadow: 0 10px 24px rgba(15, 23, 42, 0.25);
    border: 1px solid rgba(255, 255, 255, 0.14);
  }
  .jx-in-undo {
    border: none;
    background: #2563eb;
    color: #fff;
    font-size: 11px;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 999px;
    cursor: pointer;
  }
  .jx-in-undo:hover {
    background: #1d4ed8;
  }
`;

type EditableTarget = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

function isSupportedInputTarget(el: EventTarget | null): el is EditableTarget {
  if (!(el instanceof HTMLElement)) return false;
  if (el.closest('[data-juxta-ui], .cm-content, .CodeMirror, .monaco-editor, .ace_editor')) {
    return false;
  }

  if (el instanceof HTMLTextAreaElement) {
    return !el.readOnly && !el.disabled;
  }
  if (el instanceof HTMLInputElement) {
    const allowed = new Set(['text', 'search', '']);
    return allowed.has((el.type || '').toLowerCase()) && !el.readOnly && !el.disabled;
  }
  return el.isContentEditable;
}

function readEditableText(el: EditableTarget): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value;
  }
  return el.innerText || el.textContent || '';
}

export function writeEditableText(el: EditableTarget, nextText: string): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, nextText);
    else el.value = nextText;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextText }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  el.focus();
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  let inserted = false;
  try {
    inserted = document.execCommand('insertText', false, nextText);
  } catch {
    inserted = false;
  }

  if (!inserted) {
    el.textContent = nextText;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextText }));
  }
}

export interface InputTranslatorController {
  updateSettings(settings: UserSettings): void;
  destroy(): void;
}

export function createInputTranslatorController(
  initialSettings: UserSettings,
): InputTranslatorController {
  let settings = initialSettings;
  const streamClient = createStreamClient();
  let activeAbort: AbortController | null = null;
  let spaceTimestamps: number[] = [];
  let lastSpaceTarget: EditableTarget | null = null;

  let toastHost: HTMLDivElement | null = null;
  let toastHideTimer: number | null = null;

  const hideToast = () => {
    if (toastHideTimer !== null) {
      window.clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    toastHost?.remove();
    toastHost = null;
  };

  const showToast = (
    anchorEl: HTMLElement,
    message: string,
    undoHandler?: () => void,
    autoHideMs = 3800,
  ) => {
    hideToast();
    if (!document.body) return;

    const rect = anchorEl.getBoundingClientRect();
    const top = Math.max(10, Math.min(window.innerHeight - 46, rect.top - 38));
    const left = Math.max(10, Math.min(window.innerWidth - 260, rect.left));
    const mounted = mountShadowHost({
      id: INPUT_TOAST_HOST_ID,
      cssText: `position:fixed;left:${Math.round(left)}px;top:${Math.round(top)}px;z-index:2147483647;font-family:${UI_FONT_STACK};`,
      styles: TOAST_STYLES,
      mode: 'closed',
    });
    toastHost = mounted.host;

    const wrap = document.createElement('div');
    wrap.className = 'jx-in-toast';
    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    wrap.appendChild(textSpan);

    if (undoHandler) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'jx-in-undo';
      undoBtn.textContent = t('common.undo');
      undoBtn.addEventListener('mousedown', (e) => e.preventDefault());
      undoBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        undoHandler();
        hideToast();
      });
      wrap.appendChild(undoBtn);
    }

    mounted.shadow.appendChild(wrap);
    if (autoHideMs > 0) {
      toastHideTimer = window.setTimeout(hideToast, autoHideMs);
    }
  };

  const cancelActive = () => {
    activeAbort?.abort();
    activeAbort = null;
  };

  const triggerTranslate = (target: EditableTarget, stripTrailingSpaces: boolean) => {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      if (target.querySelector('.gmail_quote, .gmail_signature, blockquote[type="cite"]')) {
        showToast(target, t('input.gmailProtected'), undefined, 2600);
        return;
      }
      if (target.querySelector('table, img, pre, code')) {
        showToast(
          target,
          getUiLocale() === 'zh-CN'
            ? '检测到表格、图片或代码块，为避免丢失格式已跳过原地替换'
            : 'Skipped to preserve rich blocks (tables, images, or code)',
          undefined,
          2600,
        );
        return;
      }
    }

    const raw = readEditableText(target);
    const cleaned = stripTrailingSpaces ? raw.replace(/[ \u00a0]{1,4}$/, '').trim() : raw.trim();
    if (cleaned.length < 2) return;

    cancelActive();
    const abortController = new AbortController();
    activeAbort = abortController;
    const targetLang = settings.inputTranslate.targetLang;
    let accumulated = '';

    showToast(target, t('input.translating'), undefined, 0);

    streamClient
      .streamTextAction({
        mode: 'translate',
        text: cleaned,
        pageTitle: document.title || undefined,
        targetLang,
        signal: abortController.signal,
        onDelta(delta) {
          accumulated += delta;
        },
      })
      .then(() => {
        if (activeAbort !== abortController) return;
        activeAbort = null;
        const finalText = accumulated.trim();
        if (!target.isConnected || !finalText) {
          hideToast();
          return;
        }
        const currentNow = readEditableText(target).replace(/[ \u00a0]{1,4}$/, '').trim();
        if (currentNow && currentNow === cleaned) {
          writeEditableText(target, finalText);
          showToast(
            target,
            t('input.done', { lang: getLanguageDisplayLabel(targetLang) }),
            () => {
              if (target.isConnected) writeEditableText(target, cleaned);
            },
          );
        } else {
          hideToast();
        }
      })
      .catch((err) => {
        if (activeAbort !== abortController || abortController.signal.aborted) return;
        activeAbort = null;
        if (target.isConnected) {
          const message = err instanceof Error ? err.message : t('error.page.generic');
          showToast(target, t('input.failed', { error: message }), undefined, 3200);
        } else {
          hideToast();
        }
      });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!settings.inputTranslate.enabled || event.isComposing || event.repeat) return;

    const target = event.target;
    if (!isSupportedInputTarget(target)) {
      spaceTimestamps = [];
      lastSpaceTarget = null;
      return;
    }

    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.code === 'KeyT' || event.key.toLowerCase() === 't')
    ) {
      event.preventDefault();
      event.stopPropagation();
      spaceTimestamps = [];
      triggerTranslate(target, false);
      return;
    }

    if (
      settings.inputTranslate.triggerByTripleSpace &&
      event.key === ' ' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      const now = Date.now();
      if (lastSpaceTarget !== target) {
        spaceTimestamps = [];
        lastSpaceTarget = target;
      }
      spaceTimestamps = spaceTimestamps.filter((ts) => now - ts <= TRIPLE_SPACE_WINDOW_MS);
      spaceTimestamps.push(now);

      if (spaceTimestamps.length >= 3) {
        spaceTimestamps = [];
        event.preventDefault();
        triggerTranslate(target, true);
      }
    } else if (event.key !== 'Shift' && event.key !== 'Alt' && event.key !== 'Control') {
      spaceTimestamps = [];
    }
  };

  document.addEventListener('keydown', handleKeyDown, true);

  return {
    updateSettings(next: UserSettings) {
      settings = next;
      if (!settings.inputTranslate.enabled) {
        cancelActive();
        hideToast();
      }
    },
    destroy() {
      cancelActive();
      hideToast();
      document.removeEventListener('keydown', handleKeyDown, true);
      streamClient.dispose();
    },
  };
}
