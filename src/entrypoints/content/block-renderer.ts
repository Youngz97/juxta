import { t } from '@/lib/i18n';
import {
  buildTranslatedFragment,
  isTriviallyIdenticalTranslation,
  stripInlinePlaceholders,
  unwrapInlineRun,
  type PreservedLinkMeta,
} from '@/lib/page/dom-extractor';
import type { DisplayMode, TargetLanguage, TranslationTheme } from '@/types';

const INLINE_MAX_CHARS = 28;

export type BlockStatus = 'idle' | 'queued' | 'translating' | 'done' | 'error';

export interface RenderableBlock {
  id: number;
  element: HTMLElement;
  sourceText: string;
  placeholders: Map<string, HTMLElement>;
  links: Map<string, PreservedLinkMeta>;
  transEl: HTMLSpanElement | null;
  translatedText: string | null;
  status: BlockStatus;
  errorMessage?: string;
}

function isShortInlineText(sourceText: string): boolean {
  const plain = stripInlinePlaceholders(sourceText).trim();
  return plain.length > 0 && plain.length <= INLINE_MAX_CHARS && !plain.includes('\n');
}

export function applyBlockAppearance(
  block: RenderableBlock,
  displayMode: DisplayMode,
  theme: TranslationTheme,
): void {
  if (!block.transEl) return;
  if (block.transEl.getAttribute('data-jx-single-hidden') === '1') {
    block.element.setAttribute('data-jx-mode', 'bilingual');
    return;
  }
  const isReplaceReady =
    displayMode === 'replace' && (block.status === 'done' || Boolean(block.translatedText));

  block.element.setAttribute('data-jx-mode', isReplaceReady ? 'replace' : 'bilingual');
  block.element.setAttribute('data-jx-theme', theme);
  block.transEl.setAttribute('data-jx-theme', theme);
  block.transEl.setAttribute('data-jx-mode', isReplaceReady ? 'replace' : 'bilingual');
}

function ensureTransElement(
  block: RenderableBlock,
  targetLang: TargetLanguage,
  displayMode: DisplayMode,
  theme: TranslationTheme,
): HTMLSpanElement {
  if (block.transEl && block.transEl.isConnected) return block.transEl;

  const computed = window.getComputedStyle(block.element);
  block.element.style.setProperty('--jx-orig-font-size', computed.fontSize || '16px');
  block.element.style.setProperty('--jx-orig-font-weight', computed.fontWeight || 'inherit');
  block.element.style.setProperty(
    '--jx-orig-line-height',
    computed.lineHeight && computed.lineHeight !== 'normal' ? computed.lineHeight : '1.6',
  );
  block.element.style.setProperty('--jx-orig-color', computed.color || 'inherit');
  block.element.setAttribute('data-jx-host', '1');
  if (computed.display === 'flex' || computed.display === 'inline-flex') {
    block.element.setAttribute('data-jx-flex', '1');
  }

  const span = document.createElement('span');
  span.className = 'jx-trans';
  span.setAttribute('data-juxta-trans', '1');
  span.setAttribute('translate', 'no');
  span.setAttribute('lang', targetLang);
  if (isShortInlineText(block.sourceText)) {
    span.setAttribute('data-jx-inline', '1');
  }

  block.element.appendChild(span);
  block.transEl = span;
  applyBlockAppearance(block, displayMode, theme);
  return span;
}

export function mountBlockLoading(
  block: RenderableBlock,
  targetLang: TargetLanguage,
  displayMode: DisplayMode,
  theme: TranslationTheme,
): void {
  const transEl = ensureTransElement(block, targetLang, displayMode, theme);
  transEl.classList.remove('jx-trans-error', 'jx-trans-done');
  transEl.classList.add('jx-trans-loading');
  transEl.onclick = null;
  transEl.title = '';
  transEl.textContent = t('block.translating');
}

export function renderBlockText(
  block: RenderableBlock,
  text: string,
  done: boolean,
  targetLang: TargetLanguage,
  displayMode: DisplayMode,
  theme: TranslationTheme,
): void {
  // Never call unwrapInlineRun here: unwrapping while MutationObserver is active causes a 300ms loop.
  if (done && isTriviallyIdenticalTranslation(block.sourceText, text)) {
    block.translatedText = text;
    block.status = 'done';
    block.errorMessage = undefined;
    cleanupBlockDom(block, false);
    return;
  }

  const transEl = ensureTransElement(block, targetLang, displayMode, theme);
  block.translatedText = text;
  block.status = done ? 'done' : 'translating';
  block.errorMessage = undefined;

  transEl.classList.remove('jx-trans-loading', 'jx-trans-error');
  transEl.classList.toggle('jx-trans-done', done);
  transEl.classList.toggle('jx-trans-streaming', !done);
  transEl.onclick = null;
  transEl.title = '';

  transEl.replaceChildren(buildTranslatedFragment(text, block.placeholders, block.links));
  applyBlockAppearance(block, displayMode, theme);
}

export function markBlockFailed(
  block: RenderableBlock,
  errorMessage: string,
  targetLang: TargetLanguage,
  displayMode: DisplayMode,
  theme: TranslationTheme,
  onRetry: () => void,
): void {
  const transEl = ensureTransElement(block, targetLang, displayMode, theme);
  block.status = 'error';
  block.errorMessage = errorMessage;

  transEl.classList.remove('jx-trans-loading', 'jx-trans-streaming', 'jx-trans-done');
  transEl.classList.add('jx-trans-error');
  transEl.textContent = t('block.errorPrefix', { error: errorMessage });
  transEl.title = t('block.retryTitle');
  transEl.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    onRetry();
  };
}

export function cleanupBlockDom(block: RenderableBlock, unwrap = true): void {
  if (block.transEl) {
    block.transEl.remove();
    block.transEl = null;
  }
  block.element.removeAttribute('data-jx-host');
  block.element.removeAttribute('data-jx-mode');
  block.element.removeAttribute('data-jx-theme');
  block.element.removeAttribute('data-jx-flex');
  block.element.style.removeProperty('--jx-orig-font-size');
  block.element.style.removeProperty('--jx-orig-font-weight');
  block.element.style.removeProperty('--jx-orig-line-height');
  block.element.style.removeProperty('--jx-orig-color');
  if (unwrap) unwrapInlineRun(block.element);
}
