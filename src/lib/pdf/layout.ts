import { shouldTranslateText } from '@/lib/page/dom-extractor';
import type { TargetLanguage } from '@/types';

export interface PdfRawSpan {
  str: string;
  /** PDF 坐标系下左边界 (pt) */
  x: number;
  /** PDF 坐标系下基线 y (pt，向上递增) */
  y: number;
  width: number;
  height: number;
  fontName?: string;
  fontFamily?: string;
  /** 是否为旋转文本（如 arXiv 左侧竖排水印） */
  isRotated?: boolean;
}

export interface PdfRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfLayoutBlock {
  index: number;
  text: string;
  isHeading: boolean;
  /** 原始估算字号 (PDF pt) */
  fontSize: number;
  textAlign: 'left' | 'center';
  /** 覆盖整个段落的 top-down 坐标框 (PDF pt) */
  bbox: PdfRect;
  /** 每一行的独立遮罩矩形 */
  lineRects: PdfRect[];
}

interface Segment {
  spans: PdfRawSpan[];
  text: string;
  left: number;
  right: number;
  height: number;
}

interface PhysicalRow {
  spans: PdfRawSpan[];
  segments: Segment[];
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  pdfY: number;
  height: number;
  isTableLike: boolean;
  isMathOnly: boolean;
  isCodeLine: boolean;
  isBold: boolean;
  /** 是否在中线处存在清晰双栏空白中沟（左段在左半、右段在右半，且非多列表格） */
  hasCenterGutter: boolean;
}

interface AnalyzedLine {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  pdfY: number;
  height: number;
  isMathOnly: boolean;
  isTableRow: boolean;
  isCodeLine: boolean;
  isBold: boolean;
}

const MATH_FONT_REGEX =
  /cmmi|cmsy|cmex|msbm|msam|eufm|math|symbol|stix|mtmi|mtsyn|txsy|pxsy|rtxmi|txex/i;

const CODE_FONT_REGEX =
  /mono|courier|consolas|cmtt|inconsolata|menlo|sourcecode|fira\s?code/i;

const BOLD_FONT_REGEX = /bold|bx\d+|medi|semi|black|heavy|demi/i;

const MATH_SYMBOL_REGEX = /[∑∏∫∂∇√∞≈≠≤≥±×÷∈∉⊂⊃∪∩∀∃α-ωΑ-Ω→←↔⇒⇔·⋅⟨⟩‖⊤⊥]/g;

const TABLE_CHECKMARK_REGEX = /[✓✗✔✘✕✖]/g;

const LIST_ITEM_PREFIX = /^(\d+(\.\d+)*\.?\s+|[•●▪◦\-–—]\s+|(\([a-z0-9]+\)|\[\d+\])\s+)/;

const STANDALONE_SECTION_HEADING =
  /^(Abstract|ABSTRACT|Introduction|INTRODUCTION|Background|Related\s+Work|Method|Methodology|Experiments?|Results?|Discussion|Conclusion|Conclusions|References|REFERENCES|Appendix|Acknowledgments?)\s*$/;

export const CAPTION_PREFIX = /^(Figure|Fig\.|Table|Algorithm)\s+\d+\s*[:.]/;

function computeMedian(values: number[]): number {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function computeWeightedMedian(
  entries: Array<{ value: number; weight: number }>,
): number {
  const valid = entries.filter((e) => e.value > 0 && e.weight > 0);
  if (valid.length === 0) return 10;
  valid.sort((a, b) => a.value - b.value);
  const totalWeight = valid.reduce((sum, e) => sum + e.weight, 0);
  let acc = 0;
  for (const entry of valid) {
    acc += entry.weight;
    if (acc >= totalWeight / 2) return entry.value;
  }
  return valid[valid.length - 1].value;
}

function isMathSpan(span: PdfRawSpan): boolean {
  const fontHint = `${span.fontName ?? ''} ${span.fontFamily ?? ''}`;
  if (MATH_FONT_REGEX.test(fontHint)) return true;
  const trimmed = span.str.trim();
  if (!trimmed) return false;
  const mathHits = trimmed.match(MATH_SYMBOL_REGEX)?.length ?? 0;
  return mathHits > 0 && mathHits / trimmed.length >= 0.35;
}

function isCodeSpan(span: PdfRawSpan): boolean {
  const fontHint = `${span.fontName ?? ''} ${span.fontFamily ?? ''}`;
  return CODE_FONT_REGEX.test(fontHint);
}

function isBoldSpan(span: PdfRawSpan): boolean {
  const fontHint = `${span.fontName ?? ''} ${span.fontFamily ?? ''}`;
  return BOLD_FONT_REGEX.test(fontHint);
}

/**
 * 将同属一行的 spans 拼成自然文本（兼容 Small Caps、行内斜体、细微字间距）
 */
function concatSpansText(spans: PdfRawSpan[]): string {
  if (spans.length === 0) return '';
  let text = '';
  let prevRight = spans[0].x;

  for (let i = 0; i < spans.length; i++) {
    const piece = spans[i];
    const str = piece.str;
    if (i === 0) {
      text += str;
    } else {
      const gap = piece.x - prevRight;
      const refH = Math.min(spans[i - 1].height || piece.height, piece.height || 10);
      const spaceThreshold = Math.max(1.0, refH * 0.14);
      const needsSpace =
        gap > spaceThreshold &&
        !text.endsWith(' ') &&
        !str.startsWith(' ') &&
        !/^[,.;:!?)\]}]/.test(str);
      text += (needsSpace ? ' ' : '') + str;
    }
    prevRight = Math.max(prevRight, piece.x + piece.width);
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 将单行按明显宽水平空白（> gapThreshold）拆成独立水平片段（用于表格列检测与双栏中沟检测）
 */
function splitRowIntoSegments(spans: PdfRawSpan[], medianHeight: number): Segment[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.x - b.x);
  const colGapThreshold = Math.max(12, medianHeight * 1.45);

  const buckets: PdfRawSpan[][] = [[sorted[0]]];
  let prevRight = sorted[0].x + sorted[0].width;

  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i];
    const gap = s.x - prevRight;
    if (gap >= colGapThreshold) {
      buckets.push([s]);
    } else {
      buckets[buckets.length - 1].push(s);
    }
    prevRight = Math.max(prevRight, s.x + s.width);
  }

  return buckets
    .map((group) => {
      const left = Math.min(...group.map((g) => g.x));
      const right = Math.max(...group.map((g) => g.x + g.width));
      const height = Math.max(...group.map((g) => g.height));
      return {
        spans: group,
        text: concatSpansText(group),
        left,
        right,
        height,
      };
    })
    .filter((seg) => seg.text.length > 0);
}

function analyzeSpansAsLine(
  spans: PdfRawSpan[],
  pageHeight: number,
  medianHeight: number,
  isTableRowOverride = false,
): AnalyzedLine | null {
  if (spans.length === 0) return null;
  const sorted = [...spans].sort((a, b) => a.x - b.x);
  const text = concatSpansText(sorted);
  if (!text) return null;

  let maxHeight = 0;
  let totalChars = 0;
  let mathChars = 0;
  let codeChars = 0;
  let boldChars = 0;

  for (const s of sorted) {
    const len = s.str.trim().length;
    maxHeight = Math.max(maxHeight, s.height);
    totalChars += len;
    if (isMathSpan(s)) mathChars += len;
    if (isCodeSpan(s)) codeChars += len;
    if (isBoldSpan(s)) boldChars += len;
  }

  const lineH = maxHeight || medianHeight;
  const pdfY = computeMedian(sorted.map((s) => s.y));
  const top = Math.max(0, pageHeight - (pdfY + lineH * 0.92));
  const bottom = Math.min(pageHeight, pageHeight - (pdfY - lineH * 0.28));

  const words = text.match(/[A-Za-z]{3,}/g) ?? [];
  const mathSymbols = text.match(MATH_SYMBOL_REGEX)?.length ?? 0;
  const operators = text.match(/[=<>+\-*/^_{}|\\]/g)?.length ?? 0;
  const hasEquationNumber = /\(\d+(\.\d+)?\)\s*$/.test(text);

  const isMathOnly =
    (totalChars > 0 && mathChars / totalChars >= 0.45 && words.length <= 4) ||
    (hasEquationNumber && words.length <= 5) ||
    ((mathSymbols >= 2 || operators >= 4) && words.length <= 3 && text.length < 95);

  const isCodeLine = totalChars > 0 && codeChars / totalChars >= 0.8;
  const isBold = totalChars > 0 && boldChars / totalChars >= 0.65;

  return {
    text,
    left: sorted[0].x,
    right: Math.max(...sorted.map((s) => s.x + s.width)),
    top,
    bottom,
    pdfY,
    height: lineH,
    isMathOnly,
    isTableRow: isTableRowOverride,
    isCodeLine,
    isBold,
  };
}

/**
 * 第一步永远先按全页 y 聚合成完整物理行（绝不先按页面中线劈单词！）
 */
function buildPhysicalRows(
  spans: PdfRawSpan[],
  pageWidth: number,
  pageHeight: number,
  medianHeight: number,
): PhysicalRow[] {
  if (spans.length === 0) return [];

  // 严格弱序排序（纯 y 降序，同 y 按 x 升序），避免动态容差破坏传递性导致行序错乱
  const sorted = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);

  const rawRows: PdfRawSpan[][] = [];
  for (const span of sorted) {
    const lastRow = rawRows[rawRows.length - 1];
    if (!lastRow) {
      rawRows.push([span]);
      continue;
    }
    const refY = lastRow[0].y;
    const refH = Math.max(lastRow[0].height, span.height, medianHeight);
    if (Math.abs(span.y - refY) <= Math.max(2.6, refH * 0.55)) {
      lastRow.push(span);
    } else {
      rawRows.push([span]);
    }
  }

  for (const rowSpans of rawRows) {
    rowSpans.sort((a, b) => a.x - b.x);
  }

  const midX = pageWidth * 0.5;
  const rows: PhysicalRow[] = [];

  for (const rowSpans of rawRows) {
    const analyzed = analyzeSpansAsLine(rowSpans, pageHeight, medianHeight);
    if (!analyzed) continue;

    const segments = splitRowIntoSegments(rowSpans, medianHeight);
    const hasCheckmarks = (analyzed.text.match(TABLE_CHECKMARK_REGEX)?.length ?? 0) >= 1;

    // 表格特征行：
    // 1) 同一行被宽间距拆出 3+ 列，且多数列较短（涵盖文字表、✓/✗ 对比表、数字实验表）
    // 2) 或者 2+ 列且含勾选符号 ✓/✗
    const shortSegCount = segments.filter((seg) => seg.text.length <= 28).length;
    const isTableLike =
      (segments.length >= 3 && shortSegCount >= 2) ||
      (segments.length >= 2 && hasCheckmarks);

    // 双栏中沟特征：恰好 2 段（左半栏一段 + 右半栏一段），中线落在两段空白之间，且不是表格
    const hasCenterGutter =
      !isTableLike &&
      segments.length === 2 &&
      segments[0].right <= midX + pageWidth * 0.015 &&
      segments[1].left >= midX - pageWidth * 0.015 &&
      segments[1].left - segments[0].right >= Math.max(10, medianHeight * 1.1);

    rows.push({
      spans: rowSpans,
      segments,
      text: analyzed.text,
      left: analyzed.left,
      right: analyzed.right,
      top: analyzed.top,
      bottom: analyzed.bottom,
      pdfY: analyzed.pdfY,
      height: analyzed.height,
      isTableLike,
      isMathOnly: analyzed.isMathOnly,
      isCodeLine: analyzed.isCodeLine,
      isBold: analyzed.isBold,
      hasCenterGutter,
    });
  }

  return rows;
}

/**
 * 整表级（Table Block）保护：
 * 当检测到连续多行表格特征（>= 2 行 `isTableLike` 且垂直间距紧凑）时，
 * 自动向上/向下吸收紧贴着表格的表头折行与底行多行单元格，确保整张表原版保留、绝不半遮半盖！
 */
function markWholeTableRows(
  rows: PhysicalRow[],
  medianHeight: number,
): Set<number> {
  const tableRowIndices = new Set<number>();
  if (rows.length === 0) return tableRowIndices;

  // 明确的 3+ 列含数字行（即使只有单行）也直接视为表格行
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.segments.length >= 3) {
      const numericSegs = r.segments.filter((seg) =>
        /^[+-]?\d+(\.\d+)?(%|ms|s|x|k|m|b)?(\s*[±]\s*\d+(\.\d+)?)?$/i.test(seg.text),
      ).length;
      if (numericSegs >= 2) {
        tableRowIndices.add(i);
      }
    }
  }

  // 先标记基础多列行，但要求至少形成连续表格区域（至少 2 行相邻表格行）
  const seedIndices: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].isTableLike) seedIndices.push(i);
  }
  if (seedIndices.length < 2) return tableRowIndices;

  // 将垂直距离接近（<= 4.5 倍行高）的表格种子行聚成表格簇
  const clusters: Array<{ start: number; end: number; seedCount: number }> = [];
  for (const idx of seedIndices) {
    const prev = clusters[clusters.length - 1];
    if (
      prev &&
      rows[idx].top - rows[prev.end].bottom <= medianHeight * 4.5 &&
      idx - prev.end <= 4
    ) {
      prev.end = idx;
      prev.seedCount++;
    } else {
      clusters.push({ start: idx, end: idx, seedCount: 1 });
    }
  }

  const isCaptionOrProseSentence = (row: PhysicalRow): boolean => {
    if (CAPTION_PREFIX.test(row.text)) return true;
    const wordCount = (row.text.match(/[A-Za-z]{2,}/g) ?? []).length;
    // 单段连续句子（无多列断层且含 4+ 个英文单词）属于标题末行或正文，绝不吸进表格
    return row.segments.length === 1 && wordCount >= 4;
  };

  for (const cluster of clusters) {
    // 至少 2 个多列种子行才确认为表格区
    if (cluster.seedCount < 2) continue;

    let start = cluster.start;
    let end = cluster.end;

    // 向上吸收紧邻的多列折行表头（例如 "Creation or / implementation"、"Diagnosis / and repair"）
    while (start > 0) {
      const above = rows[start - 1];
      const gap = rows[start].top - above.bottom;
      if (gap > medianHeight * 2.2) break;
      if (isCaptionOrProseSentence(above)) break;
      if (above.segments.length >= 2 || above.text.length <= 24) {
        start--;
      } else {
        break;
      }
    }

    // 向下吸收紧邻的末行折行单元格（例如 "Explicit issue + / self-discovery repair"）
    while (end < rows.length - 1) {
      const below = rows[end + 1];
      const gap = below.top - rows[end].bottom;
      if (gap > medianHeight * 1.8) break;
      if (isCaptionOrProseSentence(below)) break;
      if (below.segments.length >= 2 || below.text.length <= 24) {
        end++;
      } else {
        break;
      }
    }

    for (let i = start; i <= end; i++) {
      tableRowIndices.add(i);
    }
  }

  return tableRowIndices;
}

function joinLinesText(prev: string, next: string): string {
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) {
    return prev.slice(0, -1) + next;
  }
  if (/[\u4e00-\u9fff]$/.test(prev) && /^[\u4e00-\u9fff]/.test(next)) {
    return prev + next;
  }
  return `${prev} ${next}`;
}

function buildBlockFromLines(
  lines: AnalyzedLine[],
  isHeading: boolean,
  regionLeft: number,
  regionRight: number,
  pageWidth: number,
): Omit<PdfLayoutBlock, 'index'> {
  let text = lines[0].text;
  for (let i = 1; i < lines.length; i++) {
    text = joinLinesText(text, lines[i].text);
  }
  text = text.replace(/\s+/g, ' ').trim();

  const minLeft = Math.min(...lines.map((l) => l.left));
  const maxRight = Math.max(...lines.map((l) => l.right));
  const minTop = Math.min(...lines.map((l) => l.top));
  const maxBottom = Math.max(...lines.map((l) => l.bottom));
  const avgHeight = computeMedian(lines.map((l) => l.height));

  const regionWidth = Math.max(1, regionRight - regionLeft);
  const blockCenter = (minLeft + maxRight) / 2;
  const regionCenter = (regionLeft + regionRight) / 2;
  const isCentered =
    isHeading &&
    Math.abs(blockCenter - regionCenter) < Math.min(28, regionWidth * 0.08) &&
    maxRight - minLeft < regionWidth * 0.88;

  const padX = 1.8;
  const padY = 1.6;

  const bboxLeft = Math.max(0, minLeft - padX);
  const bboxRight = Math.min(pageWidth, maxRight + padX);
  const bboxTop = Math.max(0, minTop - padY);
  const bboxBottom = maxBottom + padY;

  const lineRects: PdfRect[] = lines.map((l) => ({
    left: Math.max(0, l.left - padX),
    top: Math.max(0, l.top - padY),
    width: Math.max(4, Math.min(pageWidth, l.right + padX) - Math.max(0, l.left - padX)),
    height: Math.max(4, l.bottom - l.top + padY * 2),
  }));

  return {
    text,
    isHeading,
    fontSize: Number(avgHeight.toFixed(1)),
    textAlign: isCentered ? 'center' : 'left',
    bbox: {
      left: bboxLeft,
      top: bboxTop,
      width: Math.max(12, bboxRight - bboxLeft),
      height: Math.max(10, bboxBottom - bboxTop),
    },
    lineRects,
  };
}

function clusterRegionLines(
  lines: AnalyzedLine[],
  medianHeight: number,
  regionLeft: number,
  regionRight: number,
  pageWidth: number,
): Array<Omit<PdfLayoutBlock, 'index'>> {
  if (lines.length === 0) return [];

  const blocks: Array<Omit<PdfLayoutBlock, 'index'>> = [];
  const regionWidth = Math.max(1, regionRight - regionLeft);

  const bodyCandidateLefts = lines
    .filter(
      (l) =>
        !l.isMathOnly &&
        !l.isTableRow &&
        !l.isCodeLine &&
        l.right - l.left > regionWidth * 0.35,
    )
    .map((l) => l.left);
  const baseLeft =
    bodyCandidateLefts.length > 0 ? Math.min(...bodyCandidateLefts) : regionLeft;

  // 计算本区域正常行基线间距中位数（自适应单倍/1.15倍/1.5倍行距，精准区分行距与段距）
  const baselineGaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const curr = lines[i];
    if (prev.isTableRow || curr.isTableRow || prev.isMathOnly || curr.isMathOnly) continue;
    const dy = prev.pdfY - curr.pdfY;
    if (dy > medianHeight * 0.8 && dy < medianHeight * 2.2) {
      baselineGaps.push(dy);
    }
  }
  const normalBaselineGap =
    baselineGaps.length >= 2 ? computeMedian(baselineGaps) : medianHeight * 1.25;

  let group: AnalyzedLine[] = [];
  let groupIsHeading = false;

  const flushGroup = () => {
    if (group.length === 0) return;
    if (group.length === 1 && !groupIsHeading) {
      const only = group[0];
      const wordCount = (only.text.match(/[A-Za-z]{2,}/g) ?? []).length;
      if (
        only.right - only.left < regionWidth * 0.25 &&
        wordCount <= 3 &&
        !CAPTION_PREFIX.test(only.text)
      ) {
        group = [];
        return;
      }
    }
    blocks.push(
      buildBlockFromLines(group, groupIsHeading, regionLeft, regionRight, pageWidth),
    );
    group = [];
  };

  for (const line of lines) {
    // 跳过矢量图内部的小字号窄标签/图例（如 Matplotlib/TikZ 折线图的曲线标注与坐标轴标题）
    const isSmallChartLabel =
      line.height < medianHeight * 0.78 &&
      line.right - line.left < regionWidth * 0.42 &&
      !CAPTION_PREFIX.test(line.text);

    if (line.isMathOnly || line.isTableRow || line.isCodeLine || isSmallChartLabel) {
      flushGroup();
      continue;
    }

    const isNumberedSubheading =
      line.height >= medianHeight * 1.06 &&
      line.text.length < 120 &&
      /^\d+(\.\d+)+\.?\s+/.test(line.text) &&
      !/[.,;?!。，；？！]$/.test(line.text);

    const isLineHeading =
      (line.height >= medianHeight * 1.15 && line.text.length < 160) ||
      STANDALONE_SECTION_HEADING.test(line.text) ||
      isNumberedSubheading ||
      (line.isBold && line.text.length < 90 && LIST_ITEM_PREFIX.test(line.text));

    if (group.length === 0) {
      group = [line];
      groupIsHeading = isLineHeading;
      continue;
    }

    const prev = group[group.length - 1];
    const refH = Math.max(prev.height, line.height, medianHeight);
    const baselineDy = prev.pdfY - line.pdfY;
    const verticalGap = line.top - prev.bottom;

    const isLargeGap =
      baselineDy > normalBaselineGap * 1.28 ||
      verticalGap > refH * 0.92 ||
      baselineDy < -refH * 0.5;
    const isIndentedNewPara =
      line.left - baseLeft > refH * 0.85 && /[.!?:;。！？)"']$/.test(prev.text);
    const prevEndedShort =
      prev.right < regionRight - regionWidth * 0.2 && /[.!?。！？:]$/.test(prev.text);
    const isSectionOrList =
      LIST_ITEM_PREFIX.test(line.text) || STANDALONE_SECTION_HEADING.test(line.text);
    const isCaptionStart = CAPTION_PREFIX.test(line.text);
    const headingChanged = groupIsHeading !== isLineHeading;
    // 放宽微小字号波动（兼容行内 Small Caps），仅在真正大字号变化时分段
    const fontChanged = Math.abs(line.height - prev.height) > medianHeight * 0.28;

    if (
      isLargeGap ||
      isIndentedNewPara ||
      prevEndedShort ||
      isSectionOrList ||
      isCaptionStart ||
      headingChanged ||
      fontChanged
    ) {
      flushGroup();
      group = [line];
      groupIsHeading = isLineHeading;
    } else {
      group.push(line);
    }
  }

  flushGroup();
  return blocks;
}

/** 在同行聚类前去掉审稿稿件的页边行号，避免将行号与正文误判为表格列。 */
function withoutMarginLineNumbers(spans: PdfRawSpan[], pageWidth: number): PdfRawSpan[] {
  if (pageWidth <= 0) return spans;
  const marginWidth = pageWidth * 0.055;
  const left: PdfRawSpan[] = [];
  const right: PdfRawSpan[] = [];

  for (const span of spans) {
    if (!/^\d{1,5}$/.test(span.str.trim())) continue;
    if (span.x + span.width <= marginWidth) left.push(span);
    else if (span.x >= pageWidth - marginWidth) right.push(span);
  }

  const lineNumbers = new Set<PdfRawSpan>();
  for (const margin of [left, right]) {
    margin.sort((a, b) => b.y - a.y);
    let runStart = 0;
    for (let end = 1; end <= margin.length; end++) {
      const prev = margin[end - 1];
      const next = margin[end];
      if (next && next.y < prev.y && Number(next.str) === Number(prev.str) + 1) continue;
      // 只排除连续的页边编号，保留孤立数字和正文内的编号。
      if (end - runStart >= 4) {
        for (const span of margin.slice(runStart, end)) lineNumbers.add(span);
      }
      runStart = end;
    }
  }

  return lineNumbers.size ? spans.filter((span) => !lineNumbers.has(span)) : spans;
}

/**
 * 提取单页 PDF 的布局级可翻译段落：
 * 1. 先按全页 y 聚合成物理行（彻底杜绝单栏正文被沿中线劈词）
 * 2. 识别并整块保护表格区域（含表头、✓/✗ 对比表与数字表）
 * 3. 在排除表格后，精准判断页面是否为双栏布局
 * 4. 跳过数学公式、代码块、旋转水印与页眉页脚
 */
export function extractPdfLayoutBlocks(
  rawSpans: PdfRawSpan[],
  pageWidth: number,
  pageHeight: number,
  targetLang: TargetLanguage = 'zh-CN',
): PdfLayoutBlock[] {
  const visibleSpans = rawSpans.filter((span) => {
    if (span.isRotated) return false;
    const text = span.str.trim();
    if (!text) return false;
    const isTopMargin = pageHeight > 0 && span.y > pageHeight * 0.95;
    const isBottomMargin = pageHeight > 0 && span.y < pageHeight * 0.045;
    if ((isTopMargin || isBottomMargin) && text.length < 45) {
      return false;
    }
    return true;
  });
  const cleaned = withoutMarginLineNumbers(visibleSpans, pageWidth);

  if (cleaned.length === 0) return [];

  // 按字符数加权中位数计算正文字号，防止图表内大量刻度数字和短图例拉偏正文字号
  const medianHeight = computeWeightedMedian(
    cleaned.map((s) => ({ value: s.height, weight: Math.max(1, s.str.trim().length) })),
  );

  // 1. 先构建全页物理行
  const physicalRows = buildPhysicalRows(cleaned, pageWidth, pageHeight, medianHeight);
  if (physicalRows.length === 0) return [];

  // 2. 整张表格区域保护
  const tableRowIndices = markWholeTableRows(physicalRows, medianHeight);

  // 3. 在非表格行上判定是否为真正双栏论文
  const midX = pageWidth * 0.5;
  const nonTableRows = physicalRows.filter((_, idx) => !tableRowIndices.has(idx));

  let gutterRowCount = 0;
  let fullSpanningBodyRowCount = 0;

  for (const row of nonTableRows) {
    if (row.isMathOnly || row.isCodeLine) continue;
    if (row.hasCenterGutter) {
      gutterRowCount++;
    } else {
      const spansCenter =
        row.left < midX - pageWidth * 0.04 &&
        row.right > midX + pageWidth * 0.04 &&
        row.right - row.left > pageWidth * 0.52;
      // 排除顶部大字号标题，统计主体跨中线长正文行
      if (spansCenter && row.height < medianHeight * 1.25) {
        fullSpanningBodyRowCount++;
      }
    }
  }

  // 只有存在大量双栏中沟行，且主体跨中线长正文行极少时，才确认为双栏页
  const isTwoColumn =
    pageWidth > 0 &&
    gutterRowCount >= 5 &&
    gutterRowCount > fullSpanningBodyRowCount * 1.5;

  let rawBlocks: Array<Omit<PdfLayoutBlock, 'index'>> = [];

  if (isTwoColumn) {
    const leftLines: AnalyzedLine[] = [];
    const rightLines: AnalyzedLine[] = [];
    const topFullLines: AnalyzedLine[] = [];
    const bottomFullLines: AnalyzedLine[] = [];

    const firstGutterTop =
      nonTableRows.find((r) => r.hasCenterGutter)?.top ?? pageHeight;

    for (let i = 0; i < physicalRows.length; i++) {
      const row = physicalRows[i];
      if (tableRowIndices.has(i)) {
        // 用表格占位行截断左右栏段落合并，但自身不输出
        const barrier: AnalyzedLine = {
          text: '',
          left: row.left,
          right: row.right,
          top: row.top,
          bottom: row.bottom,
          pdfY: row.pdfY,
          height: row.height,
          isMathOnly: false,
          isTableRow: true,
          isCodeLine: false,
          isBold: false,
        };
        leftLines.push(barrier);
        rightLines.push(barrier);
        continue;
      }

      if (row.hasCenterGutter && row.segments.length === 2) {
        const l = analyzeSpansAsLine(row.segments[0].spans, pageHeight, medianHeight);
        const r = analyzeSpansAsLine(row.segments[1].spans, pageHeight, medianHeight);
        if (l) leftLines.push(l);
        if (r) rightLines.push(r);
      } else if (row.right <= midX + pageWidth * 0.02) {
        const l = analyzeSpansAsLine(row.spans, pageHeight, medianHeight);
        if (l) leftLines.push(l);
      } else if (row.left >= midX - pageWidth * 0.02) {
        const r = analyzeSpansAsLine(row.spans, pageHeight, medianHeight);
        if (r) rightLines.push(r);
      } else {
        const full = analyzeSpansAsLine(row.spans, pageHeight, medianHeight);
        if (full) {
          if (full.top <= firstGutterTop + medianHeight * 0.5) {
            topFullLines.push(full);
          } else {
            bottomFullLines.push(full);
          }
        }
      }
    }

    const leftValid = leftLines.filter((l) => !l.isTableRow);
    const rightValid = rightLines.filter((l) => !l.isTableRow);
    const leftMinX = leftValid.length > 0 ? Math.min(...leftValid.map((l) => l.left)) : 0;
    const leftMaxX = leftValid.length > 0 ? Math.max(...leftValid.map((l) => l.right)) : midX;
    const rightMinX = rightValid.length > 0 ? Math.min(...rightValid.map((l) => l.left)) : midX;
    const rightMaxX =
      rightValid.length > 0 ? Math.max(...rightValid.map((l) => l.right)) : pageWidth;

    rawBlocks = [
      ...clusterRegionLines(topFullLines, medianHeight, pageWidth * 0.08, pageWidth * 0.92, pageWidth),
      ...clusterRegionLines(leftLines, medianHeight, leftMinX, leftMaxX, pageWidth),
      ...clusterRegionLines(rightLines, medianHeight, rightMinX, rightMaxX, pageWidth),
      ...clusterRegionLines(bottomFullLines, medianHeight, pageWidth * 0.08, pageWidth * 0.92, pageWidth),
    ];
  } else {
    // 单栏页：保持每一物理行完整不劈词，仅将整张表格标为 barrier 跳过
    const singleColLines: AnalyzedLine[] = [];
    for (let i = 0; i < physicalRows.length; i++) {
      const row = physicalRows[i];
      const line = analyzeSpansAsLine(
        row.spans,
        pageHeight,
        medianHeight,
        tableRowIndices.has(i),
      );
      if (line) singleColLines.push(line);
    }

    const bodyLines = singleColLines.filter((l) => !l.isTableRow);
    const minX = bodyLines.length > 0 ? Math.min(...bodyLines.map((l) => l.left)) : 0;
    const maxX = bodyLines.length > 0 ? Math.max(...bodyLines.map((l) => l.right)) : pageWidth;
    rawBlocks = clusterRegionLines(singleColLines, medianHeight, minX, maxX, pageWidth);
  }

  const results: PdfLayoutBlock[] = [];
  let idx = 0;
  for (const block of rawBlocks) {
    if (!shouldTranslateText(block.text, targetLang)) continue;
    if (!block.isHeading && block.text.length < 8) continue;
    results.push({ ...block, index: idx++ });
  }

  return results;
}

export {
  findCrossPageLink,
  joinCrossPageText,
  planPageSources,
  splitTrailingFragment,
  type CrossPageLink,
  type PdfBlockSourcePlan,
} from '@/lib/pdf/cross-page';

export interface InPlaceTypographyResult {
  fontPx: number;
  lineHeight: number;
  overflowing: boolean;
}

export function computeInPlaceBaseTypography(
  pdfFontSize: number,
  scale: number,
  fontScale: number,
  isHeading: boolean,
): { baseFontPx: number; defaultLineHeight: number } {
  return {
    baseFontPx: Math.max(8.5, pdfFontSize * scale * (isHeading ? 1.0 : 0.98) * fontScale),
    defaultLineHeight: isHeading ? 1.28 : 1.44,
  };
}

export function fitInPlaceTypography(params: {
  baseFontPx: number;
  defaultLineHeight: number;
  isHeading: boolean;
  maxAllowedHeight: number;
  measureHeight: (fontPx: number, lineHeight: number) => number;
}): InPlaceTypographyResult {
  let currentPx = params.baseFontPx;
  let currentLh = params.defaultLineHeight;
  const minPx = Math.max(8.0, params.baseFontPx * 0.72);
  const minLh = params.isHeading ? 1.15 : 1.18;

  let naturalH = params.measureHeight(currentPx, currentLh);

  if (naturalH > params.maxAllowedHeight && currentLh > 1.28) {
    currentLh = 1.28;
    naturalH = params.measureHeight(currentPx, currentLh);
  }

  let guard = 0;
  while (naturalH > params.maxAllowedHeight && currentPx > minPx && guard < 12) {
    guard++;
    currentPx = Math.max(minPx, currentPx * 0.93);
    currentLh = Math.max(minLh, Number((currentLh - 0.03).toFixed(2)));
    naturalH = params.measureHeight(currentPx, currentLh);
  }

  return {
    fontPx: currentPx,
    lineHeight: currentLh,
    overflowing: naturalH > params.maxAllowedHeight + 1,
  };
}
