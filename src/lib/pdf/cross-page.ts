import { CAPTION_PREFIX, computeWeightedMedian, type PdfLayoutBlock } from '@/lib/pdf/layout';

export interface CrossPageLink {
  prevIndex: number;
  nextIndex: number;
  prevKeep: string;
  carried: string;
  mergedNext: string;
}

export interface PdfBlockSourcePlan {
  sourceText: string;
  carriedIn?: string;
  carriedOut?: string;
}

const CROSS_PAGE_MAX_SKIP = 4;
const SENTENCE_END_REGEX = /[.!?。！？:：]["'”’)\]]*$/;
const TRAILING_FOOTNOTE_MARK_REGEX = /([.!?。！？]["'”’)\]]*)\s*\d{1,2}$/;
const CONTINUATION_START_REGEX = /^[a-z,;)\]]/;
const UNFINISHED_TAIL_REGEX =
  /(?:[,;–—(]|\b(?:a|an|the|of|to|in|on|for|with|by|and|or|nor|but|as|at|from|that|than|is|are|was|were|be|been|via|into|onto|between|among|its|their|our|this|these|those|which|where|when|whose|such|both|either|neither))$/i;
const CROSS_PAGE_HYPHEN_REGEX = /[A-Za-z]{2,}-$/;
const SENTENCE_BOUNDARY_REGEX = /([.!?。！？]["'”’)\]]?)\s+(?=[A-Z0-9"“'‘(\[])/g;
const ABBREVIATION_TAIL_REGEX =
  /(?:\b(?:e\.g|i\.e|etc|vs|cf|al|Mr|Mrs|Ms|Dr|Prof|No|Fig|Figs|Eq|Eqs|Sec|Ch|Vol|pp|approx|resp)\.)$/i;
const RUN_IN_HEADING_REGEX =
  /^[A-Z][\w’'-]*(?:\s+(?:[A-Z][\w’'-]*|of|and|or|for|the|with|vs\.?|in|on|to|a|an)){0,7}[.:]\s/;
const FOOTNOTE_PREFIX_REGEX = /^(?:\d{1,2}|[∗*†‡§¶])\s?[A-Z]/;

function blockRight(block: PdfLayoutBlock): number {
  return block.bbox.left + block.bbox.width;
}

function getBodyFontSize(blocks: PdfLayoutBlock[]): number {
  return computeWeightedMedian(
    blocks
      .filter((b) => !b.isHeading)
      .map((b) => ({ value: b.fontSize, weight: b.text.length })),
  );
}

function isAuxiliaryBlock(block: PdfLayoutBlock, bodyFontSize: number): boolean {
  const text = block.text.trim();
  if (CAPTION_PREFIX.test(text)) return true;
  if (!block.isHeading && block.fontSize < bodyFontSize * 0.94) return true;
  return FOOTNOTE_PREFIX_REGEX.test(text) && block.fontSize < bodyFontSize * 0.98;
}

function getReadingOrder(blocks: PdfLayoutBlock[], bodyFontSize: number): number[] {
  const main = blocks
    .map((block, index) => ({ block, index }))
    .filter(({ block }) => !isAuxiliaryBlock(block, bodyFontSize));
  if (main.length === 0) return [];

  const minLeft = Math.min(...main.map(({ block }) => block.bbox.left));
  const maxRight = Math.max(...main.map(({ block }) => blockRight(block)));
  const mid = (minLeft + maxRight) / 2;
  const isLeftCol = (b: PdfLayoutBlock) => blockRight(b) <= mid + 2;
  const isRightCol = (b: PdfLayoutBlock) => b.bbox.left >= mid - 2;

  const charsIn = (pred: (b: PdfLayoutBlock) => boolean) =>
    main.reduce((sum, { block }) => sum + (pred(block) ? block.text.length : 0), 0);
  const twoColumn = charsIn(isLeftCol) >= 300 && charsIn(isRightCol) >= 300;

  const column = (b: PdfLayoutBlock) => (twoColumn && isRightCol(b) ? 1 : 0);
  return main
    .filter(
      ({ block }) =>
        !twoColumn || isLeftCol(block) || isRightCol(block) || block.lineRects.length > 1,
    )
    .sort((a, b) => column(a.block) - column(b.block) || a.block.bbox.top - b.block.bbox.top)
    .map(({ index }) => index);
}

function findTailBodyBlock(blocks: PdfLayoutBlock[]): number {
  const order = getReadingOrder(blocks, getBodyFontSize(blocks));
  const index = order.at(-1);
  if (index === undefined) return -1;
  const block = blocks[index];
  if (block.isHeading || block.text.trim().length < 30) return -1;

  const lastLine = block.lineRects.at(-1);
  if (lastLine) {
    const slack = Math.max(block.bbox.width * 0.15, block.fontSize * 3);
    if (lastLine.left + lastLine.width < blockRight(block) - slack) return -1;
  }
  return index;
}

function findHeadBodyBlock(blocks: PdfLayoutBlock[]): number {
  const order = getReadingOrder(blocks, getBodyFontSize(blocks));
  let fallback = -1;
  for (let k = 0; k < order.length && k <= CROSS_PAGE_MAX_SKIP; k++) {
    const block = blocks[order[k]];
    if (block.isHeading) break;
    const text = block.text.trim();
    if (CONTINUATION_START_REGEX.test(text)) return order[k];
    if (text.length < 80 && !SENTENCE_END_REGEX.test(text)) continue;
    if (text.length < 120 && SENTENCE_END_REGEX.test(text)) {
      if (fallback < 0) fallback = order[k];
      continue;
    }
    return order[k];
  }
  return fallback;
}

export function splitTrailingFragment(text: string): { keep: string; fragment: string } {
  const trimmed = text.trim();
  let cut = 0;
  let match: RegExpExecArray | null;
  SENTENCE_BOUNDARY_REGEX.lastIndex = 0;
  while ((match = SENTENCE_BOUNDARY_REGEX.exec(trimmed)) !== null) {
    const end = match.index + match[1].length;
    if (ABBREVIATION_TAIL_REGEX.test(trimmed.slice(0, end))) continue;
    cut = end;
  }
  return { keep: trimmed.slice(0, cut).trim(), fragment: trimmed.slice(cut).trim() };
}

export function joinCrossPageText(fragment: string, next: string): string {
  const head = next.trimStart();
  if (CROSS_PAGE_HYPHEN_REGEX.test(fragment) && /^[a-z]{2,}/.test(head)) {
    return `${fragment.slice(0, -1)}${head}`;
  }
  return `${fragment} ${head}`;
}

export function findCrossPageLink(
  prevBlocks: PdfLayoutBlock[],
  nextBlocks: PdfLayoutBlock[],
): CrossPageLink | null {
  const prevIndex = findTailBodyBlock(prevBlocks);
  const nextIndex = findHeadBodyBlock(nextBlocks);
  if (prevIndex < 0 || nextIndex < 0) return null;

  const prevText = prevBlocks[prevIndex].text.trim();
  const nextBlock = nextBlocks[nextIndex];
  const nextText = nextBlock.text.trim();
  if (TRAILING_FOOTNOTE_MARK_REGEX.test(prevText)) return null;

  const hyphenJoin = CROSS_PAGE_HYPHEN_REGEX.test(prevText) && /^[a-z]{2,}/.test(nextText);
  const prevEndsSentence = SENTENCE_END_REGEX.test(prevText);
  let continues = hyphenJoin || (!prevEndsSentence && CONTINUATION_START_REGEX.test(nextText));
  if (!continues && !prevEndsSentence && UNFINISHED_TAIL_REGEX.test(prevText)) {
    const firstLine = nextBlock.lineRects[0];
    const indented = firstLine && firstLine.left > nextBlock.bbox.left + nextBlock.fontSize * 0.8;
    continues = !indented && !RUN_IN_HEADING_REGEX.test(nextText);
  }
  if (!continues) return null;

  const { keep, fragment } = splitTrailingFragment(prevText);
  if (!/[A-Za-z]{2,}/.test(fragment)) return null;
  if (!keep && findHeadBodyBlock(prevBlocks) === prevIndex) return null;

  return {
    prevIndex,
    nextIndex,
    prevKeep: keep,
    carried: fragment,
    mergedNext: joinCrossPageText(fragment, nextText),
  };
}

export function planPageSources(
  blocks: PdfLayoutBlock[],
  incoming: CrossPageLink | null,
  outgoing: CrossPageLink | null,
): PdfBlockSourcePlan[] {
  const plans: PdfBlockSourcePlan[] = blocks.map((b) => ({ sourceText: b.text }));
  if (outgoing && plans[outgoing.prevIndex]) {
    plans[outgoing.prevIndex] = {
      sourceText: outgoing.prevKeep,
      carriedOut: outgoing.carried,
    };
  }
  if (incoming && plans[incoming.nextIndex]) {
    const plan = plans[incoming.nextIndex];
    plans[incoming.nextIndex] = {
      ...plan,
      sourceText: joinCrossPageText(incoming.carried, plan.sourceText),
      carriedIn: incoming.carried,
    };
  }
  return plans;
}
