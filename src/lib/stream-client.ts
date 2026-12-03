/**
 * Shared long-lived `juxta-stream` port client used by webpage translation, YouTube subtitles,
 * selection popover, input-box translation, and the built-in PDF viewer.
 *
 * Handles lazy connection, automatic reconnect after MV3 service worker sleep, `AbortSignal`
 * forwarding (`CANCEL_BATCH`), and clean failure propagation on port disconnect.
 */
import { AbortedError, abortError } from '@/lib/http';
import { t } from '@/lib/i18n';
import {
  STREAM_PORT_NAME,
  createRequestId,
  type StreamPortEvent,
  type StreamPortRequest,
} from '@/lib/messaging';
import type {
  BatchItemInput,
  ItemUpdate,
  TargetLanguage,
  TextActionMode,
  TranslationContext,
  TranslationScene,
  UsageMetrics,
} from '@/types';

export interface BatchRequestOptions {
  items: BatchItemInput[];
  targetLang: TargetLanguage;
  priority?: number;
  context?: TranslationContext;
  scene?: TranslationScene;
  bypassCache?: boolean;
  signal?: AbortSignal;
  onItemUpdate: (update: ItemUpdate) => void;
}

export interface BatchResult {
  usage?: UsageMetrics;
  engineLabel?: string;
}

export interface TextActionOptions {
  mode: TextActionMode;
  text: string;
  context?: string;
  pageTitle?: string;
  targetLang: TargetLanguage;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
}

export interface SubtitleSegmentOptions {
  text: string;
  targetLang: TargetLanguage;
  videoTitle?: string;
  signal?: AbortSignal;
}

export interface SubtitleSegmentResult {
  sentences: string[];
  usage?: UsageMetrics;
}

interface PendingTask {
  handleEvent: (event: StreamPortEvent) => void;
  fail: (err: Error) => void;
  cleanup: () => void;
}

export interface StreamClient {
  translateBatch(options: BatchRequestOptions): Promise<BatchResult>;
  streamTextAction(options: TextActionOptions): Promise<BatchResult>;
  segmentSubtitles(options: SubtitleSegmentOptions): Promise<SubtitleSegmentResult>;
  cancelAll(): void;
  dispose(): void;
}

export function createStreamClient(
  connectPort: () => chrome.runtime.Port = () => chrome.runtime.connect({ name: STREAM_PORT_NAME }),
): StreamClient {
  let port: chrome.runtime.Port | null = null;
  const pending = new Map<string, PendingTask>();

  const failAll = (err: Error) => {
    const tasks = [...pending.values()];
    pending.clear();
    for (const task of tasks) {
      task.cleanup();
      task.fail(err);
    }
  };

  const ensurePort = (): chrome.runtime.Port => {
    if (port) return port;
    const nextPort = connectPort();
    nextPort.onMessage.addListener((raw: unknown) => {
      const event = raw as StreamPortEvent;
      if (!event || typeof event !== 'object' || typeof event.requestId !== 'string') return;
      pending.get(event.requestId)?.handleEvent(event);
    });
    nextPort.onDisconnect.addListener(() => {
      if (port === nextPort) port = null;
      failAll(new Error(t('error.disconnected')));
    });
    port = nextPort;
    return nextPort;
  };

  const sendSafe = (msg: StreamPortRequest): boolean => {
    try {
      ensurePort().postMessage(msg);
      return true;
    } catch {
      port = null;
      try {
        ensurePort().postMessage(msg);
        return true;
      } catch {
        return false;
      }
    }
  };

  const runRequest = <T>(
    prefix: string,
    signal: AbortSignal | undefined,
    buildMessage: (requestId: string) => StreamPortRequest,
    onEvent: (
      event: StreamPortEvent,
      resolve: (val: T) => void,
      reject: (err: Error) => void,
    ) => void,
  ): Promise<T> => {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const requestId = createRequestId(prefix);

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        if (!pending.has(requestId)) return;
        pending.delete(requestId);
        if (port) {
          try {
            port.postMessage({ type: 'CANCEL_BATCH', requestId } satisfies StreamPortRequest);
          } catch {
            // port already closed
          }
        }
        reject(abortError(signal));
      };

      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };

      const finishResolve = (val: T) => {
        if (!pending.delete(requestId)) return;
        cleanup();
        resolve(val);
      };

      const finishReject = (err: Error) => {
        if (!pending.delete(requestId)) return;
        cleanup();
        reject(err);
      };

      pending.set(requestId, {
        handleEvent: (event) => onEvent(event, finishResolve, finishReject),
        fail: reject,
        cleanup,
      });

      signal?.addEventListener('abort', onAbort, { once: true });

      if (!sendSafe(buildMessage(requestId))) {
        finishReject(new Error(t('error.disconnected')));
      }
    });
  };

  return {
    translateBatch(opts) {
      if (opts.items.length === 0) return Promise.resolve({});
      return runRequest<BatchResult>(
        'jx-batch',
        opts.signal,
        (requestId) => ({
          type: 'TRANSLATE_BATCH',
          requestId,
          items: opts.items,
          targetLang: opts.targetLang,
          priority: opts.priority,
          context: opts.context,
          scene: opts.scene,
          bypassCache: opts.bypassCache,
        }),
        (event, resolve, reject) => {
          if (event.type === 'ITEM_UPDATE') {
            opts.onItemUpdate({ id: event.id, text: event.text, done: event.done });
          } else if (event.type === 'BATCH_DONE') {
            resolve({ usage: event.usage, engineLabel: event.engineLabel });
          } else if (event.type === 'BATCH_ERROR') {
            reject(new Error(event.error));
          }
        },
      );
    },

    streamTextAction(opts) {
      return runRequest<BatchResult>(
        'jx-act',
        opts.signal,
        (requestId) => ({
          type: 'STREAM_TEXT_ACTION',
          requestId,
          mode: opts.mode,
          text: opts.text,
          context: opts.context,
          pageTitle: opts.pageTitle,
          targetLang: opts.targetLang,
        }),
        (event, resolve, reject) => {
          if (event.type === 'TEXT_DELTA') {
            opts.onDelta(event.delta);
          } else if (event.type === 'TEXT_DONE') {
            resolve({ usage: event.usage, engineLabel: event.engineLabel });
          } else if (event.type === 'TEXT_ERROR') {
            reject(new Error(event.error));
          }
        },
      );
    },

    segmentSubtitles(opts) {
      return runRequest<SubtitleSegmentResult>(
        'jx-seg',
        opts.signal,
        (requestId) => ({
          type: 'SEGMENT_SUBTITLES_LLM',
          requestId,
          text: opts.text,
          targetLang: opts.targetLang,
          videoTitle: opts.videoTitle,
        }),
        (event, resolve, reject) => {
          if (event.type === 'SEGMENT_DONE') {
            resolve({ sentences: event.sentences, usage: event.usage });
          } else if (event.type === 'SEGMENT_ERROR') {
            reject(new Error(event.error));
          }
        },
      );
    },

    cancelAll() {
      if (port) {
        for (const requestId of pending.keys()) {
          try {
            port.postMessage({ type: 'CANCEL_BATCH', requestId } satisfies StreamPortRequest);
          } catch {
            // ignore
          }
        }
      }
      failAll(new AbortedError());
    },

    dispose() {
      this.cancelAll();
      if (port) {
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        port = null;
      }
    },
  };
}
