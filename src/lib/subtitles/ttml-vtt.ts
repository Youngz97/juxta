import { type RawWordToken, type SubtitleCue } from '@/lib/subtitles/segmenter';

export const MAX_SUBTITLE_PAYLOAD_BYTES = 2_000_000;

export type SniffedSubtitleFormat = 'ttml' | 'vtt';

export interface ParsedSubtitleTrack {
  format: SniffedSubtitleFormat;
  lang: string;
  isForced: boolean;
  cues: SubtitleCue[];
  tokens: RawWordToken[];
}

/**
 * Fast O(1) header check on raw bytes (inspects at most the first 96 bytes) so binary
 * MP4/CMAF video & audio segments (`ftyp`, `styp`, `sidx`, `moof`) on Netflix CDNs are
 * skipped immediately with zero string allocation.
 */
export function sniffSubtitleBytes(bytes: Uint8Array): SniffedSubtitleFormat | null {
  if (!bytes || bytes.byteLength < 6 || bytes.byteLength > MAX_SUBTITLE_PAYLOAD_BYTES) {
    return null;
  }
  let i = 0;
  // Skip UTF-8 BOM (EF BB BF)
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }
  const limit = Math.min(bytes.byteLength, 96);
  while (i < limit) {
    const b = bytes[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      i++;
      continue;
    }
    break;
  }
  if (i >= limit) return null;

  const head = new TextDecoder('utf-8', { fatal: false }).decode(
    bytes.subarray(i, Math.min(bytes.byteLength, i + 96)),
  );
  return sniffSubtitleText(head, bytes.byteLength);
}

/** Fast prefix check on string responses. */
export function sniffSubtitleText(
  raw: string,
  totalLength = raw.length,
): SniffedSubtitleFormat | null {
  if (!raw || totalLength < 6 || totalLength > MAX_SUBTITLE_PAYLOAD_BYTES) return null;
  const head = raw.slice(0, 512).replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT(?:[ \t\r\n]|$)/.test(head)) return 'vtt';
  if (/^<\?xml\b/i.test(head) || /^<(?:[a-z0-9_]+:)?tt(?:\s|>)/i.test(head)) {
    return 'ttml';
  }
  return null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number(dec);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/[\u200b\u200e\u200f\ufeff]/g, '');
}

function readAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\s])${escaped}\\s*=\\s*["']([^"']*)["']`, 'i');
  return re.exec(attrs)?.[1]?.trim();
}

/**
 * Parse a TTML1 / NFLX-TT time expression into milliseconds:
 * - Ticks: `125000000t` (`ticks / tickRate * 1000`)
 * - Offset: `12.345s`, `1234ms`, `1.5m`, `0.5h`
 * - Clock: `00:01:23.456`, `00:01:23,456`, or frame clock `00:01:23:12`
 */
export function parseTtmlTimestampMs(
  expr: string | undefined,
  tickRate: number,
  frameRate: number,
): number | null {
  if (!expr) return null;
  const s = expr.trim();
  if (!s) return null;

  const tickMatch = /^(\d+(?:\.\d+)?)t$/i.exec(s);
  if (tickMatch) {
    const safeRate = tickRate > 0 ? tickRate : 10_000_000;
    return Math.max(0, Math.round((Number(tickMatch[1]) / safeRate) * 1000));
  }

  const msMatch = /^(\d+(?:\.\d+)?)ms$/i.exec(s);
  if (msMatch) return Math.max(0, Math.round(Number(msMatch[1])));

  const secMatch = /^(\d+(?:\.\d+)?)s?$/i.exec(s);
  if (secMatch) return Math.max(0, Math.round(Number(secMatch[1]) * 1000));

  const minMatch = /^(\d+(?:\.\d+)?)m$/i.exec(s);
  if (minMatch) return Math.max(0, Math.round(Number(minMatch[1]) * 60_000));

  const hourMatch = /^(\d+(?:\.\d+)?)h$/i.exec(s);
  if (hourMatch) return Math.max(0, Math.round(Number(hourMatch[1]) * 3_600_000));

  const clockMatch = /^(\d{1,3}):(\d{2}):(\d{2})(?:[.,](\d{1,6})|:(\d{1,3})(?:\.\d+)?)?$/.exec(s);
  if (clockMatch) {
    const hours = Number(clockMatch[1]);
    const mins = Number(clockMatch[2]);
    const secs = Number(clockMatch[3]);
    let extraMs = 0;
    if (clockMatch[4] !== undefined) {
      const frac = clockMatch[4].padEnd(3, '0').slice(0, 3);
      extraMs = Number(frac);
    } else if (clockMatch[5] !== undefined) {
      const safeFps = frameRate > 0 ? frameRate : 24;
      extraMs = Math.round((Number(clockMatch[5]) / safeFps) * 1000);
    }
    return Math.max(0, (hours * 3600 + mins * 60 + secs) * 1000 + extraMs);
  }

  return null;
}

/**
 * Strip Japanese/CJK ruby pronunciation spans (`tts:ruby="text"` / `tts:ruby="delimiter"`,
 * `<rt>`, `<rp>`) so furigana readings do not duplicate kanji in Netflix subtitles.
 */
function stripRubyAnnotations(fragment: string): string {
  let out = fragment
    .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, '')
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '');

  if (!/ruby/i.test(out)) return out;

  // Bounded single-level span removal for Netflix TTML `<span tts:ruby="text">...</span>`
  out = out.replace(
    /<([a-z0-9_]+:)?span\b[^>]*\b(?:[a-z0-9_]+:)?ruby\s*=\s*["'](?:text|delimiter)["'][^>]*>[^<]*<\/\1?span>/gi,
    '',
  );
  return out;
}

function cleanCueInnerMarkup(rawInner: string): string {
  const withoutRuby = stripRubyAnnotations(rawInner);
  const withSpaces = withoutRuby.replace(/<(?:[a-z0-9_]+:)?br\b[^>]*\/?>/gi, ' ');
  const stripped = withSpaces.replace(/<[^>]+>/g, '');
  return decodeXmlEntities(stripped).replace(/\s+/g, ' ').trim();
}

/** Linear O(N) scanner for `<p ...>...</p>` (including namespaced `<tt:p>`) in TTML documents. */
function scanTtmlParagraphs(raw: string): Array<{ attrs: string; inner: string }> {
  const out: Array<{ attrs: string; inner: string }> = [];
  const lower = raw.toLowerCase();
  let cursor = 0;

  while (cursor < lower.length) {
    const lt = lower.indexOf('<', cursor);
    if (lt === -1) break;

    // Match `<p` or `<ns:p` followed by whitespace, `>`, or `/`
    let nameStart = lt + 1;
    const colon = lower.indexOf(':', nameStart);
    if (colon !== -1 && colon - nameStart <= 12 && /^[a-z0-9_]+$/.test(lower.slice(nameStart, colon))) {
      nameStart = colon + 1;
    }

    if (lower[nameStart] !== 'p') {
      cursor = lt + 1;
      continue;
    }
    const afterP = lower[nameStart + 1];
    if (
      afterP !== ' ' &&
      afterP !== '\t' &&
      afterP !== '\n' &&
      afterP !== '\r' &&
      afterP !== '>' &&
      afterP !== '/'
    ) {
      cursor = lt + 1;
      continue;
    }

    const gt = raw.indexOf('>', nameStart + 1);
    if (gt === -1) break;
    if (raw[gt - 1] === '/') {
      cursor = gt + 1;
      continue;
    }

    const openTagPrefix = lower.slice(lt + 1, nameStart + 1); // `p` or `tt:p`
    const closeTag = `</${openTagPrefix}>`;
    const closeIdx = lower.indexOf(closeTag, gt + 1);
    if (closeIdx === -1) break;

    out.push({
      attrs: raw.slice(nameStart + 1, gt),
      inner: raw.slice(gt + 1, closeIdx),
    });
    cursor = closeIdx + closeTag.length;
  }

  return out;
}

function finalizeCueTimeline(rawCues: Array<{ startMs: number; endMs: number; text: string }>): {
  cues: SubtitleCue[];
  tokens: RawWordToken[];
} {
  if (rawCues.length === 0) return { cues: [], tokens: [] };

  const sorted = [...rawCues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: Array<{ startMs: number; endMs: number; text: string }> = [];

  for (const item of sorted) {
    if (!item.text) continue;
    const prev = merged[merged.length - 1];
    // Merge simultaneous cues (e.g. top sign + bottom dialogue or split two-line speakers)
    if (prev && Math.abs(item.startMs - prev.startMs) <= 60 && item.startMs < prev.endMs) {
      if (!prev.text.includes(item.text)) {
        prev.text = `${prev.text} ${item.text}`.replace(/\s+/g, ' ').trim();
      }
      prev.endMs = Math.max(prev.endMs, item.endMs);
      continue;
    }
    merged.push({ ...item });
  }

  // Clamp tiny overlaps so binary search `findActiveCueIndex` stays strictly monotonic
  for (let i = 0; i < merged.length - 1; i++) {
    if (merged[i].endMs > merged[i + 1].startMs) {
      merged[i].endMs = Math.max(merged[i].startMs + 150, merged[i + 1].startMs);
    }
  }

  const cues: SubtitleCue[] = merged.map((c, index) => ({
    index,
    startMs: c.startMs,
    endMs: Math.max(c.startMs + 200, c.endMs),
    text: c.text,
    status: 'idle',
  }));

  const tokens: RawWordToken[] = cues.map((c) => ({
    text: c.text,
    startMs: c.startMs,
    endMs: c.endMs,
  }));

  return { cues, tokens };
}

/**
 * Parse Netflix NFLX-TT / W3C TTML / DFXP XML subtitle documents.
 */
export function parseTtmlSubtitles(rawXml: string): ParsedSubtitleTrack | null {
  if (!rawXml || rawXml.length > MAX_SUBTITLE_PAYLOAD_BYTES) return null;

  const ttTagMatch = /<(?:[a-z0-9_]+:)?tt\b([^>]*)>/i.exec(rawXml);
  if (!ttTagMatch) return null;
  const ttAttrs = ttTagMatch[1] ?? '';

  const lang = (readAttr(ttAttrs, 'xml:lang') ?? readAttr(ttAttrs, 'lang') ?? '').trim();
  const rawTickRate = Number(readAttr(ttAttrs, 'ttp:tickRate') ?? readAttr(ttAttrs, 'tickRate') ?? 0);
  const tickRate = Number.isFinite(rawTickRate) && rawTickRate > 0 ? rawTickRate : 10_000_000;

  const rawFrameRate = Number(
    readAttr(ttAttrs, 'ttp:frameRate') ?? readAttr(ttAttrs, 'frameRate') ?? 24,
  );
  const frameRate = Number.isFinite(rawFrameRate) && rawFrameRate > 0 ? rawFrameRate : 24;

  const headSlice = rawXml.slice(0, 4096);
  const isForcedHeader = /\bforced(?:Narrative|Only)?\s*=\s*["']true["']/i.test(headSlice);

  const rawCues: Array<{ startMs: number; endMs: number; text: string }> = [];
  let forcedCount = 0;

  for (const pNode of scanTtmlParagraphs(rawXml)) {
    const beginAttr = readAttr(pNode.attrs, 'begin');
    const startMs = parseTtmlTimestampMs(beginAttr, tickRate, frameRate);
    if (startMs === null) continue;

    const endAttr = readAttr(pNode.attrs, 'end');
    const durAttr = readAttr(pNode.attrs, 'dur');
    let endMs = parseTtmlTimestampMs(endAttr, tickRate, frameRate);
    if (endMs === null && durAttr) {
      const durMs = parseTtmlTimestampMs(durAttr, tickRate, frameRate);
      if (durMs !== null) endMs = startMs + durMs;
    }
    if (endMs === null || endMs <= startMs) {
      endMs = startMs + 2500;
    }

    if (/\bforced\s*=\s*["']true["']/i.test(pNode.attrs)) {
      forcedCount++;
    }

    const text = cleanCueInnerMarkup(pNode.inner);
    if (!text) continue;
    rawCues.push({ startMs, endMs, text });
  }

  const { cues, tokens } = finalizeCueTimeline(rawCues);
  if (cues.length === 0) return null;

  const isForced = isForcedHeader || (forcedCount > 0 && forcedCount === rawCues.length);
  return { format: 'ttml', lang, isForced, cues, tokens };
}

function parseVttTimestampMs(expr: string): number | null {
  const s = expr.trim();
  const match = /^(?:(\d{1,3}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(s);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const ms = Number(match[4].padEnd(3, '0'));
  return (hours * 3600 + mins * 60 + secs) * 1000 + ms;
}

/**
 * Parse WebVTT (`WEBVTT`) subtitle payloads (including Netflix/HTML5 WebVTT tracks).
 */
export function parseWebVttSubtitles(rawVtt: string): ParsedSubtitleTrack | null {
  if (!rawVtt || rawVtt.length > MAX_SUBTITLE_PAYLOAD_BYTES) return null;
  const normalized = rawVtt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!/^WEBVTT(?:[ \t\n]|$)/.test(normalized.trimStart())) return null;

  const blocks = normalized.split(/\n{2,}/);
  let lang = '';
  const headerBlock = blocks[0] ?? '';
  const langHeader = /^Language\s*:\s*([A-Za-z0-9_-]+)/im.exec(headerBlock);
  if (langHeader) lang = langHeader[1].trim();

  const rawCues: Array<{ startMs: number; endMs: number; text: string }> = [];

  for (let bi = 0; bi < blocks.length; bi++) {
    const lines = blocks[bi]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0]) && !lines[0].includes('-->')) {
      // A WEBVTT header block might occasionally have a cue without a blank line
      const arrowIdx = lines.findIndex((l) => l.includes('-->'));
      if (arrowIdx === -1 || /^(?:NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
      lines.splice(0, arrowIdx);
    }

    const timingLineIdx = lines[0]?.includes('-->') ? 0 : lines[1]?.includes('-->') ? 1 : -1;
    if (timingLineIdx === -1) continue;

    const timingParts = lines[timingLineIdx].split('-->');
    if (timingParts.length < 2) continue;

    const startMs = parseVttTimestampMs(timingParts[0]);
    const endToken = timingParts[1].trim().split(/\s+/)[0] ?? '';
    const endMs = parseVttTimestampMs(endToken);
    if (startMs === null || endMs === null) continue;

    const bodyRaw = lines.slice(timingLineIdx + 1).join(' ');
    const text = cleanCueInnerMarkup(bodyRaw);
    if (!text) continue;

    rawCues.push({
      startMs,
      endMs: endMs > startMs ? endMs : startMs + 2500,
      text,
    });
  }

  const { cues, tokens } = finalizeCueTimeline(rawCues);
  if (cues.length === 0) return null;

  return { format: 'vtt', lang, isForced: false, cues, tokens };
}

export function parseStructuredSubtitlePayload(body: string): ParsedSubtitleTrack | null {
  const kind = sniffSubtitleText(body);
  if (kind === 'ttml') return parseTtmlSubtitles(body);
  if (kind === 'vtt') return parseWebVttSubtitles(body);
  return null;
}
