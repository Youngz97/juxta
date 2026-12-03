import { describe, expect, it, vi } from 'vitest';
import {
  MAX_FREE_BATCH_CHARS,
  MAX_FREE_BATCH_ITEMS,
  chunkTexts,
  createFreeEngineClient,
  getFreeEngineCacheScope,
  parseGoogleBatchResponse,
  parseGoogleSingleResponse,
  parseMicrosoftResponse,
  prepareTextForFreeEngine,
  restoreFreeEngineOutput,
  type FetchLike,
} from '@/lib/free-engines/web-engines';
import type { ItemUpdate } from '@/lib/translation/service';
import type { ProviderProfile } from '@/types';

const profile: ProviderProfile = { id: 'p', name: 'p', baseUrl: '', apiKey: '', model: '' };

function msResponse(texts: string[]): string {
  return JSON.stringify(
    texts.map((text) => ({
      detectedLanguage: { language: 'en', score: 1 },
      translations: [{ text, to: 'zh-Hans' }],
    })),
  );
}

/** 模拟 fetch：按调用顺序返回预设响应，并记录请求 */
function mockFetch(
  handler: (url: string, init: RequestInit) => { status?: number; body: string },
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: FetchLike = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const { status = 200, body } = handler(url, init);
    return new Response(body, { status });
  });
  return { fetchImpl, calls };
}

function collect() {
  const updates: ItemUpdate[] = [];
  return { updates, onUpdate: (u: ItemUpdate) => updates.push(u) };
}

describe('placeholder protect / restore', () => {
  it('strips link markers but keeps link text and code tokens', () => {
    const prepared = prepareTextForFreeEngine('See {{L0}}the docs{{/L0}} and run {{C0}} then {{C1}}.');
    expect(prepared.text).toBe('See the docs and run {{C0}} then {{C1}}.');
    expect(prepared.codeTokens).toEqual(['{{C0}}', '{{C1}}']);
  });

  it('keeps exact tokens untouched', () => {
    expect(restoreFreeEngineOutput('使用 {{C0}} 函数解析 {{C1}} 的值。', ['{{C0}}', '{{C1}}'])).toBe(
      '使用 {{C0}} 函数解析 {{C1}} 的值。',
    );
  });

  it('repairs tokens mangled by the engine', () => {
    const tokens = ['{{C0}}', '{{C1}}', '{{C2}}', '{{C3}}', '{{C4}}'];
    const out = restoreFreeEngineOutput('A {C0}} B {{{C1}} C ｛｛C2｝｝ D {{ c3 }} E C4}}', tokens);
    expect(out).toBe('A {{C0}} B {{C1}} C {{C2}} D {{C3}} E {{C4}}');
  });

  it('appends missing tokens so code is never silently dropped', () => {
    expect(restoreFreeEngineOutput('调用函数然后返回。', ['{{C0}}', '{{C1}}'])).toBe(
      '调用函数然后返回。 {{C0}} {{C1}}',
    );
    expect(restoreFreeEngineOutput('调用 {{C1}}。', ['{{C0}}', '{{C1}}'])).toBe('调用 {{C1}}。 {{C0}}');
  });

  it('drops duplicated tokens and leaves unknown numbers alone', () => {
    expect(restoreFreeEngineOutput('{{C0}} 和 {{C0}}', ['{{C0}}'])).toBe('{{C0}} 和');
    expect(restoreFreeEngineOutput('{C7}} 值', ['{{C0}}'])).toBe('{C7}} 值 {{C0}}');
  });

  it('does not treat ordinary words ending in c+digit as tokens', () => {
    expect(restoreFreeEngineOutput('abc1} 与 {{C1}}', ['{{C1}}'])).toBe('abc1} 与 {{C1}}');
  });

  it('removes stray link markers from the output', () => {
    expect(restoreFreeEngineOutput('{{L0}}链接{{/L0}}文字', [])).toBe('链接文字');
  });
});

describe('chunkTexts', () => {
  it('splits by item count', () => {
    const texts = Array.from({ length: MAX_FREE_BATCH_ITEMS + 3 }, () => 'a');
    const chunks = chunkTexts(texts);
    expect(chunks.map((c) => c.length)).toEqual([MAX_FREE_BATCH_ITEMS, 3]);
  });

  it('splits by char budget and keeps oversized items alone', () => {
    const big = 'x'.repeat(MAX_FREE_BATCH_CHARS + 10);
    const chunks = chunkTexts(['a'.repeat(3000), 'b'.repeat(3000), big, 'c']);
    expect(chunks).toEqual([[0], [1], [2], [3]]);
  });
});

describe('response parsing', () => {
  it('parses Microsoft responses in order', () => {
    expect(parseMicrosoftResponse(msResponse(['你好', '世界']), 2)).toEqual(['你好', '世界']);
  });

  it('rejects malformed or mismatched Microsoft responses', () => {
    expect(() => parseMicrosoftResponse('<html>', 1)).toThrow('微软翻译');
    expect(() => parseMicrosoftResponse(msResponse(['a']), 2)).toThrow('段落数');
    expect(() => parseMicrosoftResponse('[{"translations":[]}]', 1)).toThrow('无法识别');
  });

  it('joins Google sentences', () => {
    const raw = JSON.stringify({ sentences: [{ trans: '你好。', orig: 'Hi.' }, { trans: '再见。' }], src: 'en' });
    expect(parseGoogleSingleResponse(raw)).toBe('你好。再见。');
  });

  it('reports the Google bot page clearly', () => {
    expect(() => parseGoogleSingleResponse('<html><title>Sorry...</title></html>')).toThrow('异常流量');
  });

  it('parses both Google batch shapes', () => {
    expect(parseGoogleBatchResponse('[["你好","en"],["世界","en"]]', 2)).toEqual(['你好', '世界']);
    expect(parseGoogleBatchResponse('["你好"]', 1)).toEqual(['你好']);
  });
});

describe('Microsoft engine', () => {
  it('sends only text (no key, no cookies) and restores placeholders per item', async () => {
    const { fetchImpl, calls } = mockFetch((_url, init) => {
      const texts = JSON.parse(String(init.body)) as string[];
      return { body: msResponse(texts.map((t) => `译:${t.replace('{{C0}}', '{C0}}')}`)) };
    });
    const client = createFreeEngineClient({ fetchImpl });
    const { updates, onUpdate } = collect();

    await client.createBatchTranslator('microsoft')({
      items: [
        { id: 1, text: 'Run {{C0}} in {{L0}}the shell{{/L0}}.' },
        { id: 2, text: 'Hello' },
        { id: 3, text: '{{C0}}' },
      ],
      targetLang: 'zh-CN',
      profile,
      signal: new AbortController().signal,
      onUpdate,
    });

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toContain('https://edge.microsoft.com/translate/translatetext');
    expect(url).toContain('to=zh-Hans');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
    // 纯占位符段落不发请求
    expect(JSON.parse(String(init.body))).toEqual(['Run {{C0}} in the shell.', 'Hello']);

    expect(updates).toEqual([
      { id: 3, text: '{{C0}}', done: true },
      { id: 1, text: '译:Run {{C0}} in the shell.', done: true },
      { id: 2, text: '译:Hello', done: true },
    ]);
  });

  it('maps target languages', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({ body: msResponse(['x']) }));
    const client = createFreeEngineClient({ fetchImpl });
    for (const lang of ['en', 'ja', 'ko'] as const) {
      await client.translateTexts('microsoft', ['hi'], lang, new AbortController().signal);
    }
    expect(calls.map((c) => new URL(c.url).searchParams.get('to'))).toEqual(['en', 'ja', 'ko']);
  });

  it('splits large batches into several requests', async () => {
    const { fetchImpl, calls } = mockFetch((_url, init) => ({
      body: msResponse(JSON.parse(String(init.body)) as string[]),
    }));
    const client = createFreeEngineClient({ fetchImpl });
    const texts = Array.from({ length: 120 }, (_, i) => `text ${i}`);
    const out = await client.translateTexts('microsoft', texts, 'zh-CN', new AbortController().signal);
    expect(calls).toHaveLength(3);
    expect(out).toEqual(texts);
  });

  it('retries 429 then succeeds', async () => {
    let n = 0;
    const { fetchImpl, calls } = mockFetch(() =>
      ++n === 1 ? { status: 429, body: '' } : { body: msResponse(['好']) },
    );
    const client = createFreeEngineClient({ fetchImpl, retryBaseDelayMs: 1 });
    const out = await client.translateTexts('microsoft', ['ok'], 'zh-CN', new AbortController().signal);
    expect(out).toEqual(['好']);
    expect(calls).toHaveLength(2);
  });

  it('gives a clear error after retries are exhausted', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({ status: 503, body: 'busy' }));
    const client = createFreeEngineClient({ fetchImpl, retryBaseDelayMs: 1, maxRetries: 2 });
    await expect(
      client.translateTexts('microsoft', ['ok'], 'zh-CN', new AbortController().signal),
    ).rejects.toThrow('微软翻译请求失败（HTTP 503）');
    expect(calls).toHaveLength(3);
  });

  it('reports network failures in Chinese', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    const client = createFreeEngineClient({ fetchImpl, retryBaseDelayMs: 1, maxRetries: 0 });
    await expect(
      client.translateTexts('microsoft', ['ok'], 'zh-CN', new AbortController().signal),
    ).rejects.toThrow('无法连接微软翻译');
  });

  it('stops on abort', async () => {
    const controller = new AbortController();
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const client = createFreeEngineClient({ fetchImpl });
    const pending = client.translateTexts('microsoft', ['ok'], 'zh-CN', controller.signal);
    controller.abort(new Error('已取消翻译'));
    await expect(pending).rejects.toThrow('已取消翻译');
  });
});

describe('Google engine', () => {
  it('uses translate_a/single per string and joins sentences', async () => {
    const { fetchImpl, calls } = mockFetch((url) => {
      const q = new URL(url).searchParams.get('q');
      return { body: JSON.stringify({ sentences: [{ trans: `译1:${q}` }, { trans: '。' }] }) };
    });
    const client = createFreeEngineClient({ fetchImpl });
    const out = await client.translateTexts('google', ['a', 'b'], 'zh-CN', new AbortController().signal);
    expect(out).toEqual(['译1:a。', '译1:b。']);
    expect(calls).toHaveLength(2);
    const params = new URL(calls[0].url).searchParams;
    expect(calls[0].url).toContain('https://translate.googleapis.com/translate_a/single');
    expect(params.get('client')).toBe('gtx');
    expect(params.get('tl')).toBe('zh-CN');
    expect(params.get('dj')).toBe('1');
  });

  it('falls back to the batch endpoint when blocked, and remembers it', async () => {
    const { fetchImpl, calls } = mockFetch((url, init) => {
      if (url.includes('translate_a/single')) {
        return { status: 429, body: '<html><title>Sorry...</title></html>' };
      }
      const qs = new URLSearchParams(String(init.body)).getAll('q');
      return { body: JSON.stringify(qs.map((q) => [`谷:${q}`, 'en'])) };
    });
    const client = createFreeEngineClient({ fetchImpl, retryBaseDelayMs: 1 });

    const out = await client.translateTexts('google', ['a', 'b'], 'ja', new AbortController().signal);
    expect(out).toEqual(['谷:a', '谷:b']);
    const batchCall = calls.find((c) => c.url.includes('clients5.google.com/translate_a/t'));
    expect(batchCall?.init.method).toBe('POST');
    expect(new URL(batchCall!.url).searchParams.get('tl')).toBe('ja');

    calls.length = 0;
    await client.translateTexts('google', ['c'], 'ja', new AbortController().signal);
    expect(calls.map((c) => c.url.includes('translate_a/single'))).toEqual([false]);
  });

  it('fails gracefully when every Google endpoint is blocked', async () => {
    const { fetchImpl } = mockFetch(() => ({ status: 429, body: '<html>Sorry...</html>' }));
    const client = createFreeEngineClient({ fetchImpl, retryBaseDelayMs: 1 });
    await expect(
      client.translateTexts('google', ['a'], 'zh-CN', new AbortController().signal),
    ).rejects.toThrow(/谷歌翻译当前不可用.*切换到微软翻译/);
  });
});

describe('cache scope', () => {
  it('includes engine, pipeline version and language', () => {
    expect(getFreeEngineCacheScope('microsoft', 'zh-CN')).toBe('free:microsoft:v1|zh-CN');
    expect(getFreeEngineCacheScope('google', 'ja')).not.toBe(
      getFreeEngineCacheScope('microsoft', 'ja'),
    );
  });
});
