import { describe, expect, it } from 'vitest';
import {
  computeInPlaceBaseTypography,
  extractPdfLayoutBlocks,
  findCrossPageLink,
  fitInPlaceTypography,
  planPageSources,
  splitTrailingFragment,
  type PdfLayoutBlock,
  type PdfRawSpan,
} from '@/lib/pdf/layout';

describe('extractPdfLayoutBlocks', () => {
  it('merges wrapped lines, computes top-down bbox, and filters rotated arXiv watermarks', () => {
    const spans: PdfRawSpan[] = [
      // arXiv 左侧 90 度竖排水印
      {
        str: 'arXiv:1706.03762v1 [cs.CL] 12 Jun 2017',
        x: 18,
        y: 420,
        width: 12,
        height: 14,
        isRotated: true,
      },
      // 顶部页眉
      { str: 'Preprint 2026', x: 50, y: 825, width: 80, height: 8 },
      // 标题
      { str: '1. Introduction', x: 50, y: 740, width: 140, height: 15, fontName: 'CMBX12' },
      // 正文两行（含连字符断词）
      { str: 'Modern neural archi-', x: 50, y: 710, width: 180, height: 10 },
      { str: 'tectures scale efficiently with data.', x: 50, y: 696, width: 200, height: 10 },
      // 底部页码
      { str: '1', x: 295, y: 20, width: 8, height: 8 },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('1. Introduction');
    expect(blocks[0].isHeading).toBe(true);
    expect(blocks[1].text).toBe('Modern neural architectures scale efficiently with data.');
    expect(blocks[1].isHeading).toBe(false);
    // 验证 top-down 坐标转换正确（标题在正文上方）
    expect(blocks[0].bbox.top).toBeLessThan(blocks[1].bbox.top);
    expect(blocks[1].bbox.width).toBeGreaterThan(190);
  });

  it('preserves display math formulas and multi-column table rows untouched', () => {
    const spans: PdfRawSpan[] = [
      // 正文段 1
      { str: 'We define the training objective as follows:', x: 50, y: 720, width: 260, height: 10 },
      // 独立数学公式行（数学字体 + 公式编号）
      { str: 'L(θ) = - ∑ log P(y | x; θ)', x: 140, y: 690, width: 160, height: 10, fontName: 'CMMI10' },
      { str: '(1)', x: 510, y: 690, width: 18, height: 10 },
      // 实验表格行（多列宽间距数字）
      { str: 'Baseline', x: 60, y: 640, width: 45, height: 9 },
      { str: '84.2', x: 180, y: 640, width: 22, height: 9 },
      { str: '79.5', x: 280, y: 640, width: 22, height: 9 },
      { str: '12.4ms', x: 380, y: 640, width: 35, height: 9 },
      // 正文段 2
      { str: 'Our method outperforms strong baselines across benchmarks.', x: 50, y: 600, width: 300, height: 10 },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks.map((b) => b.text)).toEqual([
      'We define the training objective as follows:',
      'Our method outperforms strong baselines across benchmarks.',
    ]);
  });

  it('orders two-column academic papers cleanly and keeps column bboxes separated', () => {
    const spans: PdfRawSpan[] = [
      // 居中跨栏标题
      { str: 'In-Place Bilingual Paper Reading', x: 155, y: 760, width: 285, height: 16, fontName: 'CMBX14' },
      // 左栏 5 行
      { str: 'Left column introduces the main', x: 45, y: 700, width: 210, height: 10 },
      { str: 'motivation for layout-preserving', x: 45, y: 686, width: 210, height: 10 },
      { str: 'translation in academic papers.', x: 45, y: 672, width: 190, height: 10 },
      { str: 'Second left paragraph continues', x: 45, y: 642, width: 205, height: 10 },
      { str: 'with clear visual alignment.', x: 45, y: 628, width: 185, height: 10 },
      // 右栏 5 行
      { str: 'Right column presents evaluation', x: 320, y: 700, width: 215, height: 10 },
      { str: 'results across diverse domains', x: 320, y: 686, width: 205, height: 10 },
      { str: 'with zero formula distortion.', x: 320, y: 672, width: 190, height: 10 },
      { str: 'Finally we summarize practical', x: 320, y: 642, width: 200, height: 10 },
      { str: 'takeaways for daily researchers.', x: 320, y: 628, width: 195, height: 10 },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks.map((b) => b.text)).toEqual([
      'In-Place Bilingual Paper Reading',
      'Left column introduces the main motivation for layout-preserving translation in academic papers.',
      'Second left paragraph continues with clear visual alignment.',
      'Right column presents evaluation results across diverse domains with zero formula distortion.',
      'Finally we summarize practical takeaways for daily researchers.',
    ]);
    expect(blocks[0].textAlign).toBe('center');
    // 左栏 bbox 在页面左半区，右栏 bbox 在页面右半区
    expect(blocks[1].bbox.left + blocks[1].bbox.width).toBeLessThan(300);
    expect(blocks[3].bbox.left).toBeGreaterThan(300);
  });

  it('keeps two-column prose out of table detection when both margins have line numbers', () => {
    const leftLines = [
      'The left column introduces',
      'a method for separating',
      'body paragraphs from tables.',
      'It also explains how figures',
      'retain their original labels.',
    ];
    const rightLines = [
      'The right column reports',
      'results from an independent',
      'evaluation with 30 samples.',
      'The final paragraph discusses',
      'the remaining limitations.',
    ];
    const spans: PdfRawSpan[] = leftLines.flatMap((left, index) => {
      const y = 700 - index * 13;
      return [
        { str: String(101 + index), x: 12, y, width: 14, height: 8 },
        { str: left, x: 70, y, width: 205, height: 10 },
        { str: rightLines[index], x: 310, y, width: 205, height: 10 },
        { str: String(201 + index), x: 567, y, width: 14, height: 8 },
      ];
    });

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks.map((block) => block.text)).toEqual([
      leftLines.join(' '),
      rightLines.join(' '),
    ]);
    expect(blocks[0].bbox.left + blocks[0].bbox.width).toBeLessThan(300);
    expect(blocks[1].bbox.left).toBeGreaterThan(300);
  });

  it('protects entire checkmark comparison table without splitting single-column prose or Small Caps', () => {
    const spans: PdfRawSpan[] = [
      // Table 1 标题（单栏，含 Small Caps "E" + "VALSUITE-BENCH"）
      { str: 'Table 1: Coverage of representative benchmarks across three stages. Prior', x: 65, y: 740, width: 460, height: 9.5 },
      { str: 'work evaluates capabilities, while ', x: 65, y: 728, width: 170, height: 9.5 },
      { str: 'E', x: 235, y: 728, width: 7, height: 9.5 },
      { str: 'VALSUITE-BENCH', x: 242, y: 728, width: 95, height: 7.8 },
      { str: ' places synthesis,', x: 337, y: 728, width: 140, height: 9.5 },
      { str: 'verified repair, and optimization within one benchmark suite.', x: 65, y: 716, width: 320, height: 9.5 },

      // 多行折行表头
      { str: 'Creation or', x: 235, y: 690, width: 55, height: 9, fontName: 'CMBX9' },
      { str: 'Diagnosis', x: 325, y: 690, width: 48, height: 9, fontName: 'CMBX9' },
      { str: 'Iterative', x: 430, y: 690, width: 42, height: 9, fontName: 'CMBX9' },
      { str: 'Benchmark', x: 70, y: 678, width: 55, height: 9, fontName: 'CMBX9' },
      { str: 'Domain', x: 165, y: 678, width: 38, height: 9, fontName: 'CMBX9' },
      { str: 'implementation', x: 230, y: 678, width: 72, height: 9, fontName: 'CMBX9' },
      { str: 'and repair', x: 325, y: 678, width: 52, height: 9, fontName: 'CMBX9' },
      { str: 'refinement', x: 428, y: 678, width: 50, height: 9, fontName: 'CMBX9' },

      // 表格数据行（含 ✓ / ✗ 和多列文字，无数字）
      { str: 'BenchAlpha [1]', x: 70, y: 660, width: 82, height: 8.5 },
      { str: 'Systems', x: 165, y: 660, width: 35, height: 8.5 },
      { str: '✓', x: 260, y: 660, width: 8, height: 8.5 },
      { str: '✗', x: 348, y: 660, width: 8, height: 8.5 },
      { str: '✗', x: 450, y: 660, width: 8, height: 8.5 },

      { str: 'BenchBeta [2]', x: 70, y: 648, width: 65, height: 8.5 },
      { str: 'Web apps', x: 165, y: 648, width: 40, height: 8.5 },
      { str: 'Function-level', x: 235, y: 648, width: 62, height: 8.5 },
      { str: 'Explicit issue repair', x: 315, y: 648, width: 82, height: 8.5 },
      { str: 'Loop refiner', x: 425, y: 648, width: 55, height: 8.5 },

      { str: 'BenchGamma [3]', x: 70, y: 636, width: 82, height: 8.5 },
      { str: 'General software', x: 165, y: 636, width: 68, height: 8.5 },
      { str: '✗', x: 260, y: 636, width: 8, height: 8.5 },
      { str: 'Explicit issue repair', x: 315, y: 636, width: 82, height: 8.5 },
      { str: 'Session simulator', x: 425, y: 636, width: 72, height: 8.5 },

      // 末行折行单元格
      { str: 'SynthEval (ours)', x: 70, y: 620, width: 85, height: 8.5, fontName: 'CMBX9' },
      { str: 'Systems', x: 165, y: 620, width: 35, height: 8.5 },
      { str: '✓', x: 260, y: 620, width: 8, height: 8.5 },
      { str: 'Explicit issue +', x: 318, y: 624, width: 72, height: 8.5 },
      { str: 'self-discovery repair', x: 312, y: 614, width: 88, height: 8.5 },
      { str: 'Human-agent', x: 428, y: 624, width: 62, height: 8.5 },
      { str: 'co-development', x: 425, y: 614, width: 68, height: 8.5 },

      // 表格下方单栏正文（含 Small Caps METRICOPT，横跨中线）
      { str: 'and regression probes to verify that a patch repairs the target behavior cleanly.', x: 65, y: 560, width: 460, height: 10 },
      { str: 'METRICOPT evaluates the final build across latency, memory, stability, and clarity.', x: 65, y: 546, width: 460, height: 10 },
      { str: 'All three protocols follow the same principle for executable system evaluation.', x: 65, y: 532, width: 420, height: 10 },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks.map((b) => b.text)).toEqual([
      'Table 1: Coverage of representative benchmarks across three stages. Prior work evaluates capabilities, while EVALSUITE-BENCH places synthesis, verified repair, and optimization within one benchmark suite.',
      'and regression probes to verify that a patch repairs the target behavior cleanly. METRICOPT evaluates the final build across latency, memory, stability, and clarity. All three protocols follow the same principle for executable system evaluation.',
    ]);
  });

  it('skips small-font narrow labels inside vector charts while keeping figure captions', () => {
    const spans: PdfRawSpan[] = [
      // 正常正文
      { str: 'Figure 3 summarizes latency evolution across complete trajectories in our analysis.', x: 65, y: 720, width: 450, height: 10 },
      { str: 'Throughput stays consistent across successive releases of each module.', x: 65, y: 706, width: 420, height: 10 },
      // 折线图内小字号窄图例（height 6.5 < 10 * 0.78，窄宽度）
      { str: 'Series alpha', x: 430, y: 630, width: 65, height: 6.5 },
      { str: 'Series beta', x: 430, y: 618, width: 55, height: 6.5 },
      { str: 'Iteration step index', x: 240, y: 560, width: 80, height: 6.5 },
      // 正常图注
      { str: 'Figure 3: Latency progression across synthetic benchmark evaluation runs.', x: 65, y: 520, width: 450, height: 9.5 },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks.map((b) => b.text)).toEqual([
      'Figure 3 summarizes latency evolution across complete trajectories in our analysis. Throughput stays consistent across successive releases of each module.',
      'Figure 3: Latency progression across synthetic benchmark evaluation runs.',
    ]);
  });

  it('keeps deterministic reading order when spans have staggered y baselines (strict weak order)', () => {
    // 故意交错排列高度相近的 span，旧比较器会破坏传递性并打乱行内顺序
    const spans: PdfRawSpan[] = [
      { str: 'third', x: 165, y: 700, width: 30, height: 10 },
      { str: 'first', x: 60, y: 703, width: 30, height: 10 },
      { str: 'fourth.', x: 205, y: 702, width: 40, height: 10 },
      { str: 'second', x: 100, y: 701, width: 50, height: 10 },
      { str: 'Second line below keeps proper vertical order.', x: 60, y: 684, width: 260, height: 10 },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 595, 842, 'zh-CN');
    expect(blocks.map((b) => b.text)).toEqual([
      'first second third fourth.',
      'Second line below keeps proper vertical order.',
    ]);
    expect(blocks[0].bbox.top).toBeLessThan(blocks[1].bbox.top);
  });
});

/** 构造一个版面块：默认单栏正文（左 72、宽 450），最后一行排满 */
function block(
  text: string,
  opts: Partial<Omit<PdfLayoutBlock, 'bbox'>> & {
    left?: number;
    top?: number;
    width?: number;
    height?: number;
    lastLineWidth?: number;
    firstLineIndent?: number;
  } = {},
): PdfLayoutBlock {
  const {
    left = 72,
    top = 100,
    width = 450,
    height = 40,
    lastLineWidth,
    firstLineIndent = 0,
    ...rest
  } = opts;
  const lines = Math.max(1, Math.round(height / 12));
  const lineRects = Array.from({ length: lines }, (_, i) => ({
    left: i === 0 ? left + firstLineIndent : left,
    top: top + i * 12,
    width: i === lines - 1 && lastLineWidth !== undefined ? lastLineWidth : width - (i === 0 ? firstLineIndent : 0),
    height: 10,
  }));
  return {
    index: 0,
    text,
    isHeading: false,
    fontSize: 10,
    textAlign: 'left',
    bbox: { left, top, width, height },
    lineRects,
    ...rest,
  };
}

function page(...blocks: PdfLayoutBlock[]): PdfLayoutBlock[] {
  return blocks.map((b, index) => ({ ...b, index }));
}

describe('findCrossPageLink', () => {
  it('stitches a hyphenated word and carries the unfinished sentence to the next page', () => {
    const prev = page(
      block('Background paragraph that ends cleanly here.', { top: 100 }),
      block('We evaluate agents on many sites. The model optimizes long-horizon interac-', { top: 700 }),
    );
    const next = page(
      block('tion across diverse web environments. Results are shown in Table 2.', { top: 70 }),
    );
    const link = findCrossPageLink(prev, next);
    expect(link).toEqual({
      prevIndex: 1,
      nextIndex: 0,
      prevKeep: 'We evaluate agents on many sites.',
      carried: 'The model optimizes long-horizon interac-',
      mergedNext:
        'The model optimizes long-horizon interaction across diverse web environments. Results are shown in Table 2.',
    });
  });

  it('detects an unpunctuated continuation and keeps abbreviations inside the fragment', () => {
    const link = findCrossPageLink(
      page(block('First sentence ends here. However, as Vaswani et al. showed when scaling beyond 70B', { top: 700 })),
      page(block('parameters, throughput bottlenecks shift to memory bandwidth.', { top: 70 })),
    );
    expect(link?.prevKeep).toBe('First sentence ends here.');
    expect(link?.carried).toBe('However, as Vaswani et al. showed when scaling beyond 70B');
    expect(link?.mergedNext).toBe(
      'However, as Vaswani et al. showed when scaling beyond 70B parameters, throughput bottlenecks shift to memory bandwidth.',
    );
  });

  it('does not stitch finished sentences, headings, footnote markers or short last lines', () => {
    const next = page(block('and more text continues here in lowercase for a while.', { top: 70 }));
    expect(findCrossPageLink(page(block('This section ends cleanly.', { top: 700 })), next)).toBeNull();
    expect(
      findCrossPageLink(
        page(block('Some text without a final period in it', { top: 700 })),
        page(block('3 Experiments', { top: 70, isHeading: true, fontSize: 12 }), next[0]),
      ),
    ).toBeNull();
    // 句末标点后跟脚注编号："… QA and NLI. 6"
    expect(
      findCrossPageLink(page(block('This is very beneficial to both QA and NLI. 6', { top: 700 })), next),
    ).toBeNull();
    // 最后一行明显没排满：段落已在本页结束
    expect(
      findCrossPageLink(
        page(block('A paragraph whose last line stops early without a period', { top: 700, lastLineWidth: 120 })),
        next,
      ),
    ).toBeNull();
  });

  it('skips footnotes at the page bottom and figure labels / captions at the next page top', () => {
    const prev = page(
      block('An attention function maps a query to an output. The output is computed as a weighted sum', { top: 690 }),
      block('4To illustrate why the dot products get large, assume independence.', { top: 730, fontSize: 9 }),
    );
    const next = page(
      block('Scaled Dot-Product Attention Multi-Head Attention', { top: 68, height: 12 }),
      block('Figure 2: (left) Scaled Dot-Product Attention. (right) Multi-Head Attention.', { top: 270 }),
      block('of the values, where the weight assigned to each value is computed by a compatibility function.', { top: 314 }),
    );
    const link = findCrossPageLink(prev, next);
    expect(link?.prevIndex).toBe(0);
    expect(link?.nextIndex).toBe(2);
    expect(link?.mergedNext).toBe(
      'The output is computed as a weighted sum of the values, where the weight assigned to each value is computed by a compatibility function.',
    );
  });

  it('uses column geometry on two-column pages instead of block order', () => {
    const leftCol = { left: 70, width: 220 };
    const rightCol = { left: 305, width: 220 };
    const longText = 'Body text that fills the column with several complete sentences. '.repeat(6);
    const prev = page(
      block(longText, { ...leftCol, top: 100, height: 600 }),
      block(`${longText}Finally we describe the masked`, { ...rightCol, top: 100, height: 660 }),
      // 通栏表头被排在最后
      block('Tasks MNLI QNLI MRPC SST-2 SQuAD results of the BiLSTM baseline', { left: 70, width: 455, top: 72, height: 12 }),
    );
    const next = page(
      block(`${longText}`, { ...rightCol, top: 60, height: 600 }),
      block(`language model objective in detail. ${longText}`, { ...leftCol, top: 200, height: 500 }),
    );
    const link = findCrossPageLink(prev, next);
    expect(link?.prevIndex).toBe(1);
    expect(link?.nextIndex).toBe(1);
    expect(link?.carried).toBe('Finally we describe the masked');
  });

  it('accepts a capitalized continuation only after an unfinished tail and without indent / run-in heading', () => {
    const prev = page(block('Earlier sentence. This idea was first proposed by', { top: 700 }));
    expect(
      findCrossPageLink(prev, page(block('Bahdanau et al. for neural machine translation tasks in 2014.', { top: 70 })))
        ?.mergedNext,
    ).toBe('This idea was first proposed by Bahdanau et al. for neural machine translation tasks in 2014.');
    expect(
      findCrossPageLink(
        prev,
        page(block('Bahdanau et al. introduced attention for translation in a new paragraph here.', { top: 70, firstLineIndent: 12 })),
      ),
    ).toBeNull();
    expect(
      findCrossPageLink(
        prev,
        page(block('Comparisons with State-of-the-art Methods. In Table 4 we compare results.', { top: 70 })),
      ),
    ).toBeNull();
  });

  it('carries a whole tail block when it is a single unfinished sentence', () => {
    const prev = page(
      block('A complete paragraph at the top of the page ends here. It has a second sentence, and the second sentence is long enough.', { top: 100 }),
      block('To evaluate the importance of different components, we varied our base model on the', { top: 680 }),
    );
    const next = page(block('development set, newstest2013. We used beam search.', { top: 400 }));
    const link = findCrossPageLink(prev, next);
    expect(link?.prevKeep).toBe('');
    expect(link?.carried).toBe(
      'To evaluate the importance of different components, we varied our base model on the',
    );
  });

  it('does not carry a whole block that is also the first body block of its page (avoids 3-page chains)', () => {
    const prev = page(
      block('Figure 5: A full-page figure caption.', { top: 600 }),
      block('of the previous page and continues on the next page with no full stop anywhere in the', { top: 680 }),
    );
    const next = page(block('middle of this sentence. Then a new sentence starts.', { top: 70 }));
    expect(findCrossPageLink(prev, next)).toBeNull();
  });
});

describe('planPageSources', () => {
  it('removes the carried fragment from the tail and prepends incoming fragments to the head', () => {
    const blocks = page(
      block('tion of the previous sentence. Middle text follows.', { top: 70 }),
      block('Body paragraph. The last sentence keeps going on the', { top: 700 }),
    );
    const plans = planPageSources(
      blocks,
      {
        prevIndex: 3,
        nextIndex: 0,
        prevKeep: 'x',
        carried: 'It ends with interac-',
        mergedNext: 'unused',
      },
      {
        prevIndex: 1,
        nextIndex: 0,
        prevKeep: 'Body paragraph.',
        carried: 'The last sentence keeps going on the',
        mergedNext: 'unused',
      },
    );
    expect(plans[0]).toEqual({
      sourceText: 'It ends with interaction of the previous sentence. Middle text follows.',
      carriedIn: 'It ends with interac-',
    });
    expect(plans[1]).toEqual({
      sourceText: 'Body paragraph.',
      carriedOut: 'The last sentence keeps going on the',
    });
  });
});

describe('splitTrailingFragment', () => {
  it('splits complete sentences from the unfinished tail', () => {
    expect(splitTrailingFragment('One. Two (Fig. 3) and e.g. three')).toEqual({
      keep: 'One.',
      fragment: 'Two (Fig. 3) and e.g. three',
    });
    expect(splitTrailingFragment('no boundary at all')).toEqual({ keep: '', fragment: 'no boundary at all' });
  });
});

describe('numbered subheading detection and in-place typography fitting', () => {
  it('recognizes numbered subsection headings even when pdf.js returns obfuscated font names', () => {
    const spans: PdfRawSpan[] = [
      { str: '3 Task and Benchmark Construction', x: 72, y: 600, width: 246, height: 14.35, fontName: 'g_d0_f2' },
      { str: '3.1 Prioritizing synthetic benchmark tasks', x: 72, y: 575, width: 184, height: 11.96, fontName: 'g_d0_f2' },
      { str: 'To construct the initial set of tasks for EvalSet, we used open documentation.', x: 72, y: 550, width: 460, height: 10.91, fontName: 'g_d0_f1' },
      { str: 'Additional methodology context explains how samples are balanced across domains.', x: 72, y: 536, width: 460, height: 10.91, fontName: 'g_d0_f1' },
    ];

    const blocks = extractPdfLayoutBlocks(spans, 612, 792, 'zh-CN');
    expect(blocks).toHaveLength(3);
    expect(blocks[0].isHeading).toBe(true);
    expect(blocks[1].text).toBe('3.1 Prioritizing synthetic benchmark tasks');
    expect(blocks[1].isHeading).toBe(true);
    expect(blocks[2].isHeading).toBe(false);
  });

  it('keeps full base font size and comfortable line height when natural text fits inside the box', () => {
    const { baseFontPx, defaultLineHeight } = computeInPlaceBaseTypography(10.91, 1.34, 1.0, false);
    expect(baseFontPx).toBeCloseTo(14.33, 1);
    expect(defaultLineHeight).toBe(1.44);

    const fitted = fitInPlaceTypography({
      baseFontPx,
      defaultLineHeight,
      isHeading: false,
      maxAllowedHeight: 198,
      measureHeight: (px, lh) => px * lh * 5, // 5 lines ~ 103px < 198px
    });

    expect(fitted.fontPx).toBe(baseFontPx);
    expect(fitted.lineHeight).toBe(defaultLineHeight);
    expect(fitted.overflowing).toBe(false);
  });

  it('tightens line height first and only shrinks font size when text truly overflows', () => {
    const { baseFontPx, defaultLineHeight } = computeInPlaceBaseTypography(10.91, 1.34, 1.0, false);

    // 轻微溢出：14.33 * 1.44 * 3 = 61.9 > 58，收紧行距到 1.28 后 14.33 * 1.28 * 3 = 55.0 <= 58，无需缩字
    const tightened = fitInPlaceTypography({
      baseFontPx,
      defaultLineHeight,
      isHeading: false,
      maxAllowedHeight: 58,
      measureHeight: (px, lh) => px * lh * 3,
    });
    expect(tightened.fontPx).toBe(baseFontPx);
    expect(tightened.lineHeight).toBe(1.28);
    expect(tightened.overflowing).toBe(false);

    // 明显溢出：收紧行距后仍超出，逐步缩字直到装下
    const shrunk = fitInPlaceTypography({
      baseFontPx,
      defaultLineHeight,
      isHeading: false,
      maxAllowedHeight: 48,
      measureHeight: (px, lh) => px * lh * 3,
    });
    expect(shrunk.fontPx).toBeLessThan(baseFontPx);
    expect(shrunk.fontPx).toBeGreaterThanOrEqual(baseFontPx * 0.72);
    expect(shrunk.overflowing).toBe(false);
  });
});
