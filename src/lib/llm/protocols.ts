import type {
  ProviderApiFormat,
  ProviderModelOption,
  ProviderProfile,
} from '@/types';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface BodyOptions {
  stream: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Drop temperature / max tokens for reasoning models that reject them. */
  omitSamplingParams?: boolean;
}

export interface StreamEvent {
  delta?: string;
  usage?: Partial<TokenUsage>;
  done?: boolean;
}

export interface ProtocolAdapter {
  buildBody(profile: ProviderProfile, messages: ChatMessage[], options: BodyOptions): Record<string, unknown>;
  readStreamEvent(json: unknown): StreamEvent;
  readResponse(json: unknown): { text: string; usage?: TokenUsage };
  readModels(json: unknown): ProviderModelOption[];
}

const RESERVED_BODY_KEYS = new Set([
  'messages',
  'contents',
  'stream',
  'system',
  'systemInstruction',
  'model',
]);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function extraBodyOf(profile: ProviderProfile): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!profile.extraBody || typeof profile.extraBody !== 'object') return out;
  for (const [key, value] of Object.entries(profile.extraBody)) {
    if (!Object.hasOwn(profile.extraBody, key)) continue;
    if (!RESERVED_BODY_KEYS.has(key) && !UNSAFE_KEYS.has(key)) out[key] = value;
  }
  return out;
}

function splitSystem(messages: ChatMessage[]): {
  system: string;
  conversation: Array<{ role: 'user' | 'assistant'; content: string }>;
} {
  const system: string[] = [];
  const conversation: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const m of messages) {
    if (m.role === 'system') system.push(m.content);
    else conversation.push({ role: m.role, content: m.content });
  }
  if (conversation.length === 0) conversation.push({ role: 'user', content: system.join('\n') || 'OK' });
  return { system: system.join('\n\n'), conversation };
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function readUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const prompt = num(u.prompt_tokens) ?? num(u.input_tokens) ?? num(u.promptTokenCount);
  const completion = num(u.completion_tokens) ?? num(u.output_tokens) ?? num(u.candidatesTokenCount);
  if (prompt === undefined && completion === undefined) return undefined;
  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: num(u.total_tokens) ?? num(u.totalTokenCount) ?? promptTokens + completionTokens,
  };
}

export function readInlineError(json: unknown): string | undefined {
  if (!json || typeof json !== 'object') return undefined;
  const err = (json as { error?: { message?: unknown } | string }).error;
  if (!err) return undefined;
  if (typeof err === 'string') return err;
  return typeof err.message === 'string' && err.message ? err.message : 'Upstream error';
}

function perTokenToPerMillion(raw: unknown): number | undefined {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? Number((value * 1_000_000).toFixed(4)) : undefined;
}

const openai: ProtocolAdapter = {
  buildBody(profile, messages, options) {
    const body: Record<string, unknown> = {
      ...extraBodyOf(profile),
      model: profile.model.trim(),
      messages,
      stream: options.stream,
    };
    if (!options.omitSamplingParams) {
      if (options.temperature !== undefined) body.temperature = options.temperature;
      if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
    }
    return body;
  },
  readStreamEvent(json) {
    const data = json as {
      choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }>;
      usage?: unknown;
    };
    const choice = data.choices?.[0];
    const content = choice?.delta?.content ?? choice?.message?.content;
    return {
      delta: typeof content === 'string' && content ? content : undefined,
      usage: readUsage(data.usage),
    };
  },
  readResponse(json) {
    const data = json as { choices?: Array<{ message?: { content?: unknown } }>; usage?: unknown };
    const content = data.choices?.[0]?.message?.content;
    return { text: typeof content === 'string' ? content : '', usage: readUsage(data.usage) };
  },
  readModels(json) {
    const data = (json as {
      data?: Array<{
        id?: string;
        name?: string;
        display_name?: string;
        pricing?: { prompt?: unknown; completion?: unknown };
      }>;
    }).data;
    if (!Array.isArray(data)) return [];
    return data
      .filter((item) => typeof item.id === 'string' && item.id)
      .map((item) => ({
        id: item.id as string,
        name: item.name || item.display_name,
        inputPricePerMillion: perTokenToPerMillion(item.pricing?.prompt),
        outputPricePerMillion: perTokenToPerMillion(item.pricing?.completion),
      }));
  },
};

const anthropic: ProtocolAdapter = {
  buildBody(profile, messages, options) {
    const { system, conversation } = splitSystem(messages);
    const body: Record<string, unknown> = {
      ...extraBodyOf(profile),
      model: profile.model.trim(),
      // Anthropic Messages API mandates max_tokens
      max_tokens: options.maxTokens ?? 4096,
      messages: conversation,
      stream: options.stream,
    };
    if (system) body.system = system;
    if (!options.omitSamplingParams && options.temperature !== undefined) {
      body.temperature = options.temperature;
    }
    return body;
  },
  readStreamEvent(json) {
    const data = json as {
      type?: string;
      delta?: { text?: unknown };
      message?: { usage?: Record<string, unknown> };
      usage?: Record<string, unknown>;
    };
    const event: StreamEvent = {};
    if (data.type === 'content_block_delta' && typeof data.delta?.text === 'string' && data.delta.text) {
      event.delta = data.delta.text;
    }
    const usage =
      data.type === 'message_start'
        ? data.message?.usage
        : data.type === 'message_delta'
          ? data.usage
          : undefined;
    if (usage) {
      event.usage = { promptTokens: num(usage.input_tokens), completionTokens: num(usage.output_tokens) };
    }
    if (data.type === 'message_stop') event.done = true;
    return event;
  },
  readResponse(json) {
    const data = json as { content?: Array<{ type?: string; text?: unknown }>; usage?: unknown };
    const text = (data.content ?? [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('');
    return { text, usage: readUsage(data.usage) };
  },
  readModels: (json) => openai.readModels(json),
};

const gemini: ProtocolAdapter = {
  buildBody(profile, messages, options) {
    const { system, conversation } = splitSystem(messages);
    const extra = extraBodyOf(profile);
    const body: Record<string, unknown> = {
      ...extra,
      contents: conversation.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const rawGenConfig = extra.generationConfig;
    const generationConfig: Record<string, unknown> = {};
    if (rawGenConfig && typeof rawGenConfig === 'object' && !Array.isArray(rawGenConfig)) {
      for (const [k, v] of Object.entries(rawGenConfig as Record<string, unknown>)) {
        if (Object.hasOwn(rawGenConfig, k) && !UNSAFE_KEYS.has(k)) generationConfig[k] = v;
      }
    }
    if (!options.omitSamplingParams) {
      if (options.temperature !== undefined) generationConfig.temperature = options.temperature;
      if (options.maxTokens !== undefined) generationConfig.maxOutputTokens = options.maxTokens;
    }
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
    return body;
  },
  readStreamEvent(json) {
    const data = json as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
      usageMetadata?: unknown;
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const delta = parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
    return { delta: delta || undefined, usage: readUsage(data.usageMetadata) };
  },
  readResponse(json) {
    const event = gemini.readStreamEvent(json);
    return { text: event.delta ?? '', usage: readUsage((json as { usageMetadata?: unknown }).usageMetadata) };
  },
  readModels(json) {
    const models = (json as { models?: Array<{ name?: string; displayName?: string }> }).models;
    if (!Array.isArray(models)) return [];
    return models
      .filter((item) => typeof item.name === 'string' && item.name)
      .map((item) => ({ id: (item.name as string).replace(/^models\//, ''), name: item.displayName }));
  },
};

const ADAPTERS: Record<ProviderApiFormat, ProtocolAdapter> = { openai, anthropic, gemini };

export function protocolFor(profile: ProviderProfile): ProtocolAdapter {
  return ADAPTERS[profile.apiFormat ?? 'openai'] ?? openai;
}

export interface SseParseResult {
  deltas: string[];
  done: boolean;
  remainder: string;
  usage?: TokenUsage;
  streamError?: string;
}

export function mergeTokenUsage(
  prev: TokenUsage | undefined,
  next: Partial<TokenUsage> | undefined,
): TokenUsage | undefined {
  if (!next || (next.promptTokens === undefined && next.completionTokens === undefined && next.totalTokens === undefined)) {
    return prev;
  }
  const promptTokens = next.promptTokens || prev?.promptTokens || 0;
  const completionTokens = next.completionTokens || prev?.completionTokens || 0;
  return { promptTokens, completionTokens, totalTokens: next.totalTokens || promptTokens + completionTokens };
}

export function parseSseChunk(adapter: ProtocolAdapter, buffer: string): SseParseResult {
  const lines = buffer.split(/\r?\n/);
  const remainder = lines.pop() ?? '';
  const result: SseParseResult = { deltas: [], done: false, remainder };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === '[DONE]') {
      result.done = true;
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch {
      continue;
    }
    const inlineError = readInlineError(json);
    if (inlineError) {
      result.streamError = inlineError;
      continue;
    }
    const event = adapter.readStreamEvent(json);
    if (event.delta) result.deltas.push(event.delta);
    result.usage = mergeTokenUsage(result.usage, event.usage);
    if (event.done) result.done = true;
  }
  return result;
}

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

/**
 * Strip `<think>...</think>` blocks emitted inside `content` by reasoning gateways
 * (e.g. DeepSeek-R1, Qwen3, vLLM/SGLang deployments) without delaying normal non-thinking streams.
 */
export class ThinkBlockFilter {
  private buffer = '';
  private inThink = false;
  private checkedLeading = false;

  push(chunk: string): string {
    if (!chunk) return '';
    this.buffer += chunk;
    let out = '';

    while (this.buffer.length > 0) {
      if (this.inThink) {
        const closeIdx = this.buffer.toLowerCase().indexOf(THINK_CLOSE);
        if (closeIdx === -1) {
          // Hold back up to the length of `</think>` in case the tag straddles chunks
          if (this.buffer.length > THINK_CLOSE.length) {
            this.buffer = this.buffer.slice(-THINK_CLOSE.length);
          }
          break;
        }
        this.buffer = this.buffer.slice(closeIdx + THINK_CLOSE.length).replace(/^\s+/, '');
        this.inThink = false;
        this.checkedLeading = false;
        continue;
      }

      if (!this.checkedLeading) {
        const trimmed = this.buffer.trimStart();
        if (!trimmed) {
          this.buffer = '';
          break;
        }
        const lower = trimmed.toLowerCase();
        if (lower.startsWith(THINK_OPEN)) {
          this.buffer = trimmed.slice(THINK_OPEN.length);
          this.inThink = true;
          continue;
        }
        if (THINK_OPEN.startsWith(lower)) {
          // Partial `<th` prefix at very start — wait for next chunk
          this.buffer = trimmed;
          break;
        }
        this.checkedLeading = true;
      }

      out += this.buffer;
      this.buffer = '';
    }

    return out;
  }

  flush(): string {
    if (this.inThink) {
      this.buffer = '';
      this.inThink = false;
      return '';
    }
    const rest = this.buffer;
    this.buffer = '';
    return rest;
  }
}

export function stripThinkBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>\s*/gi, '').trim();
}
