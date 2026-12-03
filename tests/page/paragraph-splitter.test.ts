import { describe, expect, it } from 'vitest';
import { joinSegmentTranslations, splitLongText } from '@/lib/page/paragraph-splitter';

const long =
  'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks. ' +
  'The best performing models also connect the encoder and decoder through an attention mechanism. ' +
  'We propose a new simple network architecture, the Transformer, based solely on attention mechanisms. ' +
  'Experiments on two machine translation tasks show these models to be superior in quality. ' +
  'They are also more parallelizable and require significantly less time to train.';

describe('splitLongText', () => {
  it('keeps short paragraphs intact', () => {
    expect(splitLongText('A short paragraph. Another sentence.')).toEqual([
      'A short paragraph. Another sentence.',
    ]);
  });

  it('splits long paragraphs at sentence boundaries into ~target sized segments', () => {
    const segments = splitLongText(long);
    expect(segments.length).toBeGreaterThan(1);
    expect(segments.join(' ')).toBe(long);
    for (const s of segments) expect(s).toMatch(/[.!?]$/);
  });

  it('never splits inside a link marker or after common abbreviations', () => {
    const text =
      'See the {{L0}}official guide. It explains everything{{/L0}} in detail for new readers who need help. ' +
      'Many tools exist, e.g. Ollama and vLLM, that make local inference easy for most developers today. ' +
      'A third sentence adds enough length so the paragraph crosses the split threshold comfortably. ' +
      'A fourth sentence closes the paragraph with a short summary of the main idea.';
    const segments = splitLongText(text, { minChars: 100, targetChars: 120 });
    expect(segments.length).toBeGreaterThan(1);
    for (const s of segments) {
      expect((s.match(/\{\{L0\}\}/g) ?? []).length).toBe((s.match(/\{\{\/L0\}\}/g) ?? []).length);
      expect(s.endsWith('e.g.')).toBe(false);
    }
    expect(segments.join(' ')).toBe(text);
  });

  it('returns the original text when there is only one sentence', () => {
    const one = 'x'.repeat(500);
    expect(splitLongText(one)).toEqual([one]);
  });
});

describe('joinSegmentTranslations', () => {
  it('joins CJK without spaces and other languages with spaces', () => {
    expect(joinSegmentTranslations(['第一句。', '第二句。'], 'zh-CN')).toBe('第一句。第二句。');
    expect(joinSegmentTranslations(['One.', 'Two.'], 'en')).toBe('One. Two.');
  });
});
