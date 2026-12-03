import { describe, expect, it } from 'vitest';
import {
  SubtitleTranslationScheduler,
  type SubtitleBatchRequest,
} from '@/lib/subtitles/scheduler';
import type { SubtitleCue } from '@/lib/subtitles/segmenter';

function makeCues(count: number): SubtitleCue[] {
  return Array.from({ length: count }, (_, i) => ({
    index: i,
    startMs: i * 3000,
    endMs: i * 3000 + 2500,
    text: `Sentence number ${i} about neural networks.`,
    status: 'idle' as const,
  }));
}

describe('SubtitleTranslationScheduler', () => {
  it('prioritizes playhead window (priority 0) and cancels background prefetch on seek', () => {
    const sent: SubtitleBatchRequest[] = [];
    const cancelled: string[] = [];

    const scheduler = new SubtitleTranslationScheduler({
      sendBatch: (req) => sent.push(req),
      cancelBatch: (id) => cancelled.push(id),
      onCueUpdated: () => {},
    });

    const cues = makeCues(30);
    scheduler.setTrack(cues, 'Deep Dive into LLMs', 0);

    // The current cue goes alone first, then the rest of the urgent window [1..4], both priority 0
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent[0].priority).toBe(0);
    expect(sent[0].items.map((i) => i.id)).toEqual([0]);
    expect(sent[1].priority).toBe(0);
    expect(sent[1].items.map((i) => i.id)).toEqual([1, 2, 3, 4]);

    // Finish urgent batches so background prefetch starts at priority 10
    for (const batch of sent.slice(0, 2)) {
      for (const item of batch.items) {
        scheduler.handleItemUpdate(batch.requestId, item.id, `译:${item.id}`, true);
      }
      scheduler.handleBatchDone(batch.requestId);
    }

    const prefetchBatches = sent.filter((s) => s.priority >= 10);
    expect(prefetchBatches.length).toBeGreaterThanOrEqual(1);

    // User seeks to cue 22 -> background prefetch is cancelled and [22..26] fires immediately at priority 0!
    const beforeSeekCount = sent.length;
    scheduler.onSeekToIndex(22);

    expect(cancelled.length).toBeGreaterThanOrEqual(1);
    const seekBatch = sent[beforeSeekCount];
    expect(seekBatch).toBeDefined();
    expect(seekBatch.priority).toBe(0);
    expect(seekBatch.items.map((i) => i.id)).toEqual([22]);
    expect(sent[beforeSeekCount + 1].items.map((i) => i.id)).toEqual([23, 24, 25, 26]);
    expect(seekBatch.context?.preceding).toContain('Sentence number 20');
    expect(seekBatch.context?.preceding).toContain('Sentence number 21');
  });

  it('bounds background prefetch to the lookahead window instead of translating entire long videos', () => {
    const sent: SubtitleBatchRequest[] = [];
    const scheduler = new SubtitleTranslationScheduler({
      sendBatch: (req) => sent.push(req),
      cancelBatch: () => {},
      onCueUpdated: () => {},
    });

    const cues = makeCues(120);
    scheduler.setTrack(cues, 'Three-Hour Lecture', 0);

    // 不断完成已派发批次，直到调度器自然停下（最多跑 50 轮保护）
    let cursor = 0;
    let guard = 0;
    while (cursor < sent.length && guard++ < 50) {
      const batch = sent[cursor++];
      for (const item of batch.items) {
        scheduler.handleItemUpdate(batch.requestId, item.id, `译:${item.id}`, true);
      }
      scheduler.handleBatchDone(batch.requestId);
    }

    const translatedIds = sent.flatMap((b) => b.items.map((i) => i.id));
    expect(Math.max(...translatedIds)).toBeLessThanOrEqual(24);
    expect(cues[60].status).toBe('idle');
    expect(cues[119].status).toBe('idle');
  });

  it('resets partial translating cues back to idle on cancelAll/seek and trips circuit breaker after 3 errors', () => {
    const sent: SubtitleBatchRequest[] = [];
    const scheduler = new SubtitleTranslationScheduler({
      sendBatch: (req) => sent.push(req),
      cancelBatch: () => {},
      onCueUpdated: () => {},
    });

    const cues = makeCues(40);
    scheduler.setTrack(cues, 'Error Recovery Test', 0);

    // 给 cue 0 写入一半流式译文，然后 cancelAll -> 必须清掉半截译文并回退为 idle
    const firstBatch = sent[0];
    scheduler.handleItemUpdate(firstBatch.requestId, 0, '半截译', false);
    expect(cues[0].status).toBe('translating');
    expect(cues[0].translated).toBe('半截译');

    scheduler.cancelAll();
    expect(cues[0].status).toBe('idle');
    expect(cues[0].translated).toBeUndefined();

    // 连续 3 次报错后触发熔断，不再继续无休止派发批次
    scheduler.onSeekToIndex(10);
    const errBatch1 = sent[sent.length - 2];
    const errBatch2 = sent[sent.length - 1];
    scheduler.handleBatchError(errBatch1.requestId);
    scheduler.handleBatchError(errBatch2.requestId);
    const errBatch3 = sent[sent.length - 1];
    const countBeforeTrip = sent.length;
    scheduler.handleBatchError(errBatch3.requestId);
    expect(sent.length).toBe(countBeforeTrip);

    // 用户手动跳转后熔断器复位，恢复派发
    scheduler.onSeekToIndex(20);
    expect(sent.length).toBeGreaterThan(countBeforeTrip);
    expect(sent[sent.length - 1].items.some((i) => i.id === 21 || i.id === 20)).toBe(true);
  });

  it('stays completely silent after pause() even on playhead advance or seek until setTrack() resumes', () => {
    const sent: SubtitleBatchRequest[] = [];
    const cancelled: string[] = [];
    const scheduler = new SubtitleTranslationScheduler({
      sendBatch: (req) => sent.push(req),
      cancelBatch: (id) => cancelled.push(id),
      onCueUpdated: () => {},
    });

    const cues = makeCues(30);
    scheduler.setTrack(cues, 'Paused Test', 0);
    const beforePause = sent.length;
    expect(beforePause).toBeGreaterThan(0);

    scheduler.pause();
    expect(cancelled.length).toBeGreaterThan(0);

    // Subsequent video playback and seeking must not dispatch any batches while paused
    scheduler.updatePlayheadIndex(5);
    scheduler.onSeekToIndex(15);
    expect(sent.length).toBe(beforePause);

    // Explicit re-enable via setTrack resumes scheduling
    scheduler.setTrack(cues, 'Paused Test', 15);
    expect(sent.length).toBeGreaterThan(beforePause);
  });
});
