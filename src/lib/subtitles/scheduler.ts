import type { SubtitleCue } from '@/lib/subtitles/segmenter';
import type { BatchItemInput, TranslationContext, UsageMetrics } from '@/types';

const URGENT_BATCH_SIZE = 5;
const PREFETCH_BATCH_SIZE = 8;
/** 仅预取播放头前方有限窗口（约 2–3 分钟），避免 3 小时视频开页即全轨预翻烧费或与 LLM 窗口断句冲突 */
const PREFETCH_LOOKAHEAD_CUES = 24;
const PREFETCH_LOOKBEHIND_CUES = 4;
const MAX_CONCURRENT_SUBTITLE_BATCHES = 3;
/** 连续出错达到上限后熔断暂停自动续发，避免 401/402/断网打爆数百批次（拖动/切轨自动恢复） */
const MAX_CONSECUTIVE_ERRORS = 3;

export interface SubtitleBatchRequest {
  requestId: string;
  items: BatchItemInput[];
  priority: number;
  context?: TranslationContext;
}

interface ActiveBatch {
  requestId: string;
  cueIndices: number[];
  priority: number;
}

/**
 * YouTube 双语字幕播放头中心调度器：
 * - 永远优先翻译播放头当前句及后 4 句（priority = 0）；
 * - 拖动进度条（seek）时立即取消低优先级预取与过期紧急批次，第一时间翻译新播放头附近句子；
 * - 后台按有限前瞻窗口（24 句）带前 2 句上下文滑动预翻，既保证流畅又防止长视频失控烧费。
 */
export class SubtitleTranslationScheduler {
  private cues: SubtitleCue[] = [];
  private videoTitle = '';
  private playheadIndex = 0;
  private reqSeq = 1;
  private consecutiveErrors = 0;
  private paused = false;
  private activeBatches = new Map<string, ActiveBatch>();

  constructor(
    private readonly callbacks: {
      sendBatch: (req: SubtitleBatchRequest) => void;
      cancelBatch: (requestId: string) => void;
      onCueUpdated: (cueIndex: number, cue: SubtitleCue) => void;
      onUsage?: (usage: UsageMetrics, engineLabel?: string) => void;
    },
  ) {}

  setTrack(cues: SubtitleCue[], videoTitle: string, initialIndex = 0): void {
    this.cancelAll();
    this.paused = false;
    this.cues = cues;
    this.videoTitle = videoTitle;
    this.consecutiveErrors = 0;
    this.playheadIndex = Math.max(0, Math.min(cues.length - 1, initialIndex));
    this.scheduleNext();
  }

  /** Pause scheduling and cancel all in-flight batches until `setTrack()` is explicitly called again. */
  pause(): void {
    this.paused = true;
    this.cancelAll();
  }

  getCues(): SubtitleCue[] {
    return this.cues;
  }

  /** 播放头自然推进 */
  updatePlayheadIndex(index: number): void {
    if (index < 0 || index >= this.cues.length) return;
    if (index === this.playheadIndex) return;
    this.playheadIndex = index;
    this.scheduleNext();
  }

  private resetBatchCuesToIdle(batch: ActiveBatch): void {
    for (const idx of batch.cueIndices) {
      const cue = this.cues[idx];
      // 无论是否已吐出半截流式译文，只要尚未 done，取消时必须清空残句并重置为 idle
      if (cue && cue.status === 'translating') {
        cue.status = 'idle';
        cue.translated = undefined;
      }
    }
  }

  /** 拖动进度条：立刻取消低优先级预取与远离新播放头的过期紧急批次 */
  onSeekToIndex(index: number): void {
    if (this.cues.length === 0) return;
    this.playheadIndex = Math.max(0, Math.min(this.cues.length - 1, index));
    this.consecutiveErrors = 0;

    for (const [reqId, batch] of [...this.activeBatches]) {
      const isFarStaleUrgent =
        batch.priority < 5 &&
        !batch.cueIndices.some(
          (i) => i >= this.playheadIndex && i < this.playheadIndex + URGENT_BATCH_SIZE,
        );
      if (batch.priority >= 5 || (isFarStaleUrgent && this.activeBatches.size >= MAX_CONCURRENT_SUBTITLE_BATCHES)) {
        this.callbacks.cancelBatch(reqId);
        this.resetBatchCuesToIdle(batch);
        this.activeBatches.delete(reqId);
      }
    }

    this.scheduleNext();
  }

  handleItemUpdate(requestId: string, cueIndex: number, text: string, done: boolean): void {
    if (!this.activeBatches.has(requestId)) return;
    const cue = this.cues[cueIndex];
    if (!cue) return;
    cue.translated = text;
    cue.status = done ? 'done' : 'translating';
    this.callbacks.onCueUpdated(cueIndex, cue);
  }

  handleBatchDone(
    requestId: string,
    usage?: UsageMetrics,
    engineLabel?: string,
  ): void {
    const batch = this.activeBatches.get(requestId);
    if (!batch) return;
    this.consecutiveErrors = 0;

    for (const idx of batch.cueIndices) {
      const cue = this.cues[idx];
      if (!cue) continue;
      if (cue.status === 'translating') {
        if (cue.translated) {
          cue.status = 'done';
        } else {
          cue.status = 'error';
        }
        this.callbacks.onCueUpdated(idx, cue);
      }
    }

    this.activeBatches.delete(requestId);
    if (usage) this.callbacks.onUsage?.(usage, engineLabel);
    this.scheduleNext();
  }

  handleBatchError(requestId: string): void {
    const batch = this.activeBatches.get(requestId);
    if (!batch) return;
    this.consecutiveErrors++;
    for (const idx of batch.cueIndices) {
      const cue = this.cues[idx];
      if (cue && cue.status !== 'done') {
        cue.status = 'error';
        cue.translated = undefined;
        this.callbacks.onCueUpdated(idx, cue);
      }
    }
    this.activeBatches.delete(requestId);
    // 连续出错达到熔断阈值时暂停自动续发，防止 Key 失效/断网瞬间打穿整轨
    if (this.consecutiveErrors < MAX_CONSECUTIVE_ERRORS) {
      this.scheduleNext();
    }
  }

  cancelAll(): void {
    for (const [reqId, batch] of this.activeBatches) {
      this.callbacks.cancelBatch(reqId);
      this.resetBatchCuesToIdle(batch);
    }
    this.activeBatches.clear();
  }

  private scheduleNext(): void {
    if (this.paused || this.cues.length === 0) return;
    if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) return;

    while (this.activeBatches.size < MAX_CONCURRENT_SUBTITLE_BATCHES) {
      const next = this.pickNextBatch();
      if (!next) break;

      const requestId = `jx-yt-${Date.now()}-${this.reqSeq++}`;
      const items: BatchItemInput[] = [];
      for (const idx of next.indices) {
        const cue = this.cues[idx];
        cue.status = 'translating';
        items.push({ id: idx, text: cue.text });
      }

      const firstIdx = next.indices[0];
      const precedingLines: string[] = [];
      for (let i = Math.max(0, firstIdx - 2); i < firstIdx; i++) {
        const prev = this.cues[i];
        if (prev?.text) precedingLines.push(prev.text);
      }

      this.activeBatches.set(requestId, {
        requestId,
        cueIndices: next.indices,
        priority: next.priority,
      });

      this.callbacks.sendBatch({
        requestId,
        items,
        priority: next.priority,
        context: {
          pageTitle: this.videoTitle || undefined,
          preceding: precedingLines.length > 0 ? precedingLines.join(' ') : undefined,
        },
      });
    }
  }

  private pickNextBatch(): { indices: number[]; priority: number } | null {
    const n = this.cues.length;
    const isPending = (idx: number) => {
      const c = this.cues[idx];
      return Boolean(c && (!c.status || c.status === 'idle') && !c.translated);
    };

    // 1. 播放头紧急窗口（当前句及后续 4 句）：priority = 0
    const urgentIndices: number[] = [];
    for (
      let i = this.playheadIndex;
      i < Math.min(n, this.playheadIndex + URGENT_BATCH_SIZE);
      i++
    ) {
      if (isPending(i)) urgentIndices.push(i);
    }
    if (urgentIndices.length > 0) {
      if (urgentIndices[0] === this.playheadIndex && urgentIndices.length > 1) {
        return { indices: [urgentIndices[0]], priority: 0 };
      }
      return { indices: urgentIndices, priority: 0 };
    }

    const hasUrgentRunning = Array.from(this.activeBatches.values()).some(
      (b) => b.priority === 0,
    );
    if (hasUrgentRunning && this.activeBatches.size >= MAX_CONCURRENT_SUBTITLE_BATCHES - 1) {
      return null;
    }

    // 2. 有限前瞻窗口预取（播放头后最多 24 句，约 2–3 分钟）：priority = 10
    const forwardEnd = Math.min(n, this.playheadIndex + 1 + PREFETCH_LOOKAHEAD_CUES);
    const forward: number[] = [];
    for (let i = this.playheadIndex + 1; i < forwardEnd && forward.length < PREFETCH_BATCH_SIZE; i++) {
      if (isPending(i)) forward.push(i);
    }
    if (forward.length > 0) {
      return { indices: forward, priority: 10 };
    }

    // 3. 轻度回补播放头前 4 句（方便回看几秒，不再全轨回扫烧费）：priority = 15
    const backStart = Math.max(0, this.playheadIndex - PREFETCH_LOOKBEHIND_CUES);
    const backward: number[] = [];
    for (let i = backStart; i < this.playheadIndex && backward.length < PREFETCH_BATCH_SIZE; i++) {
      if (isPending(i)) backward.push(i);
    }
    if (backward.length > 0) {
      return { indices: backward, priority: 15 };
    }

    return null;
  }
}
