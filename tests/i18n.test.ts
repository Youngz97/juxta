import { describe, expect, it } from 'vitest';
import { getUiLocale, messages, setUiLocale, t } from '@/lib/i18n';

describe('i18n catalogs', () => {
  it('maintains 100% message key parity between en and zh-CN', () => {
    const enKeys = Object.keys(messages.en).sort();
    const zhKeys = Object.keys(messages['zh-CN']).sort();
    expect(enKeys).toEqual(zhKeys);
    for (const key of enKeys) {
      expect(messages.en[key as keyof typeof messages.en].length).toBeGreaterThan(0);
      expect(messages['zh-CN'][key as keyof typeof messages.en].length).toBeGreaterThan(0);
    }
  });

  it('switches locales cleanly and interpolates placeholders', () => {
    setUiLocale('en');
    expect(getUiLocale()).toBe('en');
    expect(t('pill.translating', { pct: 42 })).toBe('Translating 42%');

    setUiLocale('zh-CN');
    expect(getUiLocale()).toBe('zh-CN');
    expect(t('pill.translating', { pct: 42 })).toBe('翻译中 42%');
  });
});
