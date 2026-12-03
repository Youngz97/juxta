import { describe, expect, it } from 'vitest';
import type { StreamPortEvent, StreamPortRequest } from '@/lib/messaging';
import { createStreamClient } from '@/lib/stream-client';

function createMockPort() {
  const msgListeners: Array<(msg: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const sent: StreamPortRequest[] = [];
  let disconnected = false;

  const port = {
    name: 'juxta-stream',
    postMessage(msg: StreamPortRequest) {
      if (disconnected) throw new Error('Port closed');
      sent.push(msg);
    },
    disconnect() {
      disconnected = true;
    },
    onMessage: {
      addListener(fn: (msg: unknown) => void) {
        msgListeners.push(fn);
      },
    },
    onDisconnect: {
      addListener(fn: () => void) {
        disconnectListeners.push(fn);
      },
    },
  } as unknown as chrome.runtime.Port;

  return {
    port,
    sent,
    emit(event: StreamPortEvent) {
      for (const fn of msgListeners) fn(event);
    },
    drop() {
      disconnected = true;
      for (const fn of disconnectListeners) fn();
    },
  };
}

describe('createStreamClient', () => {
  it('streams batch updates, forwards AbortSignal cancellation, and reconnects after disconnect', async () => {
    const ports: ReturnType<typeof createMockPort>[] = [];
    const client = createStreamClient(() => {
      const mock = createMockPort();
      ports.push(mock);
      return mock.port;
    });

    const updates: Array<{ id: number; text: string; done: boolean }> = [];
    const batchPromise = client.translateBatch({
      items: [{ id: 1, text: 'Hello' }],
      targetLang: 'zh-CN',
      onItemUpdate: (u) => updates.push(u),
    });

    expect(ports).toHaveLength(1);
    const req1 = ports[0].sent[0];
    expect(req1.type).toBe('TRANSLATE_BATCH');

    ports[0].emit({ type: 'ITEM_UPDATE', requestId: req1.requestId, id: 1, text: '你好', done: true });
    ports[0].emit({ type: 'BATCH_DONE', requestId: req1.requestId, engineLabel: 'DeepSeek' });

    const res = await batchPromise;
    expect(updates).toEqual([{ id: 1, text: '你好', done: true }]);
    expect(res.engineLabel).toBe('DeepSeek');

    // AbortSignal sends CANCEL_BATCH
    const abortCtrl = new AbortController();
    const abortedPromise = client.streamTextAction({
      mode: 'translate',
      text: 'Test',
      targetLang: 'zh-CN',
      signal: abortCtrl.signal,
      onDelta: () => {},
    });
    abortCtrl.abort();
    await expect(abortedPromise).rejects.toThrow();
    expect(ports[0].sent.at(-1)?.type).toBe('CANCEL_BATCH');

    // Service worker sleep disconnect fails pending work and reconnects on next call
    const droppedPromise = client.segmentSubtitles({
      text: 'hello world',
      targetLang: 'zh-CN',
    });
    ports[0].drop();
    await expect(droppedPromise).rejects.toThrow();

    const recoveredPromise = client.segmentSubtitles({
      text: 'hello again',
      targetLang: 'zh-CN',
    });
    expect(ports).toHaveLength(2);
    const req2 = ports[1].sent[0];
    ports[1].emit({ type: 'SEGMENT_DONE', requestId: req2.requestId, sentences: ['hello again'] });
    expect((await recoveredPromise).sentences).toEqual(['hello again']);
  });
});
