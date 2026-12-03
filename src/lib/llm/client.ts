import {
  HttpError,
  NetworkError,
  SafeUserError,
  abortError,
  isRetryableError,
  parseRetryAfterMs,
  readErrorDetail,
  sleep,
} from '@/lib/http';
import { t } from '@/lib/i18n';
import {
  assertSafeKeyTransport,
  buildEndpointUrl,
  buildModelsUrl,
  buildProviderHeaders,
  hasCredentialTransport,
} from '@/lib/llm/transport';
import {
  ThinkBlockFilter,
  mergeTokenUsage,
  parseSseChunk,
  protocolFor,
  readInlineError,
  stripThinkBlocks,
  type ChatMessage,
  type TokenUsage,
} from '@/lib/llm/protocols';
import { profileRequiresApiKey } from '@/lib/translation/engine';
import { estimateCostUsd, estimateTextTokens } from '@/lib/translation/usage';
import type { FetchModelsResult, ProviderProfile, TestConnectionResult } from '@/types';

export type { ChatMessage } from '@/lib/llm/protocols';

const MAX_STREAM_DURATION_MS = 180_000;
const MAX_RESPONSE_CHARS = 1_000_000;

export interface StreamCompletionOptions {
  profile: ProviderProfile;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  idleTimeoutMs?: number;
  maxDurationMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  onUsage?: (usage: StreamCompletionUsage) => void;
}

export interface StreamCompletionUsage extends TokenUsage {
  estimatedCostUsd: number;
  estimated: boolean;
}

function rejectsSamplingParams(err: unknown): boolean {
  return (
    err instanceof HttpError &&
    err.status === 400 &&
    /temperature|max_tokens|max_completion_tokens|unsupported/i.test(err.detail ?? '')
  );
}

function assertProfileUsable(profile: ProviderProfile): void {
  if (profileRequiresApiKey(profile) && !profile.apiKey.trim()) {
    throw new SafeUserError(t('error.profile.noKey', { name: profile.name }));
  }
  if (!profile.model.trim()) {
    throw new SafeUserError(t('error.profile.noModel', { name: profile.name }));
  }
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw new HttpError(response.status, {
      detail: await readErrorDetail(response),
      retryAfterMs: parseRetryAfterMs(response),
    });
  }
  return response;
}

async function streamOnce(
  url: string,
  headers: Record<string, string>,
  options: StreamCompletionOptions,
  omitSamplingParams: boolean,
  onEmit: (delta: string) => void,
): Promise<TokenUsage | undefined> {
  const {
    profile,
    messages,
    temperature = 0.2,
    idleTimeoutMs = 45_000,
    maxDurationMs = MAX_STREAM_DURATION_MS,
    signal,
  } = options;
  const adapter = protocolFor(profile);
  const body = adapter.buildBody(profile, messages, {
    stream: true,
    temperature,
    maxTokens: options.maxTokens,
    omitSamplingParams,
  });

  const controller = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const totalTimer = setTimeout(
    () => controller.abort(new NetworkError(t('error.timeout'), { timeout: true })),
    maxDurationMs,
  );
  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () => controller.abort(new NetworkError(t('error.timeout'), { timeout: true })),
      idleTimeoutMs,
    );
  };
  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) {
    clearTimeout(totalTimer);
    throw abortError(signal);
  }
  signal?.addEventListener('abort', forwardAbort, { once: true });
  resetIdleTimer();

  let usage: TokenUsage | undefined;
  let receivedChars = 0;
  const thinkFilter = new ThinkBlockFilter();
  const emitFiltered = (raw: string) => {
    const cleaned = thinkFilter.push(raw);
    if (cleaned) onEmit(cleaned);
  };

  try {
    const response = await postJson(url, headers, body, controller.signal);

    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      const json: unknown = await response.json();
      const inlineError = readInlineError(json);
      if (inlineError) throw new Error(inlineError);
      const result = adapter.readResponse(json);
      const cleaned = stripThinkBlocks(result.text);
      if (cleaned) onEmit(cleaned);
      return result.usage;
    }

    if (!response.body) throw new Error(t('error.emptyResponse'));
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    const consume = (chunk: string): boolean => {
      receivedChars += chunk.length;
      if (receivedChars > MAX_RESPONSE_CHARS) {
        throw new SafeUserError(t('error.page.tooLarge'));
      }
      const parsed = parseSseChunk(adapter, chunk);
      buffer = parsed.remainder;
      usage = mergeTokenUsage(usage, parsed.usage);
      if (parsed.streamError) throw new Error(parsed.streamError);
      for (const delta of parsed.deltas) emitFiltered(delta);
      return parsed.done;
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleTimer();
        const nextChunk = decoder.decode(value, { stream: true });
        if (consume(buffer + nextChunk)) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
      const tail = buffer + decoder.decode();
      if (tail.trim()) consume(`${tail}\n`);
      const flushed = thinkFilter.flush();
      if (flushed) onEmit(flushed);
    } finally {
      reader.releaseLock();
    }
    return usage;
  } catch (err) {
    if (controller.signal.aborted) throw abortError(controller.signal);
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

export async function streamChatCompletion(options: StreamCompletionOptions): Promise<void> {
  const { profile, messages, maxRetries = 2, retryBaseDelayMs = 800, signal, onDelta, onUsage } = options;
  assertProfileUsable(profile);
  const url = buildEndpointUrl(profile, true);
  assertSafeKeyTransport(url, hasCredentialTransport(profile));
  const headers = buildProviderHeaders(profile, url);

  let emittedText = '';
  let omitSamplingParams = false;
  for (let attempt = 0; ; attempt++) {
    let emitted = false;
    try {
      const usage = await streamOnce(url, headers, options, omitSamplingParams, (delta) => {
        emitted = true;
        emittedText += delta;
        onDelta(delta);
      });
      if (onUsage) {
        const final = usage ?? {
          promptTokens: estimateTextTokens(messages.map((m) => m.content).join('\n')),
          completionTokens: estimateTextTokens(emittedText),
          totalTokens: 0,
        };
        if (!usage) final.totalTokens = final.promptTokens + final.completionTokens;
        onUsage({
          ...final,
          estimatedCostUsd: estimateCostUsd(profile, final.promptTokens, final.completionTokens),
          estimated: !usage,
        });
      }
      return;
    } catch (err) {
      if (emitted || signal?.aborted) throw err;
      if (!omitSamplingParams && rejectsSamplingParams(err)) {
        omitSamplingParams = true;
        continue;
      }
      if (attempt >= maxRetries || !isRetryableError(err)) throw err;
      const retryAfter = err instanceof HttpError ? err.retryAfterMs : undefined;
      await sleep(retryAfter ?? retryBaseDelayMs * 2 ** attempt + Math.round(Math.random() * 250), signal);
    }
  }
}

function describeFailure(err: unknown, timeoutSeconds: number): string {
  if (err instanceof Error && err.name === 'AbortError') {
    return t('error.connectionTimeout', { seconds: timeoutSeconds });
  }
  return err instanceof Error ? err.message : String(err);
}

/** Send a tiny prompt and report latency. Only callable from the privileged Options page. */
export async function testProviderConnection(profile: ProviderProfile): Promise<TestConnectionResult> {
  const start = Date.now();
  try {
    assertProfileUsable(profile);
    const adapter = protocolFor(profile);
    const url = buildEndpointUrl(profile, false);
    assertSafeKeyTransport(url, hasCredentialTransport(profile));
    const headers = buildProviderHeaders(profile, url);
    const messages: ChatMessage[] = [{ role: 'user', content: 'Reply with OK only.' }];

    const request = async (omitSamplingParams: boolean) => {
      const signal = AbortSignal.timeout(15_000);
      const body = adapter.buildBody(profile, messages, {
        stream: false,
        temperature: 0,
        maxTokens: 32,
        omitSamplingParams,
      });
      return postJson(url, headers, body, signal);
    };

    let response: Response;
    try {
      response = await request(false);
    } catch (err) {
      if (!rejectsSamplingParams(err)) throw err;
      response = await request(true);
    }

    const json: unknown = await response.json();
    const latencyMs = Date.now() - start;
    const inlineError = readInlineError(json);
    if (inlineError) return { ok: false, latencyMs, error: inlineError };
    const { text } = adapter.readResponse(json);
    const cleaned = stripThinkBlocks(text);
    return { ok: true, latencyMs, reply: cleaned || t('llm.test.emptyReplyOk') };
  } catch (err) {
    const error =
      err instanceof Error && err.name === 'TimeoutError'
        ? t('error.connectionTimeout', { seconds: 15 })
        : describeFailure(err, 15);
    return { ok: false, latencyMs: Date.now() - start, error };
  }
}

/** List models from OpenAI-compatible, Anthropic or Gemini endpoints. Only callable from Options. */
export async function fetchProviderModels(profile: ProviderProfile): Promise<FetchModelsResult> {
  try {
    const url = buildModelsUrl(profile);
    assertSafeKeyTransport(url, hasCredentialTransport(profile));
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      headers: buildProviderHeaders(profile, url),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) {
      const error = new HttpError(response.status, { detail: await readErrorDetail(response) });
      return { ok: false, models: [], error: error.message };
    }
    const models = protocolFor(profile)
      .readModels(await response.json())
      .sort((a, b) => a.id.localeCompare(b.id));
    if (models.length === 0) return { ok: false, models: [], error: t('error.models.empty') };
    return { ok: true, models };
  } catch (err) {
    const error =
      err instanceof Error && err.name === 'TimeoutError'
        ? t('error.models.timeout', { seconds: 25 })
        : describeFailure(err, 25);
    return { ok: false, models: [], error };
  }
}
