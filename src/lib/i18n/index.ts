/**
 * Minimal UI localisation.
 *
 * One catalog file per locale (`en.ts`, `zh-CN.ts`), compile-time checked for key parity.
 * The UI language follows the browser: any `zh*` locale gets Simplified Chinese, everything else gets English.
 */
import { en, type MessageKey } from './en';
import { zhCN } from './zh-CN';

export type { MessageKey };
export type UiLocale = 'en' | 'zh-CN';
export type MessageParams = Record<string, string | number>;

export const messages: Record<UiLocale, Record<MessageKey, string>> = {
  en,
  'zh-CN': zhCN,
};

function readBrowserLanguage(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
      return chrome.i18n.getUILanguage();
    }
  } catch {
    // chrome.i18n is unavailable in some test environments
  }
  return typeof navigator !== 'undefined' ? navigator.language : 'en';
}

export function detectUiLocale(language = readBrowserLanguage()): UiLocale {
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

let currentLocale: UiLocale = detectUiLocale();

export function getUiLocale(): UiLocale {
  return currentLocale;
}

/** Tests and the options page preview can force a locale. */
export function setUiLocale(locale: UiLocale): void {
  currentLocale = locale;
}

/** Look up a message and substitute `{name}` placeholders. */
export function t(key: MessageKey, params?: MessageParams): string {
  const template = messages[currentLocale][key] ?? messages.en[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}
