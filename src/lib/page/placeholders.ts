/**
 * Safe inline element placeholder serialization (`{{C0}}`, `{{L0}}...{{/L0}}`) and
 * zero-`innerHTML` DOM reconstruction.
 */

export interface PreservedLinkMeta {
  href: string;
  target?: string;
  rel?: string;
  title?: string;
  /** Original `<a>` had `text-decoration: none` (e.g. card headline/excerpt link). */
  plain?: boolean;
}

const INLINE_PROTECT_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR']);

/** Tags that must NEVER be cloned into active DOM (case-normalized to catch SVG/MathML elements). */
export const UNSAFE_PROTECTED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'APPLET',
  'BASE',
  'LINK',
  'META',
  'FORM',
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'FOREIGNOBJECT',
  'ANIMATE',
  'ANIMATECOLOR',
  'ANIMATEMOTION',
  'ANIMATETRANSFORM',
  'SET',
  'USE',
]);

const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'action', 'formaction']);
const STRIPPED_ATTRIBUTES = new Set(['id', 'name', 'srcdoc', 'ping', 'autofocus']);

/**
 * Validate a link/resource URL after stripping ASCII control characters and embedded whitespace
 * (defeating `java&#x09;script:` / `\x01javascript:` URL parser normalization bypasses).
 */
export function isSafeLinkHref(rawHref: string | null): string | null {
  if (!rawHref) return null;
  const cleaned = rawHref.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('#')) return cleaned;
  // Relative path without scheme colon in the first path segment
  if (/^(\/(?!\/)|\.\.?\/)/.test(cleaned)) return cleaned;
  // Collapse whitespace before colon check to catch `java script:` variants
  const compact = cleaned.replace(/\s+/g, '');
  if (/^(https?:|mailto:)/i.test(compact)) return cleaned;
  return null;
}

export function isProtectedInlineElement(el: Element): boolean {
  const upperTag = el.tagName.toUpperCase();
  if (UNSAFE_PROTECTED_TAGS.has(upperTag)) return false;
  if (INLINE_PROTECT_TAGS.has(upperTag)) return true;
  const cls = typeof el.className === 'string' ? el.className : '';
  if (/\b(katex|MathJax|mjx-container|math-inline|ltx_Math)\b/i.test(cls)) return true;
  if (el.getAttribute('translate') === 'no' || el.classList.contains('notranslate')) {
    if (upperTag === 'A' && !isSafeLinkHref(el.getAttribute('href'))) return false;
    return true;
  }
  return false;
}

/**
 * Sanitize a cloned inline element (`<code>`, `<kbd>`, KaTeX/MathJax, `.notranslate`):
 * - Strips `id`/`name` (prevents duplicate IDs and DOM clobbering), `on*` handlers, `srcdoc`/`ping`;
 * - Enforces strict URL allowlist on `href`/`xlink:href`/`src`/`action`/`formaction`;
 * - Strips unsafe child elements using uppercase tag comparison (covers SVG/MathML lowercase `<script>`).
 */
export function safeCloneProtectedElement(el: HTMLElement): HTMLElement {
  const clone = el.cloneNode(true) as HTMLElement;
  const sanitize = (node: Element) => {
    for (const attr of Array.from(node.attributes)) {
      const lower = attr.name.toLowerCase();
      if (STRIPPED_ATTRIBUTES.has(lower) || lower.startsWith('on')) {
        node.removeAttribute(attr.name);
      } else if (URL_ATTRIBUTES.has(lower)) {
        const safe = isSafeLinkHref(attr.value);
        if (!safe) node.removeAttribute(attr.name);
        else node.setAttribute(attr.name, safe);
      }
    }
    if (node.tagName.toUpperCase() === 'A' && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }
    for (const child of Array.from(node.children)) {
      if (UNSAFE_PROTECTED_TAGS.has(child.tagName.toUpperCase())) {
        child.remove();
      } else {
        sanitize(child);
      }
    }
  };
  sanitize(clone);
  clone.setAttribute('data-juxta-preserved', '1');
  return clone;
}

function appendTextWithCodePlaceholders(
  target: Node,
  text: string,
  placeholders: Map<string, HTMLElement>,
  doc: Document,
  usedCounts: Map<string, number>,
): void {
  const cleaned = text.replace(/\{\{\/?L\d+\}\}/g, '');
  if (placeholders.size === 0) {
    if (cleaned) target.appendChild(doc.createTextNode(cleaned));
    return;
  }

  const tokens = cleaned.split(/(\{\{C\d+\}\})/g);
  for (const token of tokens) {
    if (!token) continue;
    const preserved = placeholders.get(token);
    const seen = usedCounts.get(token) ?? 0;
    if (preserved && seen < 2) {
      usedCounts.set(token, seen + 1);
      target.appendChild(preserved.cloneNode(true));
    } else if (!preserved) {
      target.appendChild(doc.createTextNode(token));
    }
  }
}

/**
 * Reconstruct a `DocumentFragment` from translated text, inline code/math clones, and link wrappers.
 * Uses a strictly O(N) linear scan (no backreferencing regex) and caps per-placeholder/per-link clones.
 */
export function buildTranslatedFragment(
  translatedText: string,
  placeholders: Map<string, HTMLElement>,
  links: Map<string, PreservedLinkMeta> = new Map(),
  doc: Document = document,
): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  const usedCodeCounts = new Map<string, number>();

  if (links.size === 0) {
    appendTextWithCodePlaceholders(fragment, translatedText, placeholders, doc, usedCodeCounts);
    return fragment;
  }

  const plainTextLen = translatedText.replace(/\{\{\/?[LC]\d+\}\}/g, '').trim().length;
  const usedLinkCounts = new Map<string, number>();
  let cursor = 0;

  while (cursor < translatedText.length) {
    const openStart = translatedText.indexOf('{{L', cursor);
    if (openStart === -1) {
      appendTextWithCodePlaceholders(
        fragment,
        translatedText.slice(cursor),
        placeholders,
        doc,
        usedCodeCounts,
      );
      break;
    }

    let idEnd = openStart + 3;
    while (
      idEnd < translatedText.length &&
      translatedText.charCodeAt(idEnd) >= 48 &&
      translatedText.charCodeAt(idEnd) <= 57
    ) {
      idEnd++;
    }

    if (idEnd === openStart + 3 || translatedText.slice(idEnd, idEnd + 2) !== '}}') {
      appendTextWithCodePlaceholders(
        fragment,
        translatedText.slice(cursor, openStart + 3),
        placeholders,
        doc,
        usedCodeCounts,
      );
      cursor = openStart + 3;
      continue;
    }

    const linkId = translatedText.slice(openStart + 3, idEnd);
    const innerStart = idEnd + 2;
    const closeToken = `{{/L${linkId}}}`;
    const closeStart = translatedText.indexOf(closeToken, innerStart);

    if (closeStart === -1) {
      appendTextWithCodePlaceholders(
        fragment,
        translatedText.slice(cursor, innerStart),
        placeholders,
        doc,
        usedCodeCounts,
      );
      cursor = innerStart;
      continue;
    }

    if (openStart > cursor) {
      appendTextWithCodePlaceholders(
        fragment,
        translatedText.slice(cursor, openStart),
        placeholders,
        doc,
        usedCodeCounts,
      );
    }

    const innerText = translatedText.slice(innerStart, closeStart);
    const meta = links.get(linkId);
    const linkSeen = usedLinkCounts.get(linkId) ?? 0;

    if (meta && linkSeen < 2) {
      usedLinkCounts.set(linkId, linkSeen + 1);
      const safeHref = isSafeLinkHref(meta.href);
      if (safeHref) {
        const a = doc.createElement('a');
        const innerPlainLen = innerText.replace(/\{\{\/?[LC]\d+\}\}/g, '').trim().length;
        const isWholeBlockPlainLink =
          Boolean(meta.plain) &&
          links.size === 1 &&
          plainTextLen > 0 &&
          innerPlainLen / plainTextLen >= 0.85;
        a.className = isWholeBlockPlainLink ? 'jx-trans-link jx-trans-link-plain' : 'jx-trans-link';
        a.setAttribute('href', safeHref);
        if (meta.target) a.setAttribute('target', meta.target);
        if (meta.target === '_blank') {
          a.setAttribute('rel', 'noopener noreferrer');
        } else if (meta.rel) {
          a.setAttribute('rel', meta.rel);
        }
        if (meta.title) a.setAttribute('title', meta.title);
        appendTextWithCodePlaceholders(a, innerText, placeholders, doc, usedCodeCounts);
        fragment.appendChild(a);
      } else {
        appendTextWithCodePlaceholders(fragment, innerText, placeholders, doc, usedCodeCounts);
      }
    } else {
      appendTextWithCodePlaceholders(fragment, innerText, placeholders, doc, usedCodeCounts);
    }

    cursor = closeStart + closeToken.length;
  }

  return fragment;
}
