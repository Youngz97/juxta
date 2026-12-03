import { t } from '@/lib/i18n';
import { joinSegmentTranslations } from '@/lib/page/paragraph-splitter';

export type PdfExportMode = 'bilingual' | 'translated';

export interface PdfExportItem {
  block: { text: string; isHeading: boolean };
  sourceText: string;
  translated: string;
  status: string;
  carriedIn?: string;
  carriedOut?: string;
}

export interface PdfExportPage {
  pageNumber: number;
  items: PdfExportItem[];
}

export interface PdfExportParagraph {
  pageNumber: number;
  original: string;
  translated: string;
  isHeading: boolean;
}

export interface PdfMarkdownOptions {
  title: string;
  mode: PdfExportMode;
  targetLang: string;
  sourceUrl?: string;
  engineLabel?: string;
}

const MAX_HEADING_CHARS = 120;
/** Escape all HTML tag starts, closing tags, comments, and `<scheme:...>` autolinks while keeping math like `x < 5`. */
const HTML_TAG_OR_AUTOLINK_RE = /<(?=[/!?a-z])/gi;
const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|data|file):/i;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n');
}

function hasDangerousScheme(rawTarget: string): boolean {
  const unwrapped = rawTarget
    .trim()
    .replace(/^<|>$/g, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1');
  const decoded = decodeHtmlEntities(unwrapped).replace(/[\x00-\x20\x7f]+/g, '');
  return DANGEROUS_SCHEME_RE.test(decoded);
}

/**
 * Neutralize Markdown inline links `[text](dest ...)` whose destination decodes to a
 * dangerous URL scheme (`javascript:`, `vbscript:`, `data:`, `file:`), including
 * angle-bracket destinations with titles, HTML entities, whitespace/tab obfuscation,
 * and nested parentheses.
 */
function sanitizeMarkdownLinks(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === ']' && text[i + 1] === '(') {
      let pos = i + 2;
      while (pos < text.length && /\s/.test(text[pos])) pos++;
      let dest = '';
      if (text[pos] === '<') {
        const endAngle = text.indexOf('>', pos + 1);
        if (endAngle !== -1) {
          dest = text.slice(pos + 1, endAngle);
          pos = endAngle + 1;
        }
      } else {
        const start = pos;
        let depth = 0;
        while (pos < text.length) {
          const ch = text[pos];
          if (ch === '\\' && pos + 1 < text.length) {
            pos += 2;
            continue;
          }
          if (ch === '(') depth++;
          else if (ch === ')') {
            if (depth === 0) break;
            depth--;
          } else if (ch === ' ' && depth === 0) {
            break;
          }
          pos++;
        }
        dest = text.slice(start, pos);
      }

      // Advance to the closing `)` of the link (skipping optional title `"..."`, `'...'`, `(...)`).
      let closePos = pos;
      let depth = 0;
      let quote: string | null = null;
      while (closePos < text.length) {
        const ch = text[closePos];
        if (ch === '\\' && closePos + 1 < text.length) {
          closePos += 2;
          continue;
        }
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '(') {
          depth++;
        } else if (ch === ')') {
          if (depth === 0) break;
          depth--;
        }
        closePos++;
      }

      if (closePos < text.length && text[closePos] === ')' && hasDangerousScheme(dest)) {
        out += '](#)';
        i = closePos + 1;
        continue;
      }
    }
    out += text[i++];
  }
  return out;
}

function sanitizeReferenceLinkDef(line: string): string {
  const match = /^(\s*(?:>\s*)*\[[^\]]+\]:\s*)(<[^>]*>|\S+)(.*)$/.exec(line);
  if (match && hasDangerousScheme(match[2])) {
    return `${match[1]}#`;
  }
  return line;
}

function sanitizeMarkdownInline(text: string): string {
  const singleLine = text.replace(/[\r\n]+/g, ' ');
  const neutralizedLinks = sanitizeReferenceLinkDef(sanitizeMarkdownLinks(singleLine));
  return neutralizedLinks
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(HTML_TAG_OR_AUTOLINK_RE, '&lt;');
}

function normalizeSafeHttpUrl(raw: string | undefined): string | null {
  if (!raw || /[\x00-\x1f\x7f]/.test(raw)) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function usableTranslation(item: PdfExportItem): string {
  if (item.status !== 'done' && item.status !== 'streaming') return '';
  return item.translated.trim();
}

function joinOriginal(a: string, b: string): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

export function collectPdfParagraphs(
  pages: PdfExportPage[],
  targetLang: string,
): PdfExportParagraph[] {
  const sorted = [...pages]
    .filter((p) => Number.isFinite(p.pageNumber))
    .sort((a, b) => a.pageNumber - b.pageNumber);
  const byNumber = new Map(sorted.map((p) => [p.pageNumber, p]));
  const consumed = new Set<PdfExportItem>();
  const paragraphs: PdfExportParagraph[] = [];

  for (const page of sorted) {
    for (const item of page.items) {
      if (consumed.has(item)) continue;
      const isHeading = item.block.isHeading && item.block.text.length <= MAX_HEADING_CHARS;
      let original = item.sourceText.trim();
      let translated = usableTranslation(item);

      let tailItem: PdfExportItem = item;
      let tailPageNum = page.pageNumber;
      while (tailItem.carriedOut) {
        const nextPage = byNumber.get(tailPageNum + 1);
        const head = nextPage?.items.find((it) => it.carriedIn && !consumed.has(it));
        if (head) {
          consumed.add(head);
          original = joinOriginal(original, head.sourceText);
          translated = joinSegmentTranslations(
            [translated, usableTranslation(head)].filter(Boolean),
            targetLang,
          );
          tailItem = head;
          tailPageNum += 1;
        } else {
          original =
            tailItem === item
              ? item.block.text.trim()
              : joinOriginal(original, tailItem.carriedOut);
          break;
        }
      }

      if (!original && !translated) continue;
      paragraphs.push({ pageNumber: page.pageNumber, original, translated, isHeading });
    }
  }
  return paragraphs;
}

function escapeLeadingMarkdown(text: string): string {
  return text.replace(/^(\s*)(#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/, (_m, space: string, mark: string) =>
    /^\d/.test(mark) ? `${space}${mark.replace(/([.)])/, '\\$1')}` : `${space}\\${mark}`,
  );
}

function toSingleLine(text: string): string {
  return sanitizeMarkdownInline(text.replace(/\s*\n+\s*/g, ' ').trim()).trim();
}

export function exportPdfToMarkdown(
  pages: PdfExportPage[],
  options: PdfMarkdownOptions,
): string {
  const { mode, targetLang } = options;
  const title = sanitizeMarkdownInline((options.title || 'Juxta PDF').replace(/\.pdf$/i, '').trim());
  const lines: string[] = [`# ${title}`, ''];

  const origLabel = t('pdf.exportOrigPrefix');
  const transLabel = t('pdf.exportTransPrefix');
  const byLabel = t('pdf.exportBy');
  const sep = origLabel === '原文' ? '：' : ': ';

  const meta: string[] = [];
  const safeSourceUrl = normalizeSafeHttpUrl(options.sourceUrl);
  if (safeSourceUrl) {
    meta.push(`> ${origLabel}${sep}${safeSourceUrl}`);
  }
  if (options.engineLabel) {
    const cleanEngine = sanitizeMarkdownInline(options.engineLabel);
    const suffix = origLabel === '原文' ? `（${byLabel}）` : ` (${byLabel})`;
    meta.push(`> ${transLabel}${sep}${cleanEngine}${suffix}`);
  }
  if (meta.length > 0) lines.push(meta.join('\n>\n'), '');

  let lastPage = 0;
  for (const para of collectPdfParagraphs(pages, targetLang)) {
    if (para.pageNumber !== lastPage) {
      lines.push(`<!-- ${t('pdf.exportPageComment', { page: para.pageNumber })} -->`, '');
      lastPage = para.pageNumber;
    }
    const original = toSingleLine(para.original);
    const translated = toSingleLine(para.translated);

    if (para.isHeading) {
      const heading =
        mode === 'translated' || !original
          ? translated || original
          : translated && translated !== original
            ? `${original} — ${translated}`
            : original;
      lines.push(`## ${heading}`, '');
      continue;
    }

    if (mode === 'translated') {
      lines.push(escapeLeadingMarkdown(translated || original), '');
      continue;
    }
    if (original) lines.push(escapeLeadingMarkdown(original), '');
    if (translated && translated !== original) lines.push(`> ${translated}`, '');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function getPdfExportFileName(title: string, mode: PdfExportMode): string {
  const base =
    (title || 'juxta-pdf')
      .replace(/\.pdf$/i, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'juxta-pdf';
  const suffix =
    mode === 'bilingual' ? t('pdf.exportSuffixBilingual') : t('pdf.exportSuffixTranslated');
  return `${base}.${suffix}.md`;
}
