import { describe, expect, it, vi } from 'vitest';
import {
  checkChromeAiAvailability,
  createChromeAiTranslator,
  detectSourceLanguage,
  type TranslatorApi,
} from '@/lib/free-engines/chrome-offline';

function fakeApi(availability = 'available') {
  const translate = vi.fn(async (text: string) => `译:${text}`);
  const create = vi.fn(async () => ({ translate }));
  const api: TranslatorApi = { availability: vi.fn(async () => availability), create };
  return { api, create, translate };
}

describe('chrome-ai', () => {
  it('reports unsupported when the Translator API is missing', async () => {
    expect(await checkChromeAiAvailability('zh-CN', 'en', null)).toBe('unsupported');
    expect(await checkChromeAiAvailability('zh-CN', 'en', fakeApi('downloadable').api)).toBe('downloadable');
  });

  it('guesses the source language from script when no detector is available', async () => {
    expect(await detectSourceLanguage('Hello world', null)).toBe('en');
    expect(await detectSourceLanguage('こんにちは', null)).toBe('ja');
    expect(await detectSourceLanguage('안녕하세요', null)).toBe('ko');
    expect(await detectSourceLanguage('你好世界', null)).toBe('zh');
  });

  it('translates texts with one pooled translator per language pair', async () => {
    const { api, create, translate } = fakeApi();
    const translateTexts = createChromeAiTranslator(api, null);
    expect(await translateTexts(['One', 'Two'], 'zh-CN')).toEqual(['译:One', '译:Two']);
    expect(await translateTexts(['Three'], 'zh-CN')).toEqual(['译:Three']);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ sourceLanguage: 'en', targetLanguage: 'zh' });
    expect(translate).toHaveBeenCalledTimes(3);
  });

  it('asks the user to download the model instead of hanging when it is not available', async () => {
    const { api, create } = fakeApi('downloadable');
    const translateTexts = createChromeAiTranslator(api, null);
    await expect(translateTexts(['Hello'], 'zh-CN')).rejects.toThrow('下载离线模型');
    expect(create).not.toHaveBeenCalled();
  });

  it('returns the text unchanged when it is already in the target language', async () => {
    const { api, create } = fakeApi();
    const translateTexts = createChromeAiTranslator(api, null);
    expect(await translateTexts(['你好世界'], 'zh-CN')).toEqual(['你好世界']);
    expect(create).not.toHaveBeenCalled();
  });
});
