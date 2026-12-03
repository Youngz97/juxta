import { describe, expect, it } from 'vitest';
import {
  computeOrphanFragmentRatio,
  exportCuesToSrt,
  findActiveCueIndex,
  parseYouTubeJson3,
  parseYouTubeTimedtext,
  parseYouTubeXml,
  realignLlmSentencesToTokens,
  segmentTokensIntoSentences,
  type RawWordToken,
} from '@/lib/subtitles/segmenter';

describe('YouTube timedtext parsers', () => {
  it('parses json3 events with word-level tOffsetMs timestamps', () => {
    const json3 = JSON.stringify({
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 2000,
          segs: [
            { utf8: 'Hello' },
            { utf8: ' world', tOffsetMs: 400 },
            { utf8: ' today.', tOffsetMs: 900 },
          ],
        },
      ],
    });
    const tokens = parseYouTubeJson3(json3);
    expect(tokens).toHaveLength(3);
    expect(tokens[0]).toMatchObject({ text: 'Hello', startMs: 1000 });
    expect(tokens[1]).toMatchObject({ text: 'world', startMs: 1400 });
    expect(tokens[2]).toMatchObject({ text: 'today.', startMs: 1900 });
  });

  it('parses classic XML and SRV3 XML tracks with entity decoding', () => {
    const xml = `<transcript><text start="1.5" dur="2.0">It&#39;s a &quot;great&quot; LLM &amp; test.</text></transcript>`;
    const tokens = parseYouTubeXml(xml);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toEqual({
      text: 'It\'s a "great" LLM & test.',
      startMs: 1500,
      endMs: 3500,
    });
    expect(parseYouTubeTimedtext(xml)).toHaveLength(1);
  });

  it('does not truncate json3 event duration when followed by empty aAppend control events', () => {
    const json3 = JSON.stringify({
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 4000,
          segs: [{ utf8: 'Welcome to the lecture.' }],
        },
        {
          tStartMs: 1050,
          aAppend: 1,
          segs: [{ utf8: '\n' }],
        },
        {
          tStartMs: 5200,
          dDurationMs: 2500,
          segs: [{ utf8: 'Next topic begins.' }],
        },
      ],
    });
    const tokens = parseYouTubeJson3(json3);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toMatchObject({
      text: 'Welcome to the lecture.',
      startMs: 1000,
      endMs: 5000,
    });
  });

  it('decodes HTML entities without double-unescaping and supports hex and emoji code points', () => {
    const xml = `<transcript><text start="0" dur="2">&amp;lt;tag&amp;gt;&nbsp;don&#x2019;t&#x1F600;</text></transcript>`;
    const tokens = parseYouTubeXml(xml);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].text).toBe('&lt;tag&gt; don\u2019t😀');
  });
});

describe('segmentTokensIntoSentences', () => {
  it('reassembles unpunctuated Karpathy-style ASR stream with < 3% orphan fragments', () => {
    const words = (
      'so today we are going to do a deep dive into large language models ' +
      'now first we need to understand how tokenization works under the hood ' +
      'basically we take raw utf8 bytes and compress frequent pairs into unique token ids ' +
      'however you should never think of these tokens as simple english words ' +
      'actually they are arbitrary chunks of characters learned from statistical frequency ' +
      'next once we have a sequence of integers we feed them into a transformer neural network ' +
      'therefore every layer refines the contextual representation of each token ' +
      'finally the output head predicts a probability distribution over the entire vocabulary'
    ).split(' ');

    let t = 0;
    const tokens: RawWordToken[] = words.map((w, idx) => {
      // Insert realistic acoustic pauses before discourse markers
      const pause =
        w === 'now' || w === 'basically' || w === 'however' || w === 'actually' || w === 'next' || w === 'therefore' || w === 'finally'
          ? 520
          : 40;
      const startMs = t + (idx === 0 ? 0 : pause);
      const endMs = startMs + 220;
      t = endMs;
      return { text: w, startMs, endMs };
    });

    const cues = segmentTokensIntoSentences(tokens);
    expect(cues.length).toBeGreaterThanOrEqual(5);
    expect(computeOrphanFragmentRatio(cues)).toBeLessThan(0.03);

    // Timestamps strictly monotonic and non-overlapping
    for (let i = 0; i < cues.length - 1; i++) {
      expect(cues[i].startMs).toBeLessThan(cues[i].endMs);
      expect(cues[i].endMs).toBeLessThanOrEqual(cues[i + 1].startMs);
    }
  });

  it('merges orphan fragments (like "instead" or "that exist.") in punctuated tracks and respects abbreviations', () => {
    const tokens: RawWordToken[] = [
      { text: 'Dr. Smith checked e.g. 3.14 models.', startMs: 0, endMs: 2500 },
      { text: 'instead', startMs: 2600, endMs: 2900 },
      { text: 'we train them as unique IDs.', startMs: 3000, endMs: 5200 },
      { text: 'that exist.', startMs: 5400, endMs: 6000 },
    ];

    const cues = segmentTokensIntoSentences(tokens);
    expect(computeOrphanFragmentRatio(cues)).toBe(0);
    // "Dr." and "e.g." must not split the first sentence prematurely
    expect(cues[0].text).toContain('Dr. Smith checked e.g. 3.14 models.');
  });
});

describe('realignLlmSentencesToTokens, binary search & SRT export', () => {
  it('maps punctuated LLM sentences back to exact original word timestamps', () => {
    const tokens: RawWordToken[] = [
      { text: 'so', startMs: 0, endMs: 200 },
      { text: 'models', startMs: 220, endMs: 500 },
      { text: 'predict', startMs: 520, endMs: 900 },
      { text: 'tokens', startMs: 920, endMs: 1300 },
      { text: 'now', startMs: 1800, endMs: 2000 },
      { text: 'lets', startMs: 2050, endMs: 2300 },
      { text: 'test', startMs: 2350, endMs: 2700 },
      { text: 'it', startMs: 2750, endMs: 2950 },
    ];

    const aligned = realignLlmSentencesToTokens(
      ['So, models predict tokens.', "Now, let's test it."],
      tokens,
    );
    expect(aligned).not.toBeNull();
    expect(aligned).toHaveLength(2);
    expect(aligned![0].startMs).toBe(0);
    expect(aligned![0].endMs).toBe(1300);
    expect(aligned![1].startMs).toBe(1800);
    expect(aligned![1].endMs).toBe(2950);

    // Rejects hallucinated output safely
    const rejected = realignLlmSentencesToTokens(['Completely unrelated hallucinated text'], tokens);
    expect(rejected).toBeNull();
  });

  it('finds active cue via binary search and exports valid bilingual SRT', () => {
    const cues = [
      { index: 0, startMs: 1000, endMs: 3200, text: 'Hello world.', translated: '你好世界。' },
      { index: 1, startMs: 4000, endMs: 6500, text: 'Second line.', translated: '第二行。' },
    ];
    expect(findActiveCueIndex(cues, 500)).toBe(-1);
    expect(findActiveCueIndex(cues, 1500)).toBe(0);
    expect(findActiveCueIndex(cues, 5000)).toBe(1);

    const srt = exportCuesToSrt(cues, 'bilingual');
    expect(srt).toContain('1\n00:00:01,000 --> 00:00:03,200\n你好世界。\nHello world.');
    expect(srt).toContain('2\n00:00:04,000 --> 00:00:06,500\n第二行。\nSecond line.');
  });
});
