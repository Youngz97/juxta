import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { AbortedError, downloadTextFile } from '@/lib/http';
import { getUiLocale, t } from '@/lib/i18n';
import { parseHttpUrl } from '@/lib/llm/transport';
import { exportPdfToMarkdown, getPdfExportFileName, type PdfExportMode } from '@/lib/pdf/export';
import {
  extractPdfLayoutBlocks,
  findCrossPageLink,
  planPageSources,
  type PdfLayoutBlock,
  type PdfRawSpan,
} from '@/lib/pdf/layout';
import { derivePdfTitle, fetchSafeRemotePdf, getArxivHtmlUrl } from '@/lib/pdf/url';
import { getSettings, onSettingsChanged, updateSettings } from '@/lib/settings/storage';
import { createStreamClient, type StreamClient } from '@/lib/stream-client';
import {
  getEngineLabel,
  getEngineScopeKey,
  resolveEngine,
  resolveEngineSelectionPatch,
} from '@/lib/translation/engine';
import { getGlossaryFingerprint } from '@/lib/translation/glossary';
import type { BatchItemInput, TargetLanguage, TranslationContext, UserSettings } from '@/types';
import {
  PdfPageView,
  type PageTranslationRecord,
  type PdfBlockTranslation,
  type PdfViewMode,
} from './PdfPageView';
import { PdfToolbar, type PdfExportKind } from './PdfToolbar';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_BATCH_MAX_ITEMS = 5;
const PDF_BATCH_MAX_CHARS = 1500;
const PDF_CONTEXT_MAX_CHARS = 300;
const EXPORT_TRANSLATE_CONCURRENCY = 3;
const PRINT_RENDER_CONCURRENCY = 4;
/** Cap remote/local PDF byte size at 150 MB to prevent multi-GB renderer OOM. */
const MAX_PDF_BYTES = 150 * 1024 * 1024;

interface ExportJob {
  kind: PdfExportKind;
  phase: 'translating' | 'rendering' | 'printing';
  scopeKey: string;
}

type PdfTextContent = Awaited<ReturnType<pdfjsLib.PDFPageProxy['getTextContent']>>;

function toRawSpans(textContent: PdfTextContent): PdfRawSpan[] {
  const stylesMap = (textContent.styles ?? {}) as Record<string, { fontFamily?: string }>;
  const rawSpans: PdfRawSpan[] = [];
  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const tr = item.transform;
    rawSpans.push({
      str: item.str,
      x: tr[4],
      y: tr[5],
      width: item.width || 0,
      height: Math.abs(item.height || Math.hypot(tr[2], tr[3]) || 10),
      fontName: item.fontName,
      fontFamily: stylesMap[item.fontName]?.fontFamily ?? '',
      isRotated: Math.abs(tr[1]) > Math.abs(tr[0]) * 0.45,
    });
  }
  return rawSpans;
}

function tailText(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed ? trimmed.slice(-PDF_CONTEXT_MAX_CHARS) : undefined;
}

function getInitialSrcFromQuery(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get('src')?.trim() ?? '';
}

function computeFitScale(pageWidth: number, mode: PdfViewMode): number {
  const safeWidth = Math.max(72, pageWidth);
  const availW = Math.max(640, window.innerWidth - 64);
  if (mode === 'dual') {
    const raw = (availW - 24) / (safeWidth * 2);
    return Number(Math.max(0.2, Math.min(1.35, raw)).toFixed(2));
  }
  const raw = Math.min(availW * 0.86, 980) / safeWidth;
  return Number(Math.max(0.2, Math.min(1.65, raw)).toFixed(2));
}

async function readResponseBytesBounded(response: Response, isZh: boolean): Promise<ArrayBuffer> {
  const declaredLen = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_PDF_BYTES) {
    throw new Error(
      isZh
        ? 'PDF 文件超过 150 MB 安全上限，请拆分后打开'
        : 'PDF file exceeds the 150 MB size limit',
    );
  }
  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > MAX_PDF_BYTES) {
      throw new Error(
        isZh
          ? 'PDF 文件超过 150 MB 安全上限，请拆分后打开'
          : 'PDF file exceeds the 150 MB size limit',
      );
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_PDF_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(
          isZh
            ? 'PDF 文件超过 150 MB 安全上限，请拆分后打开'
            : 'PDF file exceeds the 150 MB size limit',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

export default function App() {
  const isZh = getUiLocale() === 'zh-CN';
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string>(() => getInitialSrcFromQuery());
  const [urlInput, setUrlInput] = useState<string>(() => getInitialSrcFromQuery());
  const [docTitle, setDocTitle] = useState<string>('Juxta PDF');
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState(595);
  const [basePageHeight, setBasePageHeight] = useState(842);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<PdfViewMode>('dual');
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.0);
  const [fontScale, setFontScale] = useState(1.0);
  const [dragging, setDragging] = useState(false);

  const [pageRecords, setPageRecords] = useState<Record<number, PageTranslationRecord>>({});
  const [exportJob, setExportJob] = useState<ExportJob | null>(null);
  const [renderTick, setRenderTick] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const streamClientRef = useRef<StreamClient | null>(null);
  const inFlightPagesRef = useRef<Set<string>>(new Set());
  const nextItemIdRef = useRef(1);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const exportRunRef = useRef(0);
  const renderedPagesRef = useRef<Set<number>>(new Set());
  const blocksCacheRef = useRef(
    new WeakMap<pdfjsLib.PDFDocumentProxy, Map<string, Promise<PdfLayoutBlock[]>>>(),
  );

  const pageRecordsRef = useRef(pageRecords);
  pageRecordsRef.current = pageRecords;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const pdfDocRef = useRef(pdfDoc);
  pdfDocRef.current = pdfDoc;
  const docTitleRef = useRef(docTitle);
  docTitleRef.current = docTitle;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const docGenRef = useRef(0);

  const getStreamClient = (): StreamClient => {
    if (!streamClientRef.current) {
      streamClientRef.current = createStreamClient();
    }
    return streamClientRef.current;
  };

  useEffect(() => {
    document.documentElement.lang = getUiLocale();
    document.title = t('pdf.pageTitle');
    getSettings().then(setSettings);
    return onSettingsChanged(setSettings);
  }, []);

  const resolvedEngine = useMemo(() => (settings ? resolveEngine(settings) : null), [settings]);

  const scopeKey = useMemo(() => {
    if (!settings || !resolvedEngine) return '';
    const gfp = getGlossaryFingerprint(settings.glossary);
    return `${getEngineScopeKey(resolvedEngine, gfp)}:${settings.targetLang}`;
  }, [settings, resolvedEngine]);

  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  const arxivHtmlUrl = useMemo(() => getArxivHtmlUrl(sourceUrl), [sourceUrl]);

  const cancelAllRequests = useCallback(() => {
    streamClientRef.current?.cancelAll();
    inFlightPagesRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      streamClientRef.current?.dispose();
      streamClientRef.current = null;
      inFlightPagesRef.current.clear();
      const task = loadingTaskRef.current;
      loadingTaskRef.current = null;
      if (task) {
        void task.destroy().catch(() => {});
      } else {
        void pdfDocRef.current?.loadingTask.destroy().catch(() => {});
      }
    };
  }, []);

  const sendBatch = useCallback(
    async (
      pageNumber: number,
      batchItems: BatchItemInput[],
      targetLang: TargetLanguage,
      currentScope: string,
      docGen: number,
      context?: TranslationContext,
      bypassCache = false,
    ): Promise<void> => {
      const isStale = () => currentScope !== scopeKeyRef.current || docGen !== docGenRef.current;
      if (isStale() || batchItems.length === 0) return;

      const idSet = new Set(batchItems.map((i) => i.id));
      try {
        await getStreamClient().translateBatch({
          items: batchItems,
          targetLang,
          scene: 'pdf',
          context,
          bypassCache: bypassCache || undefined,
          onItemUpdate(update) {
            if (isStale()) return;
            setPageRecords((prev) => {
              const rec = prev[pageNumber];
              if (!rec || rec.scopeKey !== currentScope) return prev;
              const items = rec.items.map((item) =>
                item.id === update.id
                  ? {
                      ...item,
                      translated: update.text,
                      status: update.done ? ('done' as const) : ('streaming' as const),
                      error: undefined,
                    }
                  : item,
              );
              return { ...prev, [pageNumber]: { ...rec, items } };
            });
          },
        });

        if (isStale()) return;
        setPageRecords((prev) => {
          const rec = prev[pageNumber];
          if (!rec || rec.scopeKey !== currentScope) return prev;
          const items = rec.items.map((item) => {
            if (!idSet.has(item.id) || item.status === 'done') return item;
            if (item.translated) return { ...item, status: 'done' as const };
            return {
              ...item,
              status: 'error' as const,
              error: isZh ? '未收到译文' : 'No translation received',
            };
          });
          const allDone = items.every((i) => i.status === 'done' || i.status === 'error');
          return {
            ...prev,
            [pageNumber]: { ...rec, items, status: allDone ? 'done' : 'translating' },
          };
        });
      } catch (err) {
        if (err instanceof AbortedError || isStale()) return;
        const message = err instanceof Error ? err.message : String(err);
        setPageRecords((prev) => {
          const rec = prev[pageNumber];
          if (!rec || rec.scopeKey !== currentScope) return prev;
          const items = rec.items.map((item) =>
            idSet.has(item.id) && item.status !== 'done'
              ? { ...item, status: 'error' as const, error: message }
              : item,
          );
          const allDone = items.every((i) => i.status === 'done' || i.status === 'error');
          return {
            ...prev,
            [pageNumber]: { ...rec, items, status: allDone ? 'done' : 'translating' },
          };
        });
      }
    },
    [isZh],
  );

  const getPageBlocks = useCallback(
    (
      doc: pdfjsLib.PDFDocumentProxy,
      pageNumber: number,
      targetLang: TargetLanguage,
    ): Promise<PdfLayoutBlock[]> => {
      let docCache = blocksCacheRef.current.get(doc);
      if (!docCache) {
        docCache = new Map();
        blocksCacheRef.current.set(doc, docCache);
      }
      const key = `${pageNumber}:${targetLang}`;
      const cached = docCache.get(key);
      if (cached) return cached;

      const task = (async () => {
        const page = await doc.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        return extractPdfLayoutBlocks(
          toRawSpans(textContent),
          viewport.width,
          viewport.height,
          targetLang,
        );
      })();
      docCache.set(key, task);
      task.catch(() => docCache?.delete(key));
      return task;
    },
    [],
  );

  const translatePage = useCallback(
    async (pageNumber: number, force = false) => {
      const doc = pdfDocRef.current;
      const curSettings = settingsRef.current;
      const curScope = scopeKeyRef.current;
      if (!doc || !curSettings || !curScope) return;
      if (pageNumber < 1 || pageNumber > doc.numPages) return;

      const docGen = docGenRef.current;
      const isStale = () => curScope !== scopeKeyRef.current || docGen !== docGenRef.current;

      const existing = pageRecordsRef.current[pageNumber];
      const pageFlightKey = `${curScope}::${pageNumber}`;
      if (!force) {
        if (inFlightPagesRef.current.has(pageFlightKey)) return;
        if (
          existing &&
          existing.scopeKey === curScope &&
          (existing.status === 'done' ||
            existing.status === 'empty' ||
            existing.status === 'translating' ||
            existing.status === 'extracting')
        ) {
          return;
        }
      }

      inFlightPagesRef.current.add(pageFlightKey);
      setPageRecords((prev) => ({
        ...prev,
        [pageNumber]: {
          pageNumber,
          status: 'extracting',
          items: [],
          scopeKey: curScope,
        },
      }));

      try {
        const lang = curSettings.targetLang;
        const noBlocks: PdfLayoutBlock[] = [];
        const [blocks, prevBlocks, nextBlocks] = await Promise.all([
          getPageBlocks(doc, pageNumber, lang),
          pageNumber > 1
            ? getPageBlocks(doc, pageNumber - 1, lang).catch(() => noBlocks)
            : noBlocks,
          pageNumber < doc.numPages
            ? getPageBlocks(doc, pageNumber + 1, lang).catch(() => noBlocks)
            : noBlocks,
        ]);

        if (isStale()) return;

        const incoming = findCrossPageLink(prevBlocks, blocks);
        const outgoing = findCrossPageLink(blocks, nextBlocks);
        const plans = planPageSources(blocks, incoming, outgoing);

        if (blocks.length === 0) {
          setPageRecords((prev) => ({
            ...prev,
            [pageNumber]: {
              pageNumber,
              status: 'empty',
              items: [],
              scopeKey: curScope,
            },
          }));
          return;
        }

        const stateItems: PdfBlockTranslation[] = blocks.map((block, i) => {
          const plan = plans[i];
          const movedToNextPage = !plan.sourceText.trim();
          return {
            id: nextItemIdRef.current++,
            block,
            sourceText: plan.sourceText,
            carriedIn: plan.carriedIn,
            carriedOut: plan.carriedOut,
            translated: '',
            status: movedToNextPage ? 'done' : 'pending',
          };
        });

        setPageRecords((prev) => ({
          ...prev,
          [pageNumber]: {
            pageNumber,
            status: 'translating',
            items: stateItems,
            scopeKey: curScope,
          },
        }));

        const batches: BatchItemInput[][] = [];
        let bucket: BatchItemInput[] = [];
        let bucketChars = 0;

        for (const item of stateItems) {
          if (item.status !== 'pending') continue;
          const text = item.sourceText;
          if (
            bucket.length >= PDF_BATCH_MAX_ITEMS ||
            (bucket.length > 0 && bucketChars + text.length > PDF_BATCH_MAX_CHARS)
          ) {
            batches.push(bucket);
            bucket = [];
            bucketChars = 0;
          }
          bucket.push({ id: item.id, text });
          bucketChars += text.length;
        }
        if (bucket.length > 0) batches.push(bucket);

        for (let bi = 0; bi < batches.length; bi++) {
          if (isStale()) return;
          const preceding =
            bi === 0 ? tailText(incoming?.prevKeep) : tailText(batches[bi - 1].at(-1)?.text);
          await sendBatch(
            pageNumber,
            batches[bi],
            curSettings.targetLang,
            curScope,
            docGen,
            { pageTitle: docTitleRef.current, preceding },
            force,
          );
        }

        if (!isStale()) {
          setPageRecords((prev) => {
            const rec = prev[pageNumber];
            if (!rec || rec.scopeKey !== curScope) return prev;
            return { ...prev, [pageNumber]: { ...rec, status: 'done' } };
          });
        }
      } catch (err) {
        if (!isStale()) {
          setPageRecords((prev) => ({
            ...prev,
            [pageNumber]: {
              pageNumber,
              status: 'error',
              items: [],
              error: err instanceof Error ? err.message : String(err),
              scopeKey: curScope,
            },
          }));
        }
      } finally {
        inFlightPagesRef.current.delete(pageFlightKey);
      }
    },
    [getPageBlocks, sendBatch],
  );

  const retrySingleItem = useCallback(
    async (pageNumber: number, item: PdfBlockTranslation) => {
      const curSettings = settingsRef.current;
      const curScope = scopeKeyRef.current;
      if (!curSettings || !curScope || !item.sourceText.trim()) return;

      setPageRecords((prev) => {
        const rec = prev[pageNumber];
        if (!rec) return prev;
        return {
          ...prev,
          [pageNumber]: {
            ...rec,
            status: 'translating',
            items: rec.items.map((it) =>
              it.id === item.id ? { ...it, status: 'pending', error: undefined } : it,
            ),
          },
        };
      });

      await sendBatch(
        pageNumber,
        [{ id: item.id, text: item.sourceText }],
        curSettings.targetLang,
        curScope,
        docGenRef.current,
        { pageTitle: docTitleRef.current },
        true,
      );
    },
    [sendBatch],
  );

  const loadPdfFromBytes = useCallback(
    async (bytes: ArrayBuffer, title: string, urlLabel = '') => {
      cancelAllRequests();
      const myGen = ++docGenRef.current;
      exportRunRef.current++;
      setExportJob(null);
      setLoadingPdf(true);
      setLoadError(null);
      setPageRecords({});
      setCurrentPage(1);
      setDocTitle(title);
      setSourceUrl(urlLabel);
      document.title = `${title} · Juxta PDF`;

      try {
        if (loadingTaskRef.current) {
          await loadingTaskRef.current.destroy();
          loadingTaskRef.current = null;
        }
        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(bytes),
          maxImageSize: 16 * 1024 * 1024,
          enableXfa: false,
        });
        loadingTaskRef.current = loadingTask;
        const doc = await loadingTask.promise;
        if (myGen !== docGenRef.current) {
          void doc.loadingTask.destroy().catch(() => {});
          return;
        }

        const firstPage = await doc.getPage(1);
        if (myGen !== docGenRef.current) {
          void doc.loadingTask.destroy().catch(() => {});
          return;
        }
        const vp = firstPage.getViewport({ scale: 1 });
        setBasePageWidth(vp.width);
        setBasePageHeight(vp.height);
        setScale(computeFitScale(vp.width, viewModeRef.current));

        setPdfDoc(doc);
        setNumPages(doc.numPages);
      } catch (err) {
        if (myGen !== docGenRef.current) return;
        setPdfDoc(null);
        setNumPages(0);
        const detail = err instanceof Error ? err.message : '';
        setLoadError(
          isZh
            ? detail
              ? `PDF 解析失败：${detail}`
              : 'PDF 解析失败'
            : detail
              ? `Failed to parse PDF: ${detail}`
              : 'Failed to parse PDF',
        );
      } finally {
        if (myGen === docGenRef.current) {
          setLoadingPdf(false);
        }
      }
    },
    [cancelAllRequests, isZh],
  );

  const loadPdfFromUrl = useCallback(
    async (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      if (!trimmed) return;

      if (/^file:/i.test(trimmed)) {
        setLoadError(
          isZh
            ? '浏览器限制扩展直接读取 file:// 路径，请点击右上角「本地 PDF」或直接拖拽文件到此页面打开'
            : 'Browser policy blocks reading file:// URLs directly — click "Open PDF" or drag the file onto this page.',
        );
        return;
      }

      let parsed: URL;
      try {
        parsed = parseHttpUrl(trimmed);
      } catch (err) {
        setLoadError(
          err instanceof Error
            ? err.message
            : isZh
              ? '链接格式无效，请输入安全的 http:// 或 https:// PDF 地址'
              : 'Invalid PDF URL — enter a valid http:// or https:// address',
        );
        return;
      }

      setLoadingPdf(true);
      setLoadError(null);
      try {
        const response = await fetchSafeRemotePdf(parsed);
        if (!response.ok) {
          throw new Error(
            isZh
              ? `下载 PDF 失败（HTTP ${response.status}）`
              : `Failed to download PDF (HTTP ${response.status})`,
          );
        }
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html')) {
          throw new Error(
            isZh
              ? '目标链接返回了网页（HTML）而非 PDF，可能需要先登录对应网站或下载后拖入本页打开'
              : 'The URL returned an HTML webpage instead of a PDF — download the PDF locally and drop it onto this page.',
          );
        }
        const bytes = await readResponseBytesBounded(response, isZh);
        const headerText = new TextDecoder('ascii').decode(
          new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024)),
        );
        if (!headerText.includes('%PDF-')) {
          throw new Error(
            isZh
              ? '下载的内容不是有效的 PDF 文件（可能被重定向到登录页或防盗链），建议先下载到本地后拖入打开'
              : 'Downloaded file does not contain a valid %PDF- header — save it locally and drop it onto this page.',
          );
        }
        await loadPdfFromBytes(bytes, derivePdfTitle(trimmed), parsed.toString());
      } catch (err) {
        setLoadingPdf(false);
        setLoadError(
          err instanceof Error ? err.message : isZh ? '加载 PDF 失败' : 'Failed to load PDF',
        );
      }
    },
    [isZh, loadPdfFromBytes],
  );

  useEffect(() => {
    const initial = getInitialSrcFromQuery();
    if (initial) {
      loadPdfFromUrl(initial);
    }
  }, [loadPdfFromUrl]);

  const prevScopeRef = useRef<string>('');
  useEffect(() => {
    if (!scopeKey) return;
    if (prevScopeRef.current && prevScopeRef.current !== scopeKey) {
      cancelAllRequests();
      setPageRecords({});
    }
    prevScopeRef.current = scopeKey;
  }, [scopeKey, cancelAllRequests]);

  useEffect(() => {
    if (!pdfDoc || !settings) return;
    translatePage(currentPage);
    if (currentPage + 1 <= numPages) {
      translatePage(currentPage + 1);
    }
  }, [pdfDoc, numPages, currentPage, scopeKey, settings, translatePage]);

  const handleViewModeChange = (nextMode: PdfViewMode) => {
    setViewMode(nextMode);
    if (nextMode !== 'reflow') {
      setScale(computeFitScale(basePageWidth, nextMode));
    }
  };

  const scrollToPage = useCallback(
    (pageNum: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
      setCurrentPage(clamped);
      const target = scrollContainerRef.current?.querySelector(`[data-pdf-row="${clamped}"]`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [numPages],
  );

  const handlePageVisible = useCallback((pageNum: number) => {
    setCurrentPage((prev) => (prev === pageNum ? prev : pageNum));
  }, []);

  const handleLocalFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setLoadError(isZh ? '请选择有效的 .pdf 文件' : 'Please choose a valid .pdf file');
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setLoadError(
        isZh
          ? 'PDF 文件超过 150 MB 安全上限，请拆分后打开'
          : 'PDF file exceeds the 150 MB size limit',
      );
      return;
    }
    const bytes = await file.arrayBuffer();
    await loadPdfFromBytes(bytes, file.name, '');
  };

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages],
  );

  const settledPages = useMemo(
    () =>
      pageNumbers.filter((p) => {
        const rec = pageRecords[p];
        return (
          rec?.scopeKey === scopeKey &&
          (rec.status === 'done' || rec.status === 'empty' || rec.status === 'error')
        );
      }).length,
    [pageNumbers, pageRecords, scopeKey],
  );

  const handlePageRendered = useCallback((pageNum: number) => {
    renderedPagesRef.current.add(pageNum);
    setRenderTick((tick) => tick + 1);
  }, []);

  const handlePageUnrendered = useCallback((pageNum: number) => {
    renderedPagesRef.current.delete(pageNum);
  }, []);

  const forceRenderPages = useMemo(() => {
    const set = new Set<number>();
    if (!exportJob || exportJob.kind !== 'print' || viewMode === 'reflow') return set;
    if (exportJob.phase === 'printing') {
      for (const p of pageNumbers) set.add(p);
      return set;
    }
    if (exportJob.phase === 'rendering') {
      let pendingBudget = PRINT_RENDER_CONCURRENCY;
      for (const p of pageNumbers) {
        if (renderedPagesRef.current.has(p)) {
          set.add(p);
        } else if (pendingBudget > 0) {
          set.add(p);
          pendingBudget--;
        }
      }
    }
    return set;
  }, [exportJob, viewMode, pageNumbers, renderTick]);

  useEffect(() => {
    renderedPagesRef.current.clear();
  }, [pdfDoc, scale, viewMode]);

  const translateAllPages = useCallback(
    async (runId: number) => {
      const doc = pdfDocRef.current;
      if (!doc) return;
      const queue = Array.from({ length: doc.numPages }, (_, i) => i + 1);
      const worker = async () => {
        while (queue.length > 0 && exportRunRef.current === runId) {
          const pageNum = queue.shift() as number;
          await translatePage(pageNum);
        }
      };
      await Promise.all(Array.from({ length: EXPORT_TRANSLATE_CONCURRENCY }, worker));
    },
    [translatePage],
  );

  const startExport = (kind: PdfExportKind) => {
    if (!scopeKey) return;
    const runId = ++exportRunRef.current;
    setExportJob({ kind, phase: 'translating', scopeKey });
    translateAllPages(runId);
  };

  const cancelExport = () => {
    exportRunRef.current++;
    setExportJob(null);
  };

  const downloadMarkdown = useCallback(
    (mode: PdfExportMode) => {
      const curSettings = settingsRef.current;
      if (!curSettings) return;
      const pages = Object.values(pageRecordsRef.current).filter(
        (rec) => rec.scopeKey === scopeKeyRef.current,
      );
      const markdown = exportPdfToMarkdown(pages, {
        title: docTitle,
        mode,
        targetLang: curSettings.targetLang,
        sourceUrl: sourceUrl || undefined,
        engineLabel: resolvedEngine ? getEngineLabel(resolvedEngine) : undefined,
      });
      downloadTextFile(
        markdown,
        getPdfExportFileName(docTitle, mode),
        'text/markdown;charset=utf-8',
      );
    },
    [docTitle, sourceUrl, resolvedEngine],
  );

  useEffect(() => {
    if (!exportJob) return;
    if (exportJob.scopeKey !== scopeKey) {
      exportRunRef.current++;
      setExportJob(null);
      return;
    }
    if (exportJob.phase === 'translating') {
      if (numPages === 0 || settledPages < numPages) return;
      if (exportJob.kind === 'print') {
        setExportJob({ ...exportJob, phase: 'rendering' });
      } else {
        downloadMarkdown(exportJob.kind);
        setExportJob(null);
      }
      return;
    }
    if (exportJob.phase === 'rendering') {
      const ready =
        viewMode === 'reflow' || pageNumbers.every((p) => renderedPagesRef.current.has(p));
      if (ready) {
        setExportJob({ ...exportJob, phase: 'printing' });
        return;
      }
      const timer = window.setTimeout(
        () =>
          setExportJob((job) => (job?.phase === 'rendering' ? { ...job, phase: 'printing' } : job)),
        15000,
      );
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => {
      window.print();
      setExportJob(null);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    exportJob,
    scopeKey,
    numPages,
    settledPages,
    renderTick,
    viewMode,
    pageNumbers,
    downloadMarkdown,
  ]);

  const printPageCss = useMemo(() => {
    if (viewMode === 'reflow') return '@page { size: A4; margin: 14mm; }';
    const pageW = Math.floor(basePageWidth * scale);
    const pageH = Math.floor(basePageHeight * scale);
    const sheetW = viewMode === 'dual' ? pageW * 2 + 16 : pageW;
    return `@page { size: ${sheetW}px ${pageH + 2}px; margin: 0; }`;
  }, [viewMode, basePageWidth, basePageHeight, scale]);

  const pagesToTranslate = Math.max(0, numPages - settledPages);

  const exportStatusText = !exportJob
    ? ''
    : exportJob.phase === 'translating'
      ? isZh
        ? `正在翻译全文以便导出（已完成 ${settledPages}/${numPages} 页）…`
        : `Translating full PDF for export (${settledPages}/${numPages} pages)…`
      : exportJob.phase === 'rendering'
        ? isZh
          ? `正在渲染全部页面（${Math.min(renderedPagesRef.current.size, numPages)}/${numPages}）…`
          : `Rendering pages (${Math.min(renderedPagesRef.current.size, numPages)}/${numPages})…`
        : isZh
          ? '正在打开打印窗口，目标打印机请选择「另存为 PDF」…'
          : 'Opening print dialog — choose "Save as PDF" as the destination…';

  return (
    <div
      className="jx-pdf-shell flex h-screen flex-col overflow-hidden bg-slate-200/80"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) handleLocalFile(file);
      }}
    >
      <style>{`@media print { ${printPageCss} }`}</style>

      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleLocalFile(file);
          e.target.value = '';
        }}
      />

      <PdfToolbar
        docTitle={docTitle}
        arxivHtmlUrl={arxivHtmlUrl}
        numPages={numPages}
        currentPage={currentPage}
        viewMode={viewMode}
        scale={scale}
        fontScale={fontScale}
        settings={settings}
        pagesToTranslate={pagesToTranslate}
        exportBusy={Boolean(exportJob)}
        onScrollToPage={scrollToPage}
        onViewModeChange={handleViewModeChange}
        onScaleStep={(delta) =>
          setScale((s) => Math.max(0.2, Math.min(2.0, Number((s + delta).toFixed(2)))))
        }
        onFitScale={() => setScale(computeFitScale(basePageWidth, viewMode))}
        onFontScaleStep={(delta) =>
          setFontScale((f) => Math.max(0.75, Math.min(1.5, Number((f + delta).toFixed(2)))))
        }
        onResetFontScale={() => setFontScale(1)}
        onEngineOptionChange={(optionValue) => {
          if (!settings) return;
          const resolvedPatch = resolveEngineSelectionPatch(settings, optionValue);
          if (!resolvedPatch) return;
          if (resolvedPatch.needsKeySetup) {
            chrome.runtime.openOptionsPage();
            return;
          }
          void updateSettings(resolvedPatch.patch);
        }}
        onTargetLangChange={(targetLang) => updateSettings({ targetLang })}
        onStartExport={startExport}
        onOpenLocalPicker={() => fileInputRef.current?.click()}
      />

      {exportJob && (
        <div className="jx-pdf-no-print flex shrink-0 items-center justify-between border-b border-blue-100 bg-blue-50 px-4 py-1.5 text-xs text-blue-900">
          <span>{exportStatusText}</span>
          <button
            type="button"
            onClick={cancelExport}
            className="cursor-pointer rounded-md border border-blue-200 bg-white px-2 py-0.5 text-blue-700 hover:bg-blue-100"
          >
            {isZh ? '取消导出' : 'Cancel Export'}
          </button>
        </div>
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-blue-600/15 backdrop-blur-xs">
          <div className="rounded-2xl border-2 border-dashed border-blue-500 bg-white px-10 py-8 text-center shadow-xl">
            <div className="text-base font-bold text-blue-700">
              {isZh
                ? '松手即可打开并原位双语翻译此 PDF'
                : 'Drop PDF here to open in bilingual layout'}
            </div>
          </div>
        </div>
      )}

      {!pdfDoc ? (
        <main className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
            <h1 className="text-lg font-bold text-slate-900">
              {isZh ? 'Juxta 原位双语 PDF 阅读器' : 'Juxta Bilingual PDF Viewer'}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              {isZh
                ? '左页高清原版、右页同版面原位译文覆盖，像素级同步滚动，完整保留论文图表、表格与数学公式。'
                : 'Side-by-side original and in-place translated layout with pixel-synced scrolling — figures, tables, and math formulas stay intact.'}
            </p>

            {loadingPdf && (
              <div className="mt-5 rounded-xl bg-blue-50 px-4 py-3 text-sm font-medium text-blue-700">
                {isZh ? '正在下载并分析 PDF，请稍候…' : 'Downloading and analyzing PDF…'}
              </div>
            )}

            {loadError && (
              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {loadError}
              </div>
            )}

            <form
              className="mt-5 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                loadPdfFromUrl(urlInput);
              }}
            >
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={
                  isZh
                    ? '粘贴 PDF 链接，例如 https://arxiv.org/pdf/2408.00001'
                    : 'Paste PDF URL, e.g. https://arxiv.org/pdf/2408.00001'
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
              <button
                type="submit"
                disabled={loadingPdf || !urlInput.trim()}
                className="shrink-0 cursor-pointer rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {isZh ? '打开' : 'Open'}
              </button>
            </form>

            <div
              onClick={() => fileInputRef.current?.click()}
              className="mt-5 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-200 bg-slate-50 py-10 text-center transition hover:border-blue-400 hover:bg-blue-50/40"
            >
              <div className="text-sm font-semibold text-slate-700">
                {isZh
                  ? '点击选择或拖拽本地 PDF 文件到此处'
                  : 'Click to choose or drag a local PDF file here'}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                {isZh
                  ? '纯本地浏览器解析，PDF 文件不上传任何第三方服务器'
                  : 'Parsed locally in your browser — PDF files are never uploaded to third-party servers'}
              </div>
            </div>
          </div>
        </main>
      ) : (
        <main ref={scrollContainerRef} className="jx-pdf-main flex-1 overflow-auto px-4 py-6">
          {pageNumbers.map((pageNum) => (
            <PdfPageView
              key={pageNum}
              pdfDoc={pdfDoc}
              pageNumber={pageNum}
              scale={scale}
              fontScale={fontScale}
              viewMode={viewMode}
              record={pageRecords[pageNum]}
              canTranslate={Boolean(settings)}
              forceRender={forceRenderPages.has(pageNum)}
              onRendered={handlePageRendered}
              onUnrendered={handlePageUnrendered}
              onPageVisible={handlePageVisible}
              onRetranslatePage={(p) => translatePage(p, true)}
              onRetryItem={retrySingleItem}
            />
          ))}
        </main>
      )}
    </div>
  );
}
