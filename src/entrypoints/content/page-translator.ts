import {
  applyBlockAppearance,
  cleanupBlockDom,
  markBlockFailed,
  mountBlockLoading,
  renderBlockText,
  type RenderableBlock,
} from '@/entrypoints/content/block-renderer';
import { t } from '@/lib/i18n';
import {
  extractTextWithPlaceholders,
  extractTranslatableBlocks,
  type ExtractedBlock,
} from '@/lib/page/dom-extractor';
import { joinSegmentTranslations, splitLongText } from '@/lib/page/paragraph-splitter';
import { createStreamClient } from '@/lib/stream-client';
import { createEmptyUsage, mergeUsage } from '@/lib/translation/usage';
import type {
  BatchItemInput,
  DisplayMode,
  PageTranslationState,
  TargetLanguage,
  TranslationContext,
  TranslationTheme,
  UsageMetrics,
} from '@/types';

const VIEWPORT_BATCH_ITEMS = 8;
const VIEWPORT_BATCH_CHARS = 360;
const VIEWPORT_PRIORITY = 0;
const PREFETCH_BATCH_ITEMS = 6;
const PREFETCH_BATCH_CHARS = 1600;
const PREFETCH_PRIORITY = 10;
const MAX_CONCURRENT_BATCHES = 8;
const QUEUE_FLUSH_DELAY_MS = 16;
const MAX_INCREMENTAL_ROOTS = 60;

interface ManagedBlock extends RenderableBlock {
  segmentAbort?: AbortController;
}

export class PageTranslator {
  private active = false;
  private targetLang: TargetLanguage = 'zh-CN';
  private displayMode: DisplayMode = 'bilingual';
  private theme: TranslationTheme = 'clean';
  private cacheScope = 'default';

  private nextBlockId = 1;
  private blocksById = new Map<number, ManagedBlock>();
  private trackedElements = new WeakSet<HTMLElement>();
  private elementToBlock = new WeakMap<HTMLElement, ManagedBlock>();

  private cache = new Map<string, string>();
  private bypassCache = false;

  private queue: number[] = [];
  private flushTimer: number | null = null;
  private activeBatchCount = 0;
  private readonly streamClient = createStreamClient();

  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private mutationTimer: number | null = null;
  private pendingMutationRoots = new Set<HTMLElement>();

  private pageUsage: UsageMetrics = createEmptyUsage();
  private engineLabel: string | undefined;
  private stateListeners = new Set<(state: PageTranslationState) => void>();

  configure(options: {
    targetLang?: TargetLanguage;
    displayMode?: DisplayMode;
    theme?: TranslationTheme;
    cacheScope?: string;
  }): void {
    const langChanged =
      options.targetLang !== undefined && options.targetLang !== this.targetLang;
    const scopeChanged =
      options.cacheScope !== undefined && options.cacheScope !== this.cacheScope;

    if (options.targetLang !== undefined) this.targetLang = options.targetLang;
    if (options.cacheScope !== undefined) this.cacheScope = options.cacheScope;
    if (options.displayMode !== undefined) {
      this.displayMode = options.displayMode;
      this.applyAppearanceToAll();
    }
    if (options.theme !== undefined) {
      this.theme = options.theme;
      this.applyAppearanceToAll();
    }

    if ((langChanged || scopeChanged) && this.active) {
      this.retranslate();
      return;
    }

    this.emitState();
  }

  onStateChange(listener: (state: PageTranslationState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => this.stateListeners.delete(listener);
  }

  getState(): PageTranslationState {
    let translatedBlocks = 0;
    let translatingBlocks = 0;
    let errorCount = 0;

    for (const block of this.blocksById.values()) {
      if (block.status === 'done') translatedBlocks++;
      else if (block.status === 'translating' || block.status === 'queued') {
        translatingBlocks++;
      } else if (block.status === 'error') errorCount++;
    }

    return {
      active: this.active,
      displayMode: this.displayMode,
      totalBlocks: this.blocksById.size,
      translatedBlocks,
      translatingBlocks,
      errorCount,
      usage: this.pageUsage,
      engineLabel: this.engineLabel,
    };
  }

  toggle(): boolean {
    if (this.active) {
      this.stop();
      return false;
    }
    this.start();
    return true;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.setupObservers();
    this.scanRoot(document.body);
    this.emitState();
  }

  stop(): void {
    if (!this.active && this.blocksById.size === 0) return;
    this.active = false;
    this.bypassCache = false;

    for (const block of this.blocksById.values()) {
      block.segmentAbort?.abort();
      block.segmentAbort = undefined;
      cleanupBlockDom(block);
    }
    this.streamClient.cancelAll();
    this.activeBatchCount = 0;
    this.teardownObservers();

    this.blocksById.clear();
    this.trackedElements = new WeakSet<HTMLElement>();
    this.elementToBlock = new WeakMap<HTMLElement, ManagedBlock>();
    this.queue = [];
    this.pageUsage = createEmptyUsage();
    this.engineLabel = '';
    this.emitState();
  }

  retranslate(options: { fresh?: boolean } = {}): void {
    this.stop();
    if (options.fresh) {
      this.cache.clear();
      this.bypassCache = true;
    }
    this.start();
  }

  toggleSingleBlock(extracted: ExtractedBlock): 'translated' | 'removed' | 'ignored' {
    const existing = this.elementToBlock.get(extracted.element);
    if (existing) {
      if (!this.active) {
        existing.segmentAbort?.abort();
        cleanupBlockDom(existing);
        this.blocksById.delete(existing.id);
        this.trackedElements.delete(existing.element);
        this.elementToBlock.delete(existing.element);
        this.queue = this.queue.filter((id) => id !== existing.id);
        this.emitState();
        return 'removed';
      }

      if (existing.transEl) {
        const hidden = existing.transEl.getAttribute('data-jx-single-hidden') === '1';
        if (hidden) {
          existing.transEl.removeAttribute('data-jx-single-hidden');
          existing.transEl.style.removeProperty('display');
          applyBlockAppearance(existing, this.displayMode, this.theme);
          return 'translated';
        }
        existing.transEl.setAttribute('data-jx-single-hidden', '1');
        existing.transEl.style.display = 'none';
        existing.element.setAttribute('data-jx-mode', 'bilingual');
        return 'removed';
      }
      return 'ignored';
    }

    if (!extracted.text.trim()) return 'ignored';

    const id = this.nextBlockId++;
    const block: ManagedBlock = {
      id,
      element: extracted.element,
      sourceText: extracted.text,
      placeholders: extracted.placeholders,
      links: extracted.links,
      transEl: null,
      translatedText: null,
      status: 'idle',
    };

    this.blocksById.set(id, block);
    this.trackedElements.add(extracted.element);
    this.elementToBlock.set(extracted.element, block);

    const cached = this.cache.get(this.getCacheKey(block.sourceText));
    if (cached) {
      renderBlockText(block, cached, true, this.targetLang, this.displayMode, this.theme);
      this.emitState();
      return 'translated';
    }

    this.enqueueBlock(block);
    return 'translated';
  }

  private hasActiveWork(): boolean {
    return this.active || this.activeBatchCount > 0 || this.queue.length > 0;
  }

  private emitState(): void {
    const state = this.getState();
    for (const listener of this.stateListeners) listener(state);
  }

  private applyAppearanceToAll(): void {
    for (const block of this.blocksById.values()) {
      applyBlockAppearance(block, this.displayMode, this.theme);
    }
  }

  private setupObservers(): void {
    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!this.active) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const block = this.elementToBlock.get(el);
          if (!block) continue;
          this.intersectionObserver?.unobserve(el);
          if (block.status === 'idle') this.enqueueBlock(block);
        }
      },
      { rootMargin: '450px 0px 450px 0px', threshold: 0.01 },
    );

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.active) return;
      let queued = false;
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          const target = mutation.target;
          if (
            target instanceof HTMLElement &&
            !target.hasAttribute('data-juxta-para') &&
            !target.closest('[data-juxta-trans], [data-juxta-ui]')
          ) {
            this.pendingMutationRoots.add(target);
            queued = true;
          }
          continue;
        }
        if (mutation.type === 'characterData') {
          const parent = mutation.target.parentElement;
          if (
            parent &&
            !parent.hasAttribute('data-juxta-para') &&
            !parent.closest('[data-juxta-trans], [data-juxta-ui]')
          ) {
            this.pendingMutationRoots.add(parent);
            queued = true;
          }
          continue;
        }
        if (mutation.addedNodes.length === 0) continue;
        const target = mutation.target;
        if (
          target instanceof Element &&
          (target.hasAttribute('data-juxta-para') ||
            target.closest('[data-juxta-trans], [data-juxta-ui]'))
        ) {
          continue;
        }
        for (const node of Array.from(mutation.addedNodes)) {
          if (!(node instanceof HTMLElement) && node.nodeType !== Node.TEXT_NODE) continue;
          if (
            node instanceof HTMLElement &&
            (node.hasAttribute('data-juxta-trans') ||
              node.hasAttribute('data-juxta-ui') ||
              node.hasAttribute('data-juxta-para'))
          ) {
            continue;
          }
          if (target instanceof HTMLElement || node instanceof HTMLElement) {
            this.pendingMutationRoots.add(
              node instanceof HTMLElement ? node : (target as HTMLElement),
            );
            queued = true;
          }
        }
      }

      if (queued) {
        if (this.mutationTimer !== null) window.clearTimeout(this.mutationTimer);
        this.mutationTimer = window.setTimeout(() => {
          this.mutationTimer = null;
          this.flushMutationRoots();
        }, 300);
      }
    });

    const observeTarget = document.documentElement ?? document.body;
    if (observeTarget) {
      this.mutationObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['hidden', 'aria-hidden', 'open', 'data-state'],
      });
    }
  }

  private teardownObservers(): void {
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.pendingMutationRoots.clear();
    if (this.mutationTimer !== null) {
      window.clearTimeout(this.mutationTimer);
      this.mutationTimer = null;
    }
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private flushMutationRoots(): void {
    if (!this.active || !document.body) return;
    const nodes = Array.from(this.pendingMutationRoots).filter((n) => n.isConnected);
    this.pendingMutationRoots.clear();
    if (nodes.length === 0) return;
    if (nodes.length > MAX_INCREMENTAL_ROOTS) {
      this.scanRoot(document.body);
      return;
    }

    const changedBlocks = new Set<ManagedBlock>();
    const roots: HTMLElement[] = [];
    for (const node of nodes) {
      const owner = this.findTrackedAncestor(node);
      if (owner) changedBlocks.add(owner);
      else roots.push(node);
    }
    const outermost = roots.filter((n) => !roots.some((other) => other !== n && other.contains(n)));
    for (const root of outermost) this.scanRoot(root);
    for (const block of changedBlocks) this.refreshBlockIfChanged(block);
  }

  private findTrackedAncestor(node: HTMLElement): ManagedBlock | null {
    let cur: HTMLElement | null = node;
    while (cur && cur !== document.body) {
      const block = this.elementToBlock.get(cur);
      if (block) return block;
      cur = cur.parentElement;
    }
    return null;
  }

  private refreshBlockIfChanged(block: ManagedBlock): void {
    if (!block.element.isConnected) return;
    const fresh = extractTextWithPlaceholders(block.element);
    if (fresh.text === block.sourceText || !fresh.text) return;
    block.segmentAbort?.abort();
    block.segmentAbort = undefined;
    block.sourceText = fresh.text;
    block.placeholders = fresh.placeholders;
    block.links = fresh.links;
    block.translatedText = null;
    block.status = 'idle';
    const cached = this.cache.get(this.getCacheKey(block.sourceText));
    if (cached) {
      renderBlockText(block, cached, true, this.targetLang, this.displayMode, this.theme);
      return;
    }
    this.enqueueBlock(block);
  }

  private scanRoot(root: HTMLElement | null): void {
    if (!root || !this.active) return;
    const extracted = extractTranslatableBlocks(root, this.targetLang, this.trackedElements);
    if (extracted.length === 0) return;

    for (const item of extracted) {
      const id = this.nextBlockId++;
      const block: ManagedBlock = {
        id,
        element: item.element,
        sourceText: item.text,
        placeholders: item.placeholders,
        links: item.links,
        transEl: null,
        translatedText: null,
        status: 'idle',
      };
      this.blocksById.set(id, block);
      this.trackedElements.add(item.element);
      this.elementToBlock.set(item.element, block);

      const cached = this.cache.get(this.getCacheKey(block.sourceText));
      if (cached) {
        renderBlockText(block, cached, true, this.targetLang, this.displayMode, this.theme);
      } else if (
        typeof window !== 'undefined' &&
        typeof window.getComputedStyle === 'function' &&
        window.getComputedStyle(item.element).display === 'contents'
      ) {
        // Elements with `display: contents` generate no layout box so IntersectionObserver never fires.
        this.enqueueBlock(block);
      } else {
        this.intersectionObserver?.observe(item.element);
      }
    }
    this.emitState();
  }

  private getCacheKey(sourceText: string): string {
    return `${this.cacheScope}::${this.targetLang}::${sourceText}`;
  }

  private enqueueBlock(block: ManagedBlock): void {
    block.segmentAbort?.abort();
    block.segmentAbort = undefined;
    if (block.status !== 'idle' && block.status !== 'error') return;
    block.status = 'queued';
    block.errorMessage = undefined;
    mountBlockLoading(block, this.targetLang, this.displayMode, this.theme);
    this.queue.push(block.id);
    this.scheduleFlush();
    this.emitState();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      this.dispatchBatches();
    }, QUEUE_FLUSH_DELAY_MS);
  }

  private buildContext(firstBlockId: number): TranslationContext {
    const preceding = this.blocksById.get(firstBlockId - 1)?.sourceText;
    return {
      pageTitle: document.title || undefined,
      preceding: preceding || undefined,
    };
  }

  private viewportDistance(block: ManagedBlock): number {
    const rect = block.element.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    if (rect.bottom < 0) return -rect.bottom;
    if (rect.top > viewportHeight) return rect.top - viewportHeight;
    return 0;
  }

  private markError(block: ManagedBlock, message: string): void {
    markBlockFailed(block, message, this.targetLang, this.displayMode, this.theme, () =>
      this.enqueueBlock(block),
    );
  }

  private dispatchSegmentedBlock(block: ManagedBlock): boolean {
    const parts = splitLongText(block.sourceText);
    if (parts.length < 2) return false;

    block.segmentAbort?.abort();
    const segController = new AbortController();
    block.segmentAbort = segController;
    block.status = 'translating';

    const sourceSnapshot = block.sourceText;
    const states = parts.map(() => ({ translated: '', done: false }));
    let settled = false;

    parts.forEach((partText, index) => {
      this.activeBatchCount++;
      this.streamClient
        .translateBatch({
          items: [{ id: index, text: partText }],
          targetLang: this.targetLang,
          priority: VIEWPORT_PRIORITY,
          bypassCache: this.bypassCache || undefined,
          context: {
            pageTitle: document.title || undefined,
            preceding: index > 0 ? parts[index - 1] : this.blocksById.get(block.id - 1)?.sourceText,
          },
          signal: segController.signal,
          onItemUpdate: (update) => {
            if (settled || segController.signal.aborted || block.sourceText !== sourceSnapshot) {
              return;
            }
            states[index].translated = update.text;
            states[index].done = update.done;

            const allDone = states.every((s) => s.done);
            const prefix: string[] = [];
            for (const s of states) {
              if (!s.translated) break;
              prefix.push(s.translated);
              if (!s.done) break;
            }
            const joined = joinSegmentTranslations(prefix, this.targetLang);
            if (joined) {
              renderBlockText(block, joined, allDone, this.targetLang, this.displayMode, this.theme);
            }
            if (allDone) {
              settled = true;
              block.segmentAbort = undefined;
              this.cache.set(this.getCacheKey(sourceSnapshot), joined);
              this.emitState();
            }
          },
        })
        .then((res) => {
          if (res.usage) this.pageUsage = mergeUsage(this.pageUsage, res.usage);
          if (res.engineLabel) this.engineLabel = res.engineLabel;
          if (!settled && !segController.signal.aborted && !states[index].done) {
            settled = true;
            segController.abort();
            if (block.sourceText === sourceSnapshot) {
              this.markError(block, t('error.emptyTranslation'));
              this.emitState();
            }
          }
        })
        .catch((err) => {
          if (settled || segController.signal.aborted) return;
          settled = true;
          segController.abort();
          if (block.sourceText === sourceSnapshot) {
            this.markError(block, err instanceof Error ? err.message : t('error.page.generic'));
            this.emitState();
          }
        })
        .finally(() => {
          this.activeBatchCount = Math.max(0, this.activeBatchCount - 1);
          if (this.hasActiveWork()) this.dispatchBatches();
        });
    });

    return true;
  }

  private dispatchBatches(): void {
    if (!this.hasActiveWork()) return;

    const distance = new Map<number, number>();
    const ranked: number[] = [];
    for (const id of this.queue) {
      const block = this.blocksById.get(id);
      if (!block) continue;
      if (!block.element.isConnected) {
        block.segmentAbort?.abort();
        this.blocksById.delete(id);
        this.elementToBlock.delete(block.element);
        continue;
      }
      if (block.status !== 'queued') continue;
      distance.set(id, this.viewportDistance(block));
      ranked.push(id);
    }
    ranked.sort((a, b) => (distance.get(a) ?? 0) - (distance.get(b) ?? 0));
    this.queue = ranked;

    while (this.queue.length > 0 && this.activeBatchCount < MAX_CONCURRENT_BATCHES) {
      const inViewport = (distance.get(this.queue[0]) ?? 0) === 0;
      const maxItems = inViewport ? VIEWPORT_BATCH_ITEMS : PREFETCH_BATCH_ITEMS;
      const maxChars = inViewport ? VIEWPORT_BATCH_CHARS : PREFETCH_BATCH_CHARS;

      const batchBlockIds: number[] = [];
      const items: BatchItemInput[] = [];
      const sourceByBlockId = new Map<number, string>();
      let totalChars = 0;

      while (this.queue.length > 0 && batchBlockIds.length < maxItems) {
        const nextId = this.queue[0];
        const block = this.blocksById.get(nextId);
        if (!block || !block.element.isConnected || block.status !== 'queued') {
          this.queue.shift();
          if (block && !block.element.isConnected) {
            this.blocksById.delete(nextId);
            this.elementToBlock.delete(block.element);
          }
          continue;
        }
        if (((distance.get(nextId) ?? 0) === 0) !== inViewport) break;

        if (
          inViewport &&
          this.activeBatchCount < MAX_CONCURRENT_BATCHES &&
          this.dispatchSegmentedBlock(block)
        ) {
          this.queue.shift();
          if (this.activeBatchCount >= MAX_CONCURRENT_BATCHES) break;
          continue;
        }

        const len = block.sourceText.length;
        if (batchBlockIds.length > 0 && totalChars + len > maxChars) break;

        this.queue.shift();
        block.status = 'translating';
        batchBlockIds.push(block.id);
        items.push({ id: block.id, text: block.sourceText });
        sourceByBlockId.set(block.id, block.sourceText);
        totalChars += len;
      }

      if (items.length === 0) {
        if (this.activeBatchCount >= MAX_CONCURRENT_BATCHES) break;
        continue;
      }

      this.activeBatchCount++;
      this.streamClient
        .translateBatch({
          items,
          targetLang: this.targetLang,
          priority: inViewport ? VIEWPORT_PRIORITY : PREFETCH_PRIORITY,
          bypassCache: this.bypassCache || undefined,
          context: this.buildContext(batchBlockIds[0]),
          onItemUpdate: (update) => {
            if (!this.hasActiveWork()) return;
            const block = this.blocksById.get(update.id);
            if (!block) return;
            const expectedSource = sourceByBlockId.get(update.id);
            if (expectedSource !== undefined && block.sourceText !== expectedSource) return;
            renderBlockText(
              block,
              update.text,
              update.done,
              this.targetLang,
              this.displayMode,
              this.theme,
            );
            if (update.done) {
              this.cache.set(this.getCacheKey(block.sourceText), update.text);
              this.emitState();
            }
          },
        })
        .then((res) => {
          if (res.usage) this.pageUsage = mergeUsage(this.pageUsage, res.usage);
          if (res.engineLabel) this.engineLabel = res.engineLabel;
          for (const id of batchBlockIds) {
            const block = this.blocksById.get(id);
            const expectedSource = sourceByBlockId.get(id);
            if (!block || block.status !== 'translating') continue;
            if (expectedSource !== undefined && block.sourceText !== expectedSource) continue;
            if (block.translatedText) {
              renderBlockText(
                block,
                block.translatedText,
                true,
                this.targetLang,
                this.displayMode,
                this.theme,
              );
              this.cache.set(this.getCacheKey(block.sourceText), block.translatedText);
            } else {
              this.markError(block, t('error.emptyTranslation'));
            }
          }
          this.emitState();
        })
        .catch((err) => {
          if (!this.hasActiveWork()) return;
          const message = err instanceof Error ? err.message : t('error.page.generic');
          for (const id of batchBlockIds) {
            const block = this.blocksById.get(id);
            if (block && block.status === 'translating') {
              this.markError(block, message);
            }
          }
          this.emitState();
        })
        .finally(() => {
          this.activeBatchCount = Math.max(0, this.activeBatchCount - 1);
          if (this.hasActiveWork()) this.dispatchBatches();
        });
    }

    this.emitState();
  }
}

export { PageTranslator as WebpageTranslatorEngine };
