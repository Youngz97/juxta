import { useLayoutEffect, useRef, useState } from 'react';
import { getUiLocale } from '@/lib/i18n';
import {
  computeInPlaceBaseTypography,
  fitInPlaceTypography,
  type PdfLayoutBlock,
} from '@/lib/pdf/layout';

export type PdfViewMode = 'dual' | 'translated-only' | 'reflow';

export interface PdfBlockTranslation {
  id: number;
  block: PdfLayoutBlock;
  /** Source text actually sent to translation (includes incoming carry or omits outgoing carry). */
  sourceText: string;
  /** Sentence fragment carried in from the bottom of the previous page. */
  carriedIn?: string;
  /** Sentence fragment moved out to the top of the next page. */
  carriedOut?: string;
  translated: string;
  status: 'pending' | 'streaming' | 'done' | 'error';
  error?: string;
}

export interface PageTranslationRecord {
  pageNumber: number;
  status: 'idle' | 'extracting' | 'translating' | 'done' | 'empty' | 'error';
  items: PdfBlockTranslation[];
  error?: string;
  scopeKey: string;
}

interface PdfTranslatedBlockProps {
  item: PdfBlockTranslation;
  scale: number;
  fontScale: number;
  highlighted: boolean;
  onHoverChange: (id: number | null) => void;
  onRetry: (item: PdfBlockTranslation) => void;
}

/**
 * In-place adaptive translated overlay block:
 * - Remains transparent before streaming starts so the original PDF text stays readable.
 * - Renders translated text over a clean white backing inside the original bounding box.
 * - Shrinks font size / line height only when measured natural height genuinely overflows.
 */
export function PdfTranslatedBlock({
  item,
  scale,
  fontScale,
  highlighted,
  onHoverChange,
  onRetry,
}: PdfTranslatedBlockProps) {
  const isZh = getUiLocale() === 'zh-CN';
  const boxRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const [peekingOriginal, setPeekingOriginal] = useState(false);
  const [copied, setCopied] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  const { bbox, fontSize, isHeading, textAlign } = item.block;
  const boxLeft = bbox.left * scale;
  const boxTop = bbox.top * scale;
  const boxWidth = bbox.width * scale;
  const boxHeight = bbox.height * scale;

  const { baseFontPx, defaultLineHeight } = computeInPlaceBaseTypography(
    fontSize,
    scale,
    fontScale,
    isHeading,
  );
  const [fittedFontPx, setFittedFontPx] = useState(baseFontPx);
  const [fittedLineHeight, setFittedLineHeight] = useState(defaultLineHeight);

  const hasTranslationText =
    (item.status === 'streaming' || item.status === 'done') && item.translated.length > 0;

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || !hasTranslationText) {
      setFittedFontPx(baseFontPx);
      setFittedLineHeight(defaultLineHeight);
      setOverflowing(false);
      return;
    }

    const prevMaxHeight = el.style.maxHeight;
    const prevHeight = el.style.height;
    el.style.maxHeight = 'none';
    el.style.height = 'auto';

    const fitted = fitInPlaceTypography({
      baseFontPx,
      defaultLineHeight,
      isHeading,
      maxAllowedHeight: boxHeight + 3,
      measureHeight(px, lh) {
        el.style.fontSize = `${px}px`;
        el.style.lineHeight = String(lh);
        return Math.max(el.scrollHeight, el.getBoundingClientRect().height);
      },
    });

    el.style.maxHeight = prevMaxHeight;
    el.style.height = prevHeight;

    setFittedFontPx(fitted.fontPx);
    setFittedLineHeight(fitted.lineHeight);
    setOverflowing(fitted.overflowing);
  }, [
    item.translated,
    hasTranslationText,
    baseFontPx,
    defaultLineHeight,
    boxHeight,
    boxWidth,
    isHeading,
  ]);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(item.translated || item.block.text).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  if (item.carriedOut && !item.sourceText.trim()) {
    return (
      <div
        onMouseEnter={() => onHoverChange(item.id)}
        onMouseLeave={() => onHoverChange(null)}
        style={{ left: boxLeft, top: boxTop, width: boxWidth, height: boxHeight }}
        title={
          isZh
            ? '这句话跨页了：和下一页开头合在一起翻译，译文在下一页开头'
            : 'Cross-page sentence: merged and translated at the top of the next page'
        }
        className={`absolute rounded-xs ${highlighted ? 'ring-1 ring-blue-400/70' : ''}`}
      >
        <span className="absolute right-0 bottom-0 z-20 rounded-xs bg-blue-50/95 px-1 text-[10px] leading-4 whitespace-nowrap text-blue-700 ring-1 ring-blue-200">
          {isZh ? '本句跨页，译文见下页开头 ↓' : 'Continued on next page ↓'}
        </span>
      </div>
    );
  }

  if (item.status === 'pending' && !hasTranslationText) {
    return (
      <div
        onMouseEnter={() => onHoverChange(item.id)}
        onMouseLeave={() => onHoverChange(null)}
        style={{
          left: boxLeft,
          top: boxTop,
          width: boxWidth,
          height: boxHeight,
        }}
        className={`absolute rounded-xs transition ${
          highlighted
            ? 'bg-blue-500/8 ring-1 ring-blue-400/70'
            : 'bg-blue-50/20 ring-1 ring-blue-200/40'
        }`}
      />
    );
  }

  if (item.status === 'error') {
    return (
      <button
        type="button"
        onMouseEnter={() => onHoverChange(item.id)}
        onMouseLeave={() => onHoverChange(null)}
        onClick={(e) => {
          e.stopPropagation();
          onRetry(item);
        }}
        style={{
          left: boxLeft,
          top: boxTop,
          width: boxWidth,
          minHeight: Math.min(boxHeight, 24),
        }}
        title={item.error || (isZh ? '点击重试此段' : 'Click to retry')}
        className="absolute z-20 cursor-pointer rounded border border-red-300 bg-red-50/95 px-1.5 py-0.5 text-left text-[11px] text-red-700 shadow-xs hover:bg-red-100"
      >
        {isZh ? '翻译失败（点此重试）' : 'Failed (click to retry)'}
      </button>
    );
  }

  return (
    <div
      ref={boxRef}
      onMouseEnter={() => onHoverChange(item.id)}
      onMouseLeave={() => {
        onHoverChange(null);
        setPeekingOriginal(false);
      }}
      style={{
        left: boxLeft - 1,
        top: boxTop - 1,
        width: boxWidth + 2,
        minHeight: boxHeight + 3,
        height: highlighted && overflowing ? 'auto' : boxHeight + 3,
      }}
      className={`group absolute box-border rounded-[2px] transition-shadow ${
        peekingOriginal ? 'bg-white/10' : 'bg-white'
      } ${highlighted ? 'z-30 shadow-md ring-1.5 ring-blue-500/80' : 'z-10'}`}
    >
      {highlighted && (
        <div className="jx-pdf-no-print absolute -top-6 right-0 z-40 flex items-center gap-1 rounded-md border border-slate-200 bg-white/95 px-1.5 py-0.5 text-[10px] shadow-sm backdrop-blur-xs">
          <button
            type="button"
            onMouseDown={() => setPeekingOriginal(true)}
            onMouseUp={() => setPeekingOriginal(false)}
            onMouseLeave={() => setPeekingOriginal(false)}
            className="cursor-pointer rounded px-1 py-0.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            title={isZh ? '按住透视原版页面' : 'Hold to peek original PDF'}
          >
            {isZh ? '按住看原文' : 'Hold: Original'}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="cursor-pointer rounded px-1 py-0.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            {copied ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRetry(item);
            }}
            className="cursor-pointer rounded px-1 py-0.5 text-slate-600 hover:bg-slate-100 hover:text-blue-600"
          >
            {isZh ? '重翻' : 'Retry'}
          </button>
        </div>
      )}

      <div
        ref={textRef}
        style={{
          fontSize: `${fittedFontPx}px`,
          lineHeight: fittedLineHeight,
          textAlign,
          maxHeight: highlighted && overflowing ? 'none' : boxHeight + 3,
          opacity: peekingOriginal ? 0.08 : 1,
          fontFamily:
            'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif',
        }}
        className={`w-full px-0.5 break-words text-slate-900 select-text ${
          isHeading ? 'font-bold tracking-tight' : 'font-normal'
        } ${highlighted && overflowing ? 'overflow-visible bg-white pb-1' : 'overflow-hidden'}`}
      >
        {item.carriedIn && (
          <span
            className="mr-0.5 text-[0.8em] text-slate-400"
            title={
              isZh
                ? `本段开头接上一页：${item.carriedIn}`
                : `Continued from previous page: ${item.carriedIn}`
            }
          >
            {isZh ? '（接上页）' : '(cont.) '}
          </span>
        )}
        {item.translated}
        {item.status === 'streaming' && (
          <span className="ml-0.5 inline-block h-[0.85em] w-[3px] animate-pulse rounded-xs bg-blue-500 align-middle" />
        )}
        {item.carriedOut && item.status === 'done' && (
          <span
            className="ml-0.5 text-[0.8em] text-slate-400"
            title={
              isZh
                ? `最后半句挪到下一页一起翻译：${item.carriedOut}`
                : `Trailing fragment moved to next page: ${item.carriedOut}`
            }
          >
            {isZh ? '（续下页）' : ' (→ next)'}
          </span>
        )}
      </div>
    </div>
  );
}
