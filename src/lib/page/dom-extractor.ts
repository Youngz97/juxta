import {
  isTriviallyIdenticalTranslation,
  looksLikeNonEnglishLatin,
  shouldTranslateText,
  stripInlinePlaceholders,
} from '@/lib/page/language';
import {
  buildTranslatedFragment,
  isProtectedInlineElement,
  isSafeLinkHref,
  safeCloneProtectedElement,
  type PreservedLinkMeta,
} from '@/lib/page/placeholders';
import { matchSiteRule, type SiteRule } from '@/lib/page/site-rules';
import type { TargetLanguage } from '@/types';

export {
  buildTranslatedFragment,
  isTriviallyIdenticalTranslation,
  looksLikeNonEnglishLatin,
  shouldTranslateText,
  stripInlinePlaceholders,
  type PreservedLinkMeta,
};

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'IFRAME',
  'SVG',
  'CANVAS',
  'MATH',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'VAR',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'BUTTON',
  'AUDIO',
  'VIDEO',
  'OBJECT',
  'EMBED',
  'HEAD',
  'META',
  'LINK',
  'TITLE',
  'TIME',
  'RELATIVE-TIME',
]);

const SKIP_ROLES = new Set([
  'menu',
  'menubar',
  'menuitem',
  'toolbar',
  'tablist',
  'tab',
  'combobox',
  'listbox',
  'slider',
  'progressbar',
]);

const PRIMARY_BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'DD',
  'DT',
  'TD',
  'TH',
  'SUMMARY',
  'CAPTION',
]);

const FALLBACK_CONTAINER_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN']);

const BLOCK_LEVEL_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'CENTER', 'DD', 'DETAILS', 'DIALOG', 'DIV',
  'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HGROUP', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE',
  'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

const SHELL_ALWAYS_SELECTOR =
  'nav, [role="navigation"], [role="menu"], [role="menubar"], [role="tablist"], [role="toolbar"], [role="search"]';
const SHELL_OUTSIDE_CONTENT_SELECTOR =
  'header, footer, aside, [role="banner"], [role="contentinfo"], [role="complementary"]';
const CONTENT_ROOT_SELECTOR = 'article, main, [role="main"], [role="article"]';

const INLINE_DISPLAY_VALUES = new Set([
  'inline',
  'inline-block',
  'inline-flex',
  'inline-grid',
  'contents',
]);

const SR_ONLY_CLASS_REGEX =
  /\b(sr-only|sr_only|visually-hidden|visuallyhidden|screen-reader-text|screen-reader-only|u-hiddenVisually|a11y-hidden|hidden-visually|assistive-text|offscreen)\b/i;

export interface ExtractedBlock {
  element: HTMLElement;
  text: string;
  placeholders: Map<string, HTMLElement>;
  links: Map<string, PreservedLinkMeta>;
}

function isEditableElement(el: Element): boolean {
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable ||
      (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false'))
  );
}

function hasHiddenOrControlSemantics(el: Element): boolean {
  if (isEditableElement(el)) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  const role = el.getAttribute('role')?.toLowerCase();
  if (role && SKIP_ROLES.has(role)) return true;
  if (el instanceof HTMLElement && el.hidden) return true;
  const cls = typeof el.className === 'string' ? el.className : '';
  return Boolean(cls && SR_ONLY_CLASS_REGEX.test(cls));
}

export function shouldSkipElement(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName.toUpperCase())) return true;
  if (
    el.hasAttribute('data-juxta-trans') ||
    el.hasAttribute('data-juxta-ui') ||
    el.hasAttribute('data-juxta-ignore')
  ) {
    return true;
  }
  if (el.getAttribute('translate') === 'no' || el.classList.contains('notranslate')) {
    return true;
  }
  return hasHiddenOrControlSemantics(el);
}

function isVisibleElement(el: HTMLElement): boolean {
  if (el.hidden) return false;
  if (el.style.display === 'none' || el.style.visibility === 'hidden') {
    return false;
  }
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return true;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false;
  }
  if (
    style.overflow === 'hidden' &&
    (style.width === '1px' || style.height === '1px')
  ) {
    return false;
  }
  if (
    style.clip === 'rect(0px, 0px, 0px, 0px)' ||
    style.clip === 'rect(1px, 1px, 1px, 1px)'
  ) {
    return false;
  }
  return true;
}

function isInlineDisplayElement(el: Element): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  return INLINE_DISPLAY_VALUES.has(window.getComputedStyle(el).display);
}

function isDisplayContentsElement(el: Element): boolean {
  if (el instanceof HTMLElement && el.style.display === 'contents') return true;
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  return window.getComputedStyle(el).display === 'contents';
}

export function extractTextWithPlaceholders(root: HTMLElement): {
  text: string;
  placeholders: Map<string, HTMLElement>;
  links: Map<string, PreservedLinkMeta>;
} {
  const placeholders = new Map<string, HTMLElement>();
  const links = new Map<string, PreservedLinkMeta>();
  const parts: string[] = [];
  let codeCounter = 0;
  let linkCounter = 0;

  const walk = (node: Node, insideLink: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;

    if (
      el.hasAttribute('data-juxta-trans') ||
      el.hasAttribute('data-juxta-ui') ||
      el.hasAttribute('data-juxta-ignore')
    ) {
      return;
    }

    const upperTag = el.tagName.toUpperCase();
    if (upperTag === 'BR') {
      parts.push(' ');
      return;
    }

    if (isProtectedInlineElement(el) && el instanceof HTMLElement) {
      if (hasHiddenOrControlSemantics(el) || !isVisibleElement(el)) return;
      const token = `{{C${codeCounter++}}}`;
      placeholders.set(token, safeCloneProtectedElement(el));
      parts.push(token);
      return;
    }

    if (shouldSkipElement(el)) return;

    if (upperTag === 'A' && /^[\s¶#§🔗]*$/u.test(el.textContent ?? '') && !el.querySelector('img, svg')) {
      return;
    }

    if (upperTag === 'A' && !insideLink) {
      const safeHref = isSafeLinkHref(el.getAttribute('href'));
      const linkText = (el.textContent ?? '').trim();
      if (safeHref && linkText.length > 0) {
        if (
          (/^[@#][\w.-]{1,50}$/.test(linkText) ||
            /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(linkText)) &&
          el instanceof HTMLElement
        ) {
          const token = `{{C${codeCounter++}}}`;
          placeholders.set(token, safeCloneProtectedElement(el));
          parts.push(token);
          return;
        }

        const linkId = String(linkCounter++);
        const isPlainLink =
          typeof window !== 'undefined' &&
          typeof window.getComputedStyle === 'function' &&
          window.getComputedStyle(el).textDecorationLine === 'none';
        links.set(linkId, {
          href: safeHref,
          target: el.getAttribute('target') ?? undefined,
          rel: el.getAttribute('rel') ?? undefined,
          title: el.getAttribute('title') ?? undefined,
          plain: isPlainLink || undefined,
        });
        parts.push(`{{L${linkId}}}`);
        for (const child of Array.from(el.childNodes)) {
          walk(child, true);
        }
        parts.push(`{{/L${linkId}}}`);
        return;
      }
    }

    const isBlock = BLOCK_LEVEL_TAGS.has(upperTag);
    if (isBlock) parts.push(' ');
    for (const child of Array.from(el.childNodes)) {
      walk(child, insideLink);
    }
    if (isBlock) parts.push(' ');
  };

  for (const child of Array.from(root.childNodes)) {
    walk(child, false);
  }

  return { text: parts.join('').replace(/\s+/g, ' ').trim(), placeholders, links };
}

function hasTranslatableBlockDescendant(el: HTMLElement): boolean {
  const children = el.querySelectorAll(
    'p, h1, h2, h3, h4, h5, h6, li, blockquote, figcaption, dd, dt, td, th, summary',
  );
  for (const child of Array.from(children)) {
    if (shouldSkipElement(child)) continue;
    if ((child.textContent ?? '').trim().length >= 2) return true;
  }
  return false;
}

function hasBlockLevelFallbackDescendant(el: HTMLElement): boolean {
  const descendants = el.querySelectorAll('div, section, article, main');
  for (const child of Array.from(descendants)) {
    if (shouldSkipElement(child) || isInlineDisplayElement(child)) continue;
    if ((child.textContent ?? '').trim().length >= 2) return true;
  }
  return false;
}

function isInIgnoredLandmark(el: HTMLElement): boolean {
  if (el.closest(SHELL_ALWAYS_SELECTOR)) return true;
  const shell = el.closest(SHELL_OUTSIDE_CONTENT_SELECTOR);
  if (!shell) return false;
  const contentRoot = shell.closest(CONTENT_ROOT_SELECTOR);
  if (!contentRoot) return true;
  if (shell.matches('footer, [role="contentinfo"]')) {
    return (el.textContent ?? '').trim().length < 45;
  }
  return false;
}

const BLOCK_DESCENDANT_SELECTOR = Array.from(BLOCK_LEVEL_TAGS)
  .map((tag) => tag.toLowerCase())
  .join(', ');

function isInlineRunBreaker(el: Element): boolean {
  const upper = el.tagName.toUpperCase();
  if (BLOCK_LEVEL_TAGS.has(upper) || SKIP_TAGS.has(upper)) return true;
  if (
    el.hasAttribute('data-juxta-para') ||
    el.hasAttribute('data-juxta-trans') ||
    el.hasAttribute('data-juxta-ui')
  ) {
    return true;
  }
  return Boolean(el.firstElementChild && el.querySelector(BLOCK_DESCENDANT_SELECTOR));
}

function isIgnorableRunEdge(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return !(node.textContent ?? '').trim();
  return (node as Element).tagName.toUpperCase() === 'BR';
}

function collectInlineRuns(container: Element): Node[][] {
  const runs: Node[][] = [];
  let current: Node[] = [];
  let brCount = 0;
  const flush = () => {
    while (current.length && isIgnorableRunEdge(current[0])) current.shift();
    while (current.length && isIgnorableRunEdge(current[current.length - 1])) current.pop();
    if (current.length) runs.push(current);
    current = [];
  };

  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node.textContent ?? '').trim()) brCount = 0;
      current.push(node);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const child = node as Element;
    if (child.tagName.toUpperCase() === 'BR') {
      brCount++;
      if (brCount >= 2) {
        flush();
        brCount = 0;
      } else {
        current.push(child);
      }
      continue;
    }
    if (isInlineRunBreaker(child)) {
      flush();
      brCount = 0;
      continue;
    }
    brCount = 0;
    current.push(child);
  }
  flush();
  return runs;
}

function runLinkDensity(run: Node[]): number {
  let total = 0;
  let linked = 0;
  for (const node of run) {
    const len = (node.textContent ?? '').trim().length;
    total += len;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.tagName.toUpperCase() === 'A') linked += len;
      else el.querySelectorAll('a').forEach((a) => (linked += (a.textContent ?? '').trim().length));
    }
  }
  return total ? linked / total : 0;
}

function isFrameworkManagedContainer(el: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  let depth = 0;
  while (cur && depth < 4) {
    for (const key of Object.keys(cur)) {
      if (
        key.startsWith('__reactFiber$') ||
        key.startsWith('__reactProps$') ||
        key.startsWith('__reactContainer$') ||
        key === '__vueParentComponent' ||
        key === '__vnode' ||
        key === '__vue__'
      ) {
        return true;
      }
    }
    cur = cur.parentElement;
    depth++;
  }
  return false;
}

function extractInlineRunBlocks(
  container: HTMLElement,
  targetLang: TargetLanguage,
): ExtractedBlock[] {
  if (isFrameworkManagedContainer(container)) return [];
  const blocks: ExtractedBlock[] = [];
  const doc = container.ownerDocument;
  for (const run of collectInlineRuns(container)) {
    const hasDirectText = run.some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length >= 2,
    );
    if (!hasDirectText || runLinkDensity(run) > 0.7) continue;

    const probe = doc.createElement('span');
    for (const node of run) probe.appendChild(node.cloneNode(true));
    const { text, placeholders, links } = extractTextWithPlaceholders(probe);
    if (stripInlinePlaceholders(text).trim().length < 15 || !shouldTranslateText(text, targetLang)) {
      continue;
    }

    const wrapper = doc.createElement('span');
    wrapper.setAttribute('data-juxta-para', '1');
    wrapper.className = 'jx-para';
    container.insertBefore(wrapper, run[0]);
    for (const node of run) wrapper.appendChild(node);
    blocks.push({ element: wrapper, text, placeholders, links });
  }
  return blocks;
}

export function unwrapInlineRun(wrapper: HTMLElement): void {
  if (!wrapper.hasAttribute('data-juxta-para')) return;
  const parent = wrapper.parentNode;
  if (!parent) return;
  while (wrapper.firstChild) parent.insertBefore(wrapper.firstChild, wrapper);
  parent.removeChild(wrapper);
}

function matchesAnySelector(el: Element, selectors: string[] | undefined): boolean {
  if (!selectors || selectors.length === 0) return false;
  for (const sel of selectors) {
    try {
      if (el.matches(sel) || el.closest(sel)) return true;
    } catch {
      // ignore invalid selector
    }
  }
  return false;
}

const INLINE_LEAF_FORBIDDEN_CHILD_SELECTOR =
  'a, button, [role="button"], div, section, article, main, p, h1, h2, h3, h4, h5, h6, ul, ol, li, table, nav, header, footer, aside, form, input, select, textarea';

function isMeaningfulStandaloneInlineText(
  text: string,
  targetLang: TargetLanguage,
  minLength: number,
): boolean {
  const stripped = stripInlinePlaceholders(text).trim();
  if (stripped.length < minLength || !shouldTranslateText(text, targetLang)) return false;

  const hasNonLatinLetters = /[^\u0000-\u024F\s\p{P}\p{S}\d]/u.test(stripped);
  if (hasNonLatinLetters) {
    return (stripped.match(/[\p{L}]/gu)?.length ?? 0) >= 4;
  }
  // For Latin standalone links/spans, require either a multi-word phrase or a longer single word
  // so 1-word UI chrome ("Login", "Prev", "Next", "Edit", "Share") is not noisily translated.
  const hasMultipleWords = /[A-Za-z]{2,}\s+[A-Za-z0-9]{2,}/.test(stripped);
  return hasMultipleWords || stripped.length >= 14;
}

function isInShortLinkCluster(anchor: HTMLElement): boolean {
  const selfLen = (anchor.textContent ?? '').trim().length;
  if (selfLen >= 25) return false;
  const parent = anchor.parentElement;
  if (!parent) return false;
  let shortLinks = 0;
  for (const child of Array.from(parent.children)) {
    if (child.tagName.toUpperCase() === 'A' && (child.textContent ?? '').trim().length < 25) {
      shortLinks++;
      if (shortLinks >= 3) return true;
    }
  }
  return false;
}

function tryExtractStandaloneInlineLeaf(
  el: HTMLElement,
  targetLang: TargetLanguage,
): ExtractedBlock | null {
  const tag = el.tagName.toUpperCase();
  if (tag !== 'A' && tag !== 'SPAN') return null;
  if (el.closest('button, [role="button"]')) return null;
  if (hasTranslatableBlockDescendant(el) || hasBlockLevelFallbackDescendant(el)) return null;

  if (tag === 'A') {
    if (el.closest('a') !== el) return null;
    if (isInShortLinkCluster(el)) return null;
    const { text, placeholders, links } = extractTextWithPlaceholders(el);
    if (isMeaningfulStandaloneInlineText(text, targetLang, 8)) {
      return { element: el, text, placeholders, links };
    }
    return null;
  }

  // Standalone <span>: only pure inline text leaves (not wrapping links, buttons, or block containers)
  if (el.closest('a')) return null;
  if (isDisplayContentsElement(el)) return null;
  if (el.querySelector(INLINE_LEAF_FORBIDDEN_CHILD_SELECTOR)) return null;
  const { text, placeholders, links } = extractTextWithPlaceholders(el);
  // Block/flex-styled <span> (common in modern Tailwind/Astro/React cards) acts as a heading/label box.
  const minLen = !isInlineDisplayElement(el) ? 6 : 10;
  if (isMeaningfulStandaloneInlineText(text, targetLang, minLen)) {
    return { element: el, text, placeholders, links };
  }
  return null;
}

function tryExtractLeafBlock(
  el: HTMLElement,
  targetLang: TargetLanguage,
  allowInlineFallback: boolean,
): ExtractedBlock | null {
  const tag = el.tagName.toUpperCase();
  if (PRIMARY_BLOCK_TAGS.has(tag) && !hasTranslatableBlockDescendant(el)) {
    const { text, placeholders, links } = extractTextWithPlaceholders(el);
    return shouldTranslateText(text, targetLang) ? { element: el, text, placeholders, links } : null;
  }
  if (
    FALLBACK_CONTAINER_TAGS.has(tag) &&
    !isDisplayContentsElement(el) &&
    (allowInlineFallback || !isInlineDisplayElement(el)) &&
    !hasTranslatableBlockDescendant(el) &&
    !hasBlockLevelFallbackDescendant(el)
  ) {
    const { text, placeholders, links } = extractTextWithPlaceholders(el);
    if (stripInlinePlaceholders(text).trim().length >= 6 && shouldTranslateText(text, targetLang)) {
      return { element: el, text, placeholders, links };
    }
  }
  return null;
}

export function extractTranslatableBlocks(
  root: HTMLElement,
  targetLang: TargetLanguage,
  alreadyTracked: WeakSet<HTMLElement> = new WeakSet(),
  overrideRule?: SiteRule | null,
): ExtractedBlock[] {
  const siteRule = overrideRule !== undefined ? overrideRule : matchSiteRule();
  const results: ExtractedBlock[] = [];
  const selected = new WeakSet<HTMLElement>();

  if (siteRule?.includeSelectors && siteRule.includeSelectors.length > 0) {
    const combined = siteRule.includeSelectors.join(', ');
    const candidates: Element[] = [];
    const enclosingMatch = root.closest(combined);
    if (enclosingMatch) candidates.push(enclosingMatch);
    candidates.push(...Array.from(root.querySelectorAll(combined)));

    const pageUsesIncludes =
      candidates.length > 0 || Boolean(root.ownerDocument.querySelector(combined));
    if (pageUsesIncludes) {
      for (const node of candidates) {
        if (!(node instanceof HTMLElement)) continue;
        if (alreadyTracked.has(node) || selected.has(node)) continue;
        if (shouldSkipElement(node) || !isVisibleElement(node)) continue;
        if (
          typeof node.getClientRects === 'function' &&
          node.getClientRects().length === 0 &&
          node.offsetParent === null &&
          typeof window !== 'undefined' &&
          window.innerWidth > 0 &&
          document.body?.getBoundingClientRect().height > 0
        ) {
          continue;
        }
        if (matchesAnySelector(node, siteRule.excludeSelectors)) continue;
        const upper = node.tagName.toUpperCase();
        if ((upper === 'TD' || upper === 'DIV' || upper === 'LI') && node.querySelector(combined)) {
          continue;
        }

        let parent = node.parentElement;
        let insideSelected = false;
        while (parent) {
          if (selected.has(parent) || alreadyTracked.has(parent)) {
            insideSelected = true;
            break;
          }
          parent = parent.parentElement;
        }
        if (insideSelected) continue;

        const { text, placeholders, links } = extractTextWithPlaceholders(node);
        if (shouldTranslateText(text, targetLang)) {
          selected.add(node);
          results.push({ element: node, text, placeholders, links });
        }
      }
      return results;
    }
  }

  const visit = (el: HTMLElement) => {
    if (shouldSkipElement(el) || !isVisibleElement(el)) return;
    if (matchesAnySelector(el, siteRule?.excludeSelectors)) return;
    if (alreadyTracked.has(el) || selected.has(el)) return;

    const tag = el.tagName.toUpperCase();
    if (PRIMARY_BLOCK_TAGS.has(tag) && !hasTranslatableBlockDescendant(el)) {
      if (!isInIgnoredLandmark(el)) {
        const leaf = tryExtractLeafBlock(el, targetLang, true);
        if (leaf) {
          selected.add(el);
          results.push(leaf);
        }
      }
      return;
    }

    if (FALLBACK_CONTAINER_TAGS.has(tag) && !isInIgnoredLandmark(el)) {
      const leaf = tryExtractLeafBlock(el, targetLang, true);
      if (leaf) {
        selected.add(el);
        results.push(leaf);
        return;
      }
    }

    if ((tag === 'A' || tag === 'SPAN') && !isInIgnoredLandmark(el)) {
      const inlineLeaf = tryExtractStandaloneInlineLeaf(el, targetLang);
      if (inlineLeaf) {
        selected.add(el);
        results.push(inlineLeaf);
        return;
      }
    }

    if (!isInIgnoredLandmark(el)) {
      for (const block of extractInlineRunBlocks(el, targetLang)) {
        selected.add(block.element);
        results.push(block);
      }
    }

    for (const child of Array.from(el.children)) {
      if (child instanceof HTMLElement) visit(child);
    }
  };

  if (siteRule?.rootSelectors && siteRule.rootSelectors.length > 0) {
    const combined = siteRule.rootSelectors.join(', ');
    const roots: HTMLElement[] = [];
    const enclosing = root.closest(combined);
    if (enclosing instanceof HTMLElement) roots.push(enclosing);
    else {
      for (const node of Array.from(root.querySelectorAll(combined))) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.parentElement?.closest(combined)) continue;
        roots.push(node);
      }
    }
    if (roots.length > 0) {
      for (const contentRoot of roots) visit(enclosing ? root : contentRoot);
      return results;
    }
    if (root.ownerDocument.querySelector(combined)) return results;
  }

  visit(root);
  return results;
}

export function findTranslatableBlockAtPoint(
  target: EventTarget | null,
  targetLang: TargetLanguage,
  overrideRule?: SiteRule | null,
): ExtractedBlock | null {
  if (!target || !(target instanceof Node)) return null;

  let cur: HTMLElement | null =
    target instanceof HTMLElement ? target : target.parentElement;
  if (!cur) return null;

  if (cur.closest('[data-juxta-ui]')) return null;

  const transNode = cur.closest('[data-juxta-trans]');
  if (transNode) {
    const host = transNode.closest('[data-jx-host="1"]');
    if (host instanceof HTMLElement) {
      const { text, placeholders, links } = extractTextWithPlaceholders(host);
      if (text) return { element: host, text, placeholders, links };
    }
    return null;
  }

  if (cur.closest('pre, input, textarea, select, button, svg, canvas, [contenteditable="true"]')) {
    return null;
  }

  const siteRule = overrideRule !== undefined ? overrideRule : matchSiteRule();

  if (siteRule?.includeSelectors && siteRule.includeSelectors.length > 0) {
    const matched = cur.closest(siteRule.includeSelectors.join(', '));
    if (
      matched instanceof HTMLElement &&
      !shouldSkipElement(matched) &&
      isVisibleElement(matched) &&
      !matchesAnySelector(matched, siteRule.excludeSelectors)
    ) {
      const { text, placeholders, links } = extractTextWithPlaceholders(matched);
      if (shouldTranslateText(text, targetLang)) {
        return { element: matched, text, placeholders, links };
      }
    }
    return null;
  }

  let inlineFallback: ExtractedBlock | null = null;

  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (matchesAnySelector(cur, siteRule?.excludeSelectors)) return null;

    if (cur.getAttribute('data-jx-host') === '1') {
      const { text, placeholders, links } = extractTextWithPlaceholders(cur);
      if (text) return { element: cur, text, placeholders, links };
    }

    if (!shouldSkipElement(cur) && isVisibleElement(cur)) {
      const leaf = tryExtractLeafBlock(cur, targetLang, false);
      if (leaf) return leaf;
      if (!inlineFallback && !isInIgnoredLandmark(cur)) {
        inlineFallback = tryExtractStandaloneInlineLeaf(cur, targetLang);
      }
    }

    cur = cur.parentElement;
  }

  return inlineFallback;
}
