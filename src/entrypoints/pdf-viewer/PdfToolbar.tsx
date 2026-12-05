import { useEffect, useRef, useState } from 'react';
import { getUiLocale, t } from '@/lib/i18n';
import type { PdfExportMode } from '@/lib/pdf/export';
import { FREE_ENGINES, TARGET_LANGUAGES } from '@/lib/settings/defaults';
import {
  formatProfileOptionLabel,
  getReadyProfiles,
  getSelectedEngineOptionValue,
  toFreeEngineOptionValue,
  toProfileOptionValue,
} from '@/lib/translation/engine';
import type { TargetLanguage, UserSettings } from '@/types';
import type { PdfViewMode } from './PdfPageView';

export type PdfExportKind = PdfExportMode | 'print';

interface PdfToolbarProps {
  docTitle: string;
  arxivHtmlUrl: string | null;
  numPages: number;
  currentPage: number;
  viewMode: PdfViewMode;
  scale: number;
  fontScale: number;
  settings: UserSettings | null;
  pagesToTranslate: number;
  exportBusy: boolean;
  onScrollToPage: (pageNumber: number) => void;
  onViewModeChange: (mode: PdfViewMode) => void;
  onScaleStep: (delta: number) => void;
  onFitScale: () => void;
  onFontScaleStep: (delta: number) => void;
  onResetFontScale: () => void;
  onEngineOptionChange: (optionValue: string) => void;
  onTargetLangChange: (targetLang: TargetLanguage) => void;
  onStartExport: (kind: PdfExportKind) => void;
  onOpenLocalPicker: () => void;
}

export function PdfToolbar({
  docTitle,
  arxivHtmlUrl,
  numPages,
  currentPage,
  viewMode,
  scale,
  fontScale,
  settings,
  pagesToTranslate,
  exportBusy,
  onScrollToPage,
  onViewModeChange,
  onScaleStep,
  onFitScale,
  onFontScaleStep,
  onResetFontScale,
  onEngineOptionChange,
  onTargetLangChange,
  onStartExport,
  onOpenLocalPicker,
}: PdfToolbarProps) {
  const isZh = getUiLocale() === 'zh-CN';
  const readyProfiles = settings ? getReadyProfiles(settings) : [];
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!exportMenuRef.current?.contains(e.target as Node)) setExportMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [exportMenuOpen]);

  const printLabel =
    viewMode === 'dual'
      ? isZh
        ? '双语对照 PDF（左原文、右译文）'
        : 'Bilingual PDF (side-by-side)'
      : viewMode === 'translated-only'
        ? isZh
          ? '译文 PDF（保留原排版）'
          : 'Translated PDF (original layout)'
        : isZh
          ? '双语精读 PDF（单栏）'
          : 'Reflow Bilingual PDF (single-column)';

  const viewTabs: Array<{ id: PdfViewMode; label: string }> = isZh
    ? [
        { id: 'dual', label: '原位双页' },
        { id: 'translated-only', label: '仅译文页' },
        { id: 'reflow', label: '单栏精读' },
      ]
    : [
        { id: 'dual', label: 'Side-by-Side' },
        { id: 'translated-only', label: 'Translated' },
        { id: 'reflow', label: 'Reflow' },
      ];

  return (
    <header className="jx-pdf-no-print z-40 flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-white px-4 py-2 shadow-2xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-xs font-bold text-white">
          JX
        </div>
        <span className="max-w-52 truncate text-sm font-bold text-slate-900">{docTitle}</span>
        {arxivHtmlUrl && (
          <a
            href={arxivHtmlUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
          >
            arXiv HTML ↗
          </a>
        )}
      </div>

      {numPages > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 px-1 py-0.5 text-xs">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => onScrollToPage(currentPage - 1)}
              className="cursor-pointer rounded px-2 py-0.5 text-slate-600 hover:bg-white disabled:opacity-40"
            >
              ‹
            </button>
            <span className="px-2 font-medium text-slate-700">
              {currentPage} / {numPages}
            </span>
            <button
              type="button"
              disabled={currentPage >= numPages}
              onClick={() => onScrollToPage(currentPage + 1)}
              className="cursor-pointer rounded px-2 py-0.5 text-slate-600 hover:bg-white disabled:opacity-40"
            >
              ›
            </button>
          </div>

          <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
            {viewTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onViewModeChange(tab.id)}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                  viewMode === tab.id
                    ? 'bg-white text-blue-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {viewMode !== 'reflow' && (
            <>
              <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 px-1 py-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => onScaleStep(-0.1)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-slate-600 hover:bg-white"
                  title={isZh ? '缩小页面' : 'Zoom out'}
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={onFitScale}
                  className="w-11 cursor-pointer text-center font-medium text-slate-700 hover:text-blue-600"
                  title={isZh ? '点击自动适应窗口宽度' : 'Fit to window width'}
                >
                  {Math.round(scale * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => onScaleStep(0.1)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-slate-600 hover:bg-white"
                  title={isZh ? '放大页面' : 'Zoom in'}
                >
                  +
                </button>
              </div>

              <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 px-1 py-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => onFontScaleStep(-0.08)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-slate-600 hover:bg-white"
                  title={isZh ? '缩小译文字号' : 'Smaller translated text'}
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={onResetFontScale}
                  className="cursor-pointer px-1 text-[11px] text-slate-500 hover:text-blue-600"
                  title={isZh ? '重置译文字号' : 'Reset translated font size'}
                >
                  {Math.round(fontScale * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => onFontScaleStep(0.08)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-slate-600 hover:bg-white"
                  title={isZh ? '放大译文字号' : 'Larger translated text'}
                >
                  A+
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {settings && (
        <div className="flex items-center gap-2">
          <select
            value={getSelectedEngineOptionValue(settings)}
            onChange={(e) => onEngineOptionChange(e.target.value)}
            className="max-w-44 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800 outline-none focus:border-blue-500"
            title={isZh ? '切换翻译引擎（免费机翻 / 大模型）' : 'Switch translation engine'}
          >
            <optgroup label={isZh ? '免费机器翻译（免 Key）' : 'Free Translation (No Key)'}>
              {FREE_ENGINES.map((item) => (
                <option key={item.value} value={toFreeEngineOptionValue(item.value)}>
                  {item.label}
                  {isZh ? '（免费）' : ' (Free)'}
                </option>
              ))}
            </optgroup>
            {readyProfiles.length > 0 && (
              <optgroup label={isZh ? '大模型（BYOK / 网关）' : 'LLM Providers (BYOK)'}>
                {readyProfiles.map((p) => (
                  <option key={p.id} value={toProfileOptionValue(p.id)}>
                    {formatProfileOptionLabel(p, readyProfiles)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <select
            value={settings.targetLang}
            onChange={(e) => onTargetLangChange(e.target.value as TargetLanguage)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800 outline-none focus:border-blue-500"
            title={t('popup.targetLang')}
          >
            {TARGET_LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>

          {numPages > 0 && (
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                disabled={exportBusy}
                onClick={() => setExportMenuOpen((v) => !v)}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
                title={isZh ? '导出双语 Markdown 或 PDF' : 'Export Markdown or PDF'}
              >
                {isZh ? '导出 ▾' : 'Export ▾'}
              </button>
              {exportMenuOpen && (
                <div className="absolute top-full right-0 z-50 mt-1 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                  {(
                    [
                      {
                        kind: 'bilingual',
                        label: isZh
                          ? '双语 Markdown（原文 + 译文）'
                          : 'Bilingual Markdown (Source + Target)',
                      },
                      {
                        kind: 'translated',
                        label: isZh ? '纯译文 Markdown' : 'Translated Markdown Only',
                      },
                      {
                        kind: 'print',
                        label: isZh ? `打印 / 另存为${printLabel}` : `Print / Save ${printLabel}`,
                      },
                    ] as Array<{ kind: PdfExportKind; label: string }>
                  ).map((option) => (
                    <button
                      key={option.kind}
                      type="button"
                      data-export-kind={option.kind}
                      onClick={() => {
                        setExportMenuOpen(false);
                        onStartExport(option.kind);
                      }}
                      className="block w-full cursor-pointer rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
                    >
                      {option.label}
                    </button>
                  ))}
                  <p className="px-2.5 pt-1 pb-0.5 text-[11px] leading-snug text-slate-400">
                    {pagesToTranslate > 0
                      ? isZh
                        ? `导出全文：会先翻译剩余 ${pagesToTranslate} 页；跨页句子已合并`
                        : `Translates remaining ${pagesToTranslate} pages first; cross-page sentences are merged`
                      : isZh
                        ? '全文已翻译，可直接导出；跨页句子已合并'
                        : 'All pages translated and cross-page sentences merged'}
                  </p>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onOpenLocalPicker}
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {isZh ? '本地 PDF' : 'Open PDF'}
          </button>
          <button
            type="button"
            onClick={() => chrome.runtime.openOptionsPage()}
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {t('common.settings')}
          </button>
        </div>
      )}
    </header>
  );
}
