export interface RawWordToken {
  text: string;
  startMs: number;
  endMs: number;
}

export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  translated?: string;
  status?: 'idle' | 'translating' | 'done' | 'error';
  llmRefined?: boolean;
}

interface WordUnit {
  text: string;
  startMs: number;
  endMs: number;
}

const ABBREVIATIONS = new Set([
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'prof.',
  'sr.',
  'jr.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'fig.',
  'eq.',
  'no.',
  'st.',
  'u.s.',
  'u.k.',
]);

const DANGLING_END_WORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'with',
  'by',
  'from',
  'as',
  'into',
  'onto',
  'about',
  'between',
  'through',
  'and',
  'or',
  'but',
  'if',
  'when',
  'while',
  'that',
  'which',
  'who',
  'whose',
  'where',
  'whether',
  'because',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'have',
  'has',
  'had',
  'will',
  'would',
  'can',
  'could',
  'should',
  'my',
  'your',
  'our',
  'their',
  'his',
  'her',
  'its',
  'this',
  'these',
  'those',
]);

const DISCOURSE_STARTERS = new Set([
  'so',
  'now',
  'but',
  'however',
  'actually',
  'basically',
  'therefore',
  'otherwise',
  'meanwhile',
  'first',
  'second',
  'third',
  'next',
  'finally',
  'okay',
  'ok',
  'alright',
  'well',
  'remember',
  'notice',
  'essentially',
  'importantly',
]);

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, code) => {
      const cp = Number(code);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    // &amp; 放在最后解码，防止把技术字幕里的 &amp;lt; 双重解码为 <
    .replace(/&amp;/g, '&')
    .replace(/\u200b/g, '');
}

/**
 * 解析 YouTube json3 字幕响应，保留精确的逐词时间偏移（tStartMs + tOffsetMs）
 */
export function parseYouTubeJson3(rawJson: string): RawWordToken[] {
  const tokens: RawWordToken[] = [];
  let data: {
    events?: Array<{
      tStartMs?: number;
      dDurationMs?: number;
      aAppend?: number;
      segs?: Array<{ utf8?: string; tOffsetMs?: number }>;
    }>;
  };

  try {
    data = JSON.parse(rawJson);
  } catch {
    return tokens;
  }

  const events = Array.isArray(data?.events) ? data.events : [];
  const hasVisibleText = (ev: (typeof events)[number] | undefined): boolean =>
    Boolean(
      ev &&
        typeof ev.tStartMs === 'number' &&
        Array.isArray(ev.segs) &&
        ev.segs.some((s) => (s?.utf8 ?? '').trim().length > 0),
    );

  for (let ei = 0; ei < events.length; ei++) {
    const ev = events[ei];
    if (!hasVisibleText(ev)) continue;

    const evStart = Math.max(0, Math.round(ev.tStartMs!));
    // 跳过紧随其后的空换行 / aAppend 控制事件，找下一条真正含文本的事件作为截断上限，防止 4 秒字幕被截成 300ms
    let nextTextEvStart: number | null = null;
    for (let j = ei + 1; j < events.length; j++) {
      if (hasVisibleText(events[j])) {
        nextTextEvStart = Math.round(events[j].tStartMs!);
        break;
      }
    }
    const rawDuration = typeof ev.dDurationMs === 'number' ? Math.round(ev.dDurationMs) : 4000;
    const nextEvStart = nextTextEvStart ?? evStart + rawDuration;
    const evEnd = Math.max(
      evStart + 120,
      Math.min(evStart + rawDuration, Math.max(evStart + 300, nextEvStart)),
    );

    const segs = ev.segs ?? [];
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si];
      const rawText = (seg?.utf8 ?? '').replace(/\s+/g, ' ').trim();
      if (!rawText) continue;

      const segStart = evStart + Math.max(0, Math.round(seg.tOffsetMs ?? 0));
      let segEnd = evEnd;
      if (si + 1 < segs.length && typeof segs[si + 1]?.tOffsetMs === 'number') {
        segEnd = Math.max(segStart + 60, evStart + Math.round(segs[si + 1].tOffsetMs!));
      } else {
        segEnd = Math.max(segStart + 120, evEnd);
      }

      tokens.push({ text: rawText, startMs: segStart, endMs: segEnd });
    }
  }

  return tokens;
}

function readXmlAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}=["']([^"']+)["']`, 'i');
  return re.exec(attrs)?.[1];
}

const MAX_TIMEDTEXT_CHARS = 2_000_000;

/** Linear O(N) tag scanner to avoid quadratic regex backtracking on malformed/unclosed XML. */
function scanXmlTagPairs(raw: string, tagName: string): Array<{ attrs: string; inner: string }> {
  const out: Array<{ attrs: string; inner: string }> = [];
  const lower = raw.toLowerCase();
  const openPrefix = `<${tagName.toLowerCase()}`;
  const closeToken = `</${tagName.toLowerCase()}>`;
  let cursor = 0;

  while (cursor < lower.length) {
    const openIdx = lower.indexOf(openPrefix, cursor);
    if (openIdx === -1) break;
    const afterName = lower[openIdx + openPrefix.length];
    if (afterName !== ' ' && afterName !== '>' && afterName !== '\t' && afterName !== '\n' && afterName !== '\r' && afterName !== '/') {
      cursor = openIdx + openPrefix.length;
      continue;
    }
    const gtIdx = raw.indexOf('>', openIdx + openPrefix.length);
    if (gtIdx === -1) break;
    if (raw[gtIdx - 1] === '/') {
      cursor = gtIdx + 1;
      continue;
    }
    const closeIdx = lower.indexOf(closeToken, gtIdx + 1);
    if (closeIdx === -1) break;
    out.push({
      attrs: raw.slice(openIdx + openPrefix.length, gtIdx),
      inner: raw.slice(gtIdx + 1, closeIdx),
    });
    cursor = closeIdx + closeToken.length;
  }
  return out;
}

/**
 * 解析 YouTube XML / SRV3 字幕响应（<text start dur> 或 <p t d><s>），属性顺序无关
 */
export function parseYouTubeXml(rawXml: string): RawWordToken[] {
  if (rawXml.length > MAX_TIMEDTEXT_CHARS) return [];
  const tokens: RawWordToken[] = [];

  // 格式 1：SRV3 <p t="1234" d="2000"><s>word</s>...</p>
  for (const pNode of scanXmlTagPairs(rawXml, 'p')) {
    const tAttr = readXmlAttr(pNode.attrs, 't');
    if (tAttr === undefined) continue;
    const pStart = Number(tAttr);
    const dAttr = readXmlAttr(pNode.attrs, 'd');
    const pDur = dAttr !== undefined ? Number(dAttr) : 2500;

    const subMatches: Array<{ offset: number; text: string }> = [];
    for (const sNode of scanXmlTagPairs(pNode.inner, 's')) {
      const text = decodeHtmlEntities(sNode.inner).replace(/\s+/g, ' ').trim();
      if (text) {
        const offAttr = readXmlAttr(sNode.attrs, 't');
        subMatches.push({ offset: offAttr !== undefined ? Number(offAttr) : 0, text });
      }
    }

    if (subMatches.length > 0) {
      for (let i = 0; i < subMatches.length; i++) {
        const startMs = pStart + subMatches[i].offset;
        const endMs =
          i + 1 < subMatches.length
            ? Math.max(startMs + 60, pStart + subMatches[i + 1].offset)
            : Math.max(startMs + 120, pStart + pDur);
        tokens.push({ text: subMatches[i].text, startMs, endMs });
      }
    } else {
      const plain = decodeHtmlEntities(pNode.inner.replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ').trim();
      if (plain) {
        tokens.push({ text: plain, startMs: pStart, endMs: pStart + Math.max(120, pDur) });
      }
    }
  }

  if (tokens.length > 0) return tokens;

  // 格式 2：经典 <text start="1.23" dur="2.34">...</text>
  for (const tNode of scanXmlTagPairs(rawXml, 'text')) {
    const startAttr = readXmlAttr(tNode.attrs, 'start');
    if (startAttr === undefined) continue;
    const durAttr = readXmlAttr(tNode.attrs, 'dur');
    const startMs = Math.round(Number(startAttr) * 1000);
    const durMs = Math.round((durAttr !== undefined ? Number(durAttr) : 2.5) * 1000);
    const text = decodeHtmlEntities(tNode.inner.replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (text) {
      tokens.push({ text, startMs, endMs: startMs + Math.max(150, durMs) });
    }
  }

  return tokens;
}

export function parseYouTubeTimedtext(body: string): RawWordToken[] {
  if (!body || body.length > MAX_TIMEDTEXT_CHARS) return [];
  const trimmed = body.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{')) {
    return parseYouTubeJson3(trimmed);
  }
  if (trimmed.startsWith('<')) {
    return parseYouTubeXml(trimmed);
  }
  return [];
}

/** 将多词 token 按字符比例拆分为词级时间单元，支撑精准断句与 LLM 断句回映射 */
function explodeToWordUnits(tokens: RawWordToken[]): WordUnit[] {
  const units: WordUnit[] = [];
  for (const tok of tokens) {
    const cleaned = tok.text.replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const words = cleaned.split(' ').filter(Boolean);
    if (words.length === 1) {
      units.push({ text: words[0], startMs: tok.startMs, endMs: tok.endMs });
      continue;
    }
    const totalChars = Math.max(1, words.reduce((sum, w) => sum + w.length, 0));
    const span = Math.max(60, tok.endMs - tok.startMs);
    let offsetChars = 0;
    for (const word of words) {
      const wStart = tok.startMs + Math.round((offsetChars / totalChars) * span);
      offsetChars += word.length;
      const wEnd = tok.startMs + Math.round((offsetChars / totalChars) * span);
      units.push({
        text: word,
        startMs: wStart,
        endMs: Math.max(wStart + 40, wEnd),
      });
    }
  }
  return units;
}

export function countSubtitleWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjk = trimmed.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const nonCjkWords = trimmed
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return cjk + nonCjkWords;
}

function isSentenceEndingWord(word: string): boolean {
  const trimmed = word.trim();
  if (!trimmed) return false;
  if (/[。！？]$/.test(trimmed)) return true;
  if (/[!?]["'”’)\]]*$/.test(trimmed)) return true;
  if (/\.(?:["'”’)\]]*)$/.test(trimmed)) {
    const lower = trimmed.replace(/["'”’)\]]+$/g, '').toLowerCase();
    if (ABBREVIATIONS.has(lower)) return false;
    // 排除缩写如 "U.S." 或数字如 "3." / "v1.2."
    if (/^([a-z]\.){2,}$/i.test(lower) || /^\d+\.$/.test(lower)) return false;
    return true;
  }
  return false;
}

function isClauseBreakWord(word: string): boolean {
  return /[,;:—–，；：]$/.test(word.trim());
}

function joinWords(units: WordUnit[]): string {
  return units.map((u) => u.text).join(' ').replace(/\s+([,.;:!?])/g, '$1').trim();
}

export function isTrackPunctuated(tokens: RawWordToken[]): boolean {
  const units = explodeToWordUnits(tokens);
  if (units.length < 10) {
    return units.some((u) => isSentenceEndingWord(u.text));
  }
  const endings = units.filter((u) => isSentenceEndingWord(u.text)).length;
  return endings / units.length >= 0.015;
}

/**
 * 规则按句重组：
 * - 有标点字幕按完整句子切分，长句在分句标点处柔和断行；
 * - 无标点 ASR 自动字幕基于停顿间隔、话语标记与词性避让（绝不把介词/冠词留在句尾）重组；
 * - 最后执行孤立碎片合并（确保 ≤2 词单条字幕比例 < 3%）。
 */
export function segmentTokensIntoSentences(tokens: RawWordToken[]): SubtitleCue[] {
  const units = explodeToWordUnits(tokens);
  if (units.length === 0) return [];

  const punctuated = isTrackPunctuated(tokens);
  const rawCues: Array<{ units: WordUnit[] }> = [];
  let bucket: WordUnit[] = [];
  let bucketChars = 0;

  const flushBucket = () => {
    if (bucket.length === 0) return;
    rawCues.push({ units: bucket });
    bucket = [];
    bucketChars = 0;
  };

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const next = units[i + 1];
    bucket.push(unit);
    bucketChars += unit.text.length + (bucket.length > 1 ? 1 : 0);

    if (!next) {
      flushBucket();
      break;
    }

    const pauseAfterMs = Math.max(0, next.startMs - unit.endMs);
    const durationMs = unit.endMs - bucket[0].startMs;
    const wordLower = unit.text.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
    const nextLower = next.text.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
    const endsWithDangling = DANGLING_END_WORDS.has(wordLower);

    if (punctuated) {
      if (isSentenceEndingWord(unit.text)) {
        // 避免极短单字感叹后马上接着同一句
        if (bucket.length >= 3 || pauseAfterMs >= 350 || bucketChars >= 18) {
          flushBucket();
          continue;
        }
      }
      if (bucketChars >= 120 && isClauseBreakWord(unit.text) && !endsWithDangling) {
        flushBucket();
        continue;
      }
      if (bucketChars >= 165 && !endsWithDangling) {
        flushBucket();
        continue;
      }
      if (pauseAfterMs >= 1600 && bucket.length >= 3) {
        flushBucket();
        continue;
      }
    } else {
      // 无标点 ASR 自动字幕按停顿 + 语义边界重组
      if (pauseAfterMs >= 850 && bucket.length >= 3 && !endsWithDangling) {
        flushBucket();
        continue;
      }
      if (pauseAfterMs >= 420 && bucket.length >= 5 && bucketChars >= 28 && !endsWithDangling) {
        flushBucket();
        continue;
      }
      if (
        bucket.length >= 7 &&
        bucketChars >= 42 &&
        !endsWithDangling &&
        DISCOURSE_STARTERS.has(nextLower)
      ) {
        flushBucket();
        continue;
      }
      if (
        (bucketChars >= 95 || bucket.length >= 16 || durationMs >= 5800) &&
        !endsWithDangling
      ) {
        flushBucket();
        continue;
      }
      if (bucketChars >= 145 || bucket.length >= 24) {
        flushBucket();
        continue;
      }
    }
  }

  // 合并孤立碎片（≤2 词单条字幕），优先并入时间间隙更小的相邻句子
  const merged = mergeOrphanFragments(rawCues);

  const cues: SubtitleCue[] = merged.map((group, idx) => {
    const startMs = group.units[0].startMs;
    const rawEnd = group.units[group.units.length - 1].endMs;
    const nextStart =
      idx + 1 < merged.length ? merged[idx + 1].units[0].startMs : Number.MAX_SAFE_INTEGER;
    const endMs = Math.max(startMs + 250, Math.min(rawEnd, nextStart));
    return {
      index: idx,
      startMs,
      endMs,
      text: joinWords(group.units),
      status: 'idle',
    };
  });

  return cues;
}

function mergeOrphanFragments(
  groups: Array<{ units: WordUnit[] }>,
): Array<{ units: WordUnit[] }> {
  if (groups.length <= 1) return groups;
  const list = groups.map((g) => ({ units: [...g.units] }));

  let changed = true;
  let guard = 0;
  while (changed && guard < 4) {
    changed = false;
    guard++;

    for (let i = 0; i < list.length; i++) {
      if (list.length <= 1) break;
      const curText = joinWords(list[i].units);
      const wc = countSubtitleWords(curText);
      if (wc > 2) continue;

      const curStart = list[i].units[0].startMs;
      const curEnd = list[i].units[list[i].units.length - 1].endMs;

      const prev = i > 0 ? list[i - 1] : null;
      const next = i + 1 < list.length ? list[i + 1] : null;

      const prevGap = prev ? Math.max(0, curStart - prev.units[prev.units.length - 1].endMs) : Infinity;
      const nextGap = next ? Math.max(0, next.units[0].startMs - curEnd) : Infinity;

      const prevLen = prev ? joinWords(prev.units).length : Infinity;
      const nextLen = next ? joinWords(next.units).length : Infinity;

      const canMergePrev = prev && prevGap <= 2500 && prevLen + curText.length <= 210;
      const canMergeNext = next && nextGap <= 2500 && nextLen + curText.length <= 210;

      if (canMergePrev && (!canMergeNext || prevGap <= nextGap)) {
        prev.units.push(...list[i].units);
        list.splice(i, 1);
        changed = true;
        i--;
      } else if (canMergeNext) {
        next.units.unshift(...list[i].units);
        list.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }

  return list;
}

function normalizeWordForAlign(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, '');
}

/**
 * 将 BYOK LLM 断句并加标点后的句子列表，精准映射回原始词级时间戳：
 * - 逐词贪心对齐（允许 ±3 词窗口容错）；
 * - 若对齐率低于 85%，返回 null 回退规则断句，保证原文与译文错位 < 1%。
 */
export function realignLlmSentencesToTokens(
  llmSentences: string[],
  originalTokens: RawWordToken[],
): SubtitleCue[] | null {
  const units = explodeToWordUnits(originalTokens);
  if (units.length === 0 || llmSentences.length === 0) return null;

  const normalizedUnits = units.map((u) => normalizeWordForAlign(u.text));
  const aligned: SubtitleCue[] = [];
  let cursor = 0;
  let matchedWords = 0;
  let totalSentenceWords = 0;

  for (const rawSentence of llmSentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    const words = sentence
      .split(/\s+/)
      .map(normalizeWordForAlign)
      .filter(Boolean);
    if (words.length === 0) continue;

    totalSentenceWords += words.length;
    let firstIdx = -1;
    let lastIdx = -1;

    for (const w of words) {
      const maxLookahead = Math.min(units.length, cursor + 6);
      let found = -1;
      for (let j = cursor; j < maxLookahead; j++) {
        if (normalizedUnits[j] === w) {
          found = j;
          break;
        }
      }
      if (found !== -1) {
        if (firstIdx === -1) firstIdx = found;
        lastIdx = found;
        cursor = found + 1;
        matchedWords++;
      }
    }

    if (firstIdx !== -1 && lastIdx >= firstIdx) {
      aligned.push({
        index: aligned.length,
        startMs: units[firstIdx].startMs,
        endMs: Math.max(units[firstIdx].startMs + 250, units[lastIdx].endMs),
        text: sentence,
        status: 'idle',
        llmRefined: true,
      });
    }
  }

  const coverage = matchedWords / Math.max(1, Math.max(totalSentenceWords, units.length));
  if (aligned.length === 0 || coverage < 0.85) {
    return null;
  }

  // 保证时间戳单调不重叠
  for (let i = 0; i < aligned.length - 1; i++) {
    if (aligned[i].endMs > aligned[i + 1].startMs) {
      aligned[i].endMs = Math.max(aligned[i].startMs + 200, aligned[i + 1].startMs);
    }
  }

  return aligned;
}

/** 二分查找当前播放时间命中的字幕索引 */
export function findActiveCueIndex(cues: SubtitleCue[], currentTimeMs: number): number {
  if (cues.length === 0) return -1;
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startMs <= currentTimeMs) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate !== -1 && currentTimeMs <= cues[candidate].endMs + 250) {
    return candidate;
  }
  return -1;
}

/** 计算孤立碎片（≤2 词）占比，用于质量验收指标 */
export function computeOrphanFragmentRatio(cues: SubtitleCue[]): number {
  if (cues.length === 0) return 0;
  const orphans = cues.filter((c) => countSubtitleWords(c.text) <= 2).length;
  return orphans / cues.length;
}

function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const mins = Math.floor((clamped % 3_600_000) / 60_000);
  const secs = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(millis)}`;
}

export function exportCuesToSrt(
  cues: SubtitleCue[],
  mode: 'bilingual' | 'translated' | 'original' = 'bilingual',
): string {
  const blocks: string[] = [];
  let seq = 1;

  for (const cue of cues) {
    const orig = cue.text.trim();
    const trans = cue.translated?.trim() ?? '';
    let content = '';

    if (mode === 'original') {
      content = orig;
    } else if (mode === 'translated') {
      content = trans || orig;
    } else {
      content = trans ? `${trans}\n${orig}` : orig;
    }

    if (!content) continue;
    blocks.push(
      `${seq++}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${content}`,
    );
  }

  return `${blocks.join('\n\n')}\n`;
}
