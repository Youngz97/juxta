import {
  findTranslatableBlockAtPoint,
  type ExtractedBlock,
} from '@/lib/page/dom-extractor';
import type { HoverTriggerKey, TargetLanguage, UserSettings } from '@/types';

const HOVER_DWELL_MS = 170;

function matchesModifierEvent(event: KeyboardEvent, key: HoverTriggerKey): boolean {
  if (key === 'off') return false;
  if (key === 'Alt') return event.key === 'Alt';
  if (key === 'Shift') return event.key === 'Shift';
  if (key === 'Control') return event.key === 'Control';
  return false;
}

function isModifierActiveOnMouse(event: MouseEvent, key: HoverTriggerKey): boolean {
  if (key === 'off') return false;
  if (key === 'Alt') return event.altKey;
  if (key === 'Shift') return event.shiftKey;
  if (key === 'Control') return event.ctrlKey;
  return false;
}

export interface HoverTranslateController {
  updateSettings(settings: UserSettings): void;
  destroy(): void;
}

/**
 * 快捷键悬停单段翻译控制器：
 * - 未按下修饰键时 mousemove 仅记录坐标 O(1) 返回，零 DOM 扫描开销；
 * - 按住修饰键（默认 Option/Alt）悬停段落 170ms 即流式翻译该段，松开再按可折叠还原；
 * - 若按住修饰键期间按了其它按键（如 Option+S 整页翻译），自动取消本次悬停触发，绝不冲突。
 */
export function createHoverTranslateController(
  initialSettings: UserSettings,
  onTriggerBlock: (block: ExtractedBlock) => void,
): HoverTranslateController {
  let enabled = initialSettings.enableHoverTranslate;
  let triggerKey: HoverTriggerKey = initialSettings.hoverTriggerKey;
  let targetLang: TargetLanguage = initialSettings.targetLang;

  let modifierHeld = false;
  let comboUsedDuringHold = false;
  let lastClientX = -1;
  let lastClientY = -1;

  let previewEl: HTMLElement | null = null;
  let dwellTimer: number | null = null;
  let triggeredInHold = new WeakSet<HTMLElement>();

  const clearPreview = () => {
    if (previewEl) {
      previewEl.removeAttribute('data-jx-hover-preview');
      previewEl = null;
    }
    if (dwellTimer !== null) {
      window.clearTimeout(dwellTimer);
      dwellTimer = null;
    }
  };

  const evaluateTarget = (target: EventTarget | null) => {
    if (!enabled || triggerKey === 'off' || !modifierHeld || comboUsedDuringHold) {
      clearPreview();
      return;
    }

    const found = findTranslatableBlockAtPoint(target, targetLang);
    if (!found) {
      clearPreview();
      return;
    }

    if (triggeredInHold.has(found.element)) {
      if (previewEl && previewEl !== found.element) {
        clearPreview();
      }
      return;
    }

    if (previewEl === found.element) {
      return;
    }

    clearPreview();
    previewEl = found.element;
    previewEl.setAttribute('data-jx-hover-preview', '1');

    dwellTimer = window.setTimeout(() => {
      dwellTimer = null;
      if (!modifierHeld || comboUsedDuringHold || previewEl !== found.element) return;
      if (!found.element.isConnected) {
        clearPreview();
        return;
      }
      triggeredInHold.add(found.element);
      clearPreview();
      onTriggerBlock(found);
    }, HOVER_DWELL_MS);
  };

  const isEditableFocused = (): boolean => {
    const active = document.activeElement;
    if (!active || !(active instanceof HTMLElement)) return false;
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable;
  };

  const handleMouseMove = (event: MouseEvent) => {
    lastClientX = event.clientX;
    lastClientY = event.clientY;
    if (!enabled || triggerKey === 'off') return;
    if (!modifierHeld) return;
    if (event.buttons !== 0 || isEditableFocused()) {
      clearPreview();
      return;
    }

    if (!isModifierActiveOnMouse(event, triggerKey)) {
      modifierHeld = false;
      clearPreview();
      return;
    }

    evaluateTarget(event.target);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!enabled || triggerKey === 'off') return;

    if (matchesModifierEvent(event, triggerKey)) {
      if (modifierHeld) return;
      if (isEditableFocused()) return;
      modifierHeld = true;
      comboUsedDuringHold = false;
      triggeredInHold = new WeakSet<HTMLElement>();

      if (lastClientX >= 0 && lastClientY >= 0) {
        const el = document.elementFromPoint(lastClientX, lastClientY);
        evaluateTarget(el);
      }
      return;
    }

    // 修饰键按下期间如果按了其他键（例如 Option+S），立即取消悬停翻译避免快捷键冲突
    if (modifierHeld) {
      comboUsedDuringHold = true;
      clearPreview();
    }
  };

  const handleKeyUp = (event: KeyboardEvent) => {
    if (matchesModifierEvent(event, triggerKey)) {
      modifierHeld = false;
      comboUsedDuringHold = false;
      triggeredInHold = new WeakSet<HTMLElement>();
      clearPreview();
    }
  };

  const handleBlur = () => {
    modifierHeld = false;
    comboUsedDuringHold = false;
    triggeredInHold = new WeakSet<HTMLElement>();
    clearPreview();
  };

  document.addEventListener('mousemove', handleMouseMove, { passive: true });
  document.addEventListener('keydown', handleKeyDown, true);
  document.addEventListener('keyup', handleKeyUp, true);
  window.addEventListener('blur', handleBlur);

  return {
    updateSettings(next: UserSettings) {
      enabled = next.enableHoverTranslate;
      triggerKey = next.hoverTriggerKey;
      targetLang = next.targetLang;
      if (!enabled || triggerKey === 'off') {
        handleBlur();
      }
    },
    destroy() {
      handleBlur();
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleBlur);
    },
  };
}
