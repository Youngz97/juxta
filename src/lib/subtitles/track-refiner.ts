import { streamChatCompletion } from '@/lib/llm/client';
import {
  isTrackPunctuated,
  realignLlmSentencesToTokens,
  segmentTokensIntoSentences,
  type RawWordToken,
  type SubtitleCue,
} from '@/lib/subtitles/segmenter';
import { createEmptyUsage, mergeUsage } from '@/lib/translation/usage';
import type { ProviderProfile, TargetLanguage, UsageMetrics } from '@/types';

const REFINE_WINDOW_WORDS = 200;
const REFINE_LOOKAHEAD_MS = 120_000;
const REFINE_LEAD_MS = 15_000;
const MAX_CUE_WORDS = 24;

interface RefinedRegion {
  startTok: number;
  endTok: number;
  cues: SubtitleCue[];
}

export function inheritCompletedTranslations(
  previousCues: SubtitleCue[],
  nextCues: SubtitleCue[],
): SubtitleCue[] {
  const doneByText = new Map<string, string>();
  for (const old of previousCues) {
    if (old.status === 'done' && old.translated) {
      doneByText.set(old.text, old.translated);
    }
  }
  return nextCues.map((cue, index) => {
    const hit = doneByText.get(cue.text);
    return hit
      ? { ...cue, index, translated: hit, status: 'done' as const }
      : { ...cue, index, translated: undefined, status: 'idle' as const };
  });
}

function splitLongCues(list: SubtitleCue[], windowTokens: RawWordToken[]): SubtitleCue[] {
  return list.flatMap((cue) => {
    const words = cue.text.split(/\s+/).filter(Boolean);
    if (words.length <= MAX_CUE_WORDS) return [cue];
    const clauses = cue.text.split(/(?<=[,;:，；：])\s+/);
    const parts: string[] = [];
    let current = '';
    for (const clause of clauses) {
      const merged = current ? `${current} ${clause}` : clause;
      if (current && merged.split(/\s+/).length > MAX_CUE_WORDS) {
        parts.push(current);
        current = clause;
      } else {
        current = merged;
      }
    }
    if (current) parts.push(current);
    if (parts.length < 2) return [cue];
    const cueTokens = windowTokens.filter(
      (t) => t.startMs >= cue.startMs && t.startMs < cue.endMs,
    );
    const realigned = realignLlmSentencesToTokens(parts, cueTokens);
    return realigned && realigned.length > 1 ? realigned : [cue];
  });
}

/**
 * Pure state machine managing human target-language subtitle alignment and sliding-window
 * LLM sentence segmentation for unpunctuated ASR tracks.
 */
export function createSubtitleTrackRefiner() {
  let rawTokens: RawWordToken[] = [];
  let humanTargetTokens: RawWordToken[] = [];
  let refinedRegions: RefinedRegion[] = [];
  let refineWindow: { startTok: number; endTok: number } | null = null;
  let disabled = false;

  const findHumanIndex = (ms: number): number =>
    humanTargetTokens.findIndex((t) => ms >= t.startMs && ms < Math.max(t.endMs, t.startMs + 300));

  const applyHumanTranslations = (list: SubtitleCue[], targetLang: TargetLanguage): void => {
    if (humanTargetTokens.length === 0 || list.length === 0) return;
    const joiner = /^(zh|ja|ko)/i.test(targetLang) ? '' : ' ';
    const buckets = new Map<number, string[]>();
    for (const tok of humanTargetTokens) {
      const text = tok.text.trim();
      if (!text) continue;
      let best = -1;
      let bestOverlap = 0;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.startMs > tok.endMs) break;
        const overlap = Math.min(c.endMs, tok.endMs) - Math.max(c.startMs, tok.startMs);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = i;
        }
      }
      if (best >= 0) buckets.set(best, [...(buckets.get(best) ?? []), text]);
    }
    for (const [i, parts] of buckets) {
      const cue = list[i];
      if (!cue.translated) {
        cue.translated = parts.join(joiner);
        cue.status = 'done';
      }
    }
  };

  const tokenIndexAtMs = (ms: number): number => {
    const idx = rawTokens.findIndex((t) => t.startMs >= ms);
    return idx === -1 ? rawTokens.length : idx;
  };

  const regionContaining = (tok: number) =>
    refinedRegions.find((r) => tok >= r.startTok && tok < r.endTok) ?? null;

  return {
    reset() {
      rawTokens = [];
      humanTargetTokens = [];
      refinedRegions = [];
      refineWindow = null;
      disabled = false;
    },

    clearHumanTrack() {
      humanTargetTokens = [];
    },

    enableRefinement() {
      disabled = false;
    },

    disableRefinement() {
      refineWindow = null;
      disabled = true;
    },

    cancelPendingWindow() {
      refineWindow = null;
    },

    hasHumanTrack(): boolean {
      return humanTargetTokens.length > 0;
    },

    setHumanTokens(tokens: RawWordToken[]) {
      humanTargetTokens = tokens;
    },

    getHumanIndexAt(ms: number): number {
      return findHumanIndex(ms);
    },

    getHumanTextAt(ms: number): string | null {
      const idx = findHumanIndex(ms);
      return idx >= 0 ? humanTargetTokens[idx].text.trim() : null;
    },

    setSourceTokens(tokens: RawWordToken[]) {
      rawTokens = tokens;
      refinedRegions = [];
      refineWindow = null;
      disabled = false;
    },

    getRawTokenCount(): number {
      return rawTokens.length;
    },

    applyHumanToCues(list: SubtitleCue[], targetLang: TargetLanguage) {
      applyHumanTranslations(list, targetLang);
    },

    nextRefinementBatch(
      playheadMs: number,
      currentCues: SubtitleCue[],
      allowRefinement: boolean,
    ): string | null {
      if (
        refineWindow ||
        !allowRefinement ||
        disabled ||
        rawTokens.length === 0 ||
        isTrackPunctuated(rawTokens)
      ) {
        return null;
      }

      const leadMs = playheadMs + REFINE_LEAD_MS;
      const nextCue = currentCues.find((c) => c.startMs >= leadMs);
      const fromMs = nextCue ? nextCue.startMs : leadMs;
      let startTok = tokenIndexAtMs(fromMs);
      let region = regionContaining(startTok);
      while (region) {
        startTok = region.endTok;
        region = regionContaining(startTok);
      }
      if (startTok >= rawTokens.length) return null;
      if (rawTokens[startTok].startMs > playheadMs + REFINE_LOOKAHEAD_MS) return null;

      let endTok = startTok;
      let words = 0;
      while (endTok < rawTokens.length && words < REFINE_WINDOW_WORDS) {
        words += rawTokens[endTok].text.split(/\s+/).filter(Boolean).length || 1;
        endTok++;
        if (regionContaining(endTok)) break;
      }

      const text = rawTokens
        .slice(startTok, endTok)
        .map((t) => t.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text.length < 40) return null;

      refineWindow = { startTok, endTok };
      return text;
    },

    commitRefinedSentences(
      sentences: string[],
      previousCues: SubtitleCue[],
      targetLang: TargetLanguage,
    ): SubtitleCue[] | null {
      const window = refineWindow;
      refineWindow = null;
      if (!window || rawTokens.length === 0) return null;

      const windowTokens = rawTokens.slice(window.startTok, window.endTok);
      const aligned = sentences.length
        ? realignLlmSentencesToTokens(sentences, windowTokens)
        : null;

      let regionCues: SubtitleCue[];
      let endTok = window.endTok;
      if (!aligned || aligned.length === 0) {
        regionCues = segmentTokensIntoSentences(windowTokens);
      } else {
        regionCues = splitLongCues(aligned, windowTokens);
        if (window.endTok < rawTokens.length && regionCues.length > 1) {
          const last = regionCues[regionCues.length - 1];
          regionCues = regionCues.slice(0, -1);
          endTok = Math.max(window.startTok + 1, tokenIndexAtMs(last.startMs));
        }
      }
      if (regionCues.length === 0) return null;

      const prev = refinedRegions.find((r) => r.endTok === window.startTok);
      if (prev) {
        prev.endTok = endTok;
        prev.cues = [...prev.cues, ...regionCues];
      } else {
        refinedRegions.push({ startTok: window.startTok, endTok, cues: regionCues });
      }

      const out: SubtitleCue[] = [];
      let tok = 0;
      const regions = [...refinedRegions].sort((x, y) => x.startTok - y.startTok);
      for (const r of regions) {
        if (r.startTok > tok) {
          out.push(...segmentTokensIntoSentences(rawTokens.slice(tok, r.startTok)));
        }
        out.push(...r.cues.map((c) => ({ ...c })));
        tok = r.endTok;
      }
      if (tok < rawTokens.length) {
        out.push(...segmentTokensIntoSentences(rawTokens.slice(tok)));
      }

      const composed = inheritCompletedTranslations(previousCues, out);
      applyHumanTranslations(composed, targetLang);
      return composed;
    },
  };
}

/**
 * Segment unpunctuated ASR transcript text into natural, complete spoken sentences using the
 * user's configured LLM while keeping every original word in order for timestamp realignment.
 */
export async function segmentSubtitlesWithLlm(args: {
  text: string;
  profile: ProviderProfile;
  videoTitle?: string;
  signal: AbortSignal;
}): Promise<{ sentences: string[]; usage: UsageMetrics }> {
  const { text, profile, videoTitle, signal } = args;
  let output = '';
  let usage = createEmptyUsage(undefined, false);
  const systemPrompt = [
    'You are an ASR transcript sentence segmenter.',
    'Split the input transcript into natural, complete spoken sentences by inserting newline breaks and minimal punctuation ONLY.',
    'Strict rules:',
    '1. Keep EVERY original word in the exact same order. Do NOT translate, paraphrase, summarize, drop, or add words.',
    '2. Output ONE complete sentence per line. No numbering, no bullets, no markdown, no extra commentary.',
    '3. Avoid tiny 1-2 word fragments; attach short fillers or discourse markers to the sentence they belong to.',
    '4. Keep each line readable as one subtitle: at most about 20 words. Split long run-on speech at natural clause boundaries (after a comma, or before "and", "but", "so", "because").',
  ].join('\n');
  const cleanTitle = videoTitle ? videoTitle.replace(/[\r\n]+/g, ' ').slice(0, 120) : '';
  const userContent = cleanTitle
    ? `Video title: ${cleanTitle}\n\nTranscript:\n${text}`
    : `Transcript:\n${text}`;

  await streamChatCompletion({
    profile,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    temperature: 0.1,
    signal,
    onUsage(u) {
      usage = mergeUsage(usage, { ...u, requests: 1 });
    },
    onDelta(delta) {
      output += delta;
    },
  });

  const sentences = output
    .split(/\r?\n+/)
    .map((line) => line.replace(/^\s*(?:\d+[.)]\s*|[-*•]\s*)/, '').trim())
    .filter((line) => line.length > 0);

  return { sentences, usage };
}
