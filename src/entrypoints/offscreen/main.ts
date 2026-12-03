import { t } from '@/lib/i18n';
import { OFFSCREEN_TRANSLATE, createChromeAiTranslator } from '@/lib/free-engines/chrome-offline';
import { TARGET_LANGUAGE_IDS, type TargetLanguage } from '@/types';

const translateTexts = createChromeAiTranslator();

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const msg = raw as {
    target?: string;
    type?: string;
    texts?: unknown;
    targetLang?: unknown;
  };
  if (msg?.target !== 'offscreen' || msg.type !== OFFSCREEN_TRANSLATE) return false;

  const extRoot = chrome.runtime.getURL('');
  if (
    sender.id !== chrome.runtime.id ||
    sender.tab ||
    (typeof sender.url === 'string' && !sender.url.startsWith(extRoot))
  ) {
    sendResponse({ ok: false, error: t('error.unauthorized') });
    return false;
  }

  const texts = Array.isArray(msg.texts)
    ? msg.texts.filter((x): x is string => typeof x === 'string').slice(0, 80)
    : [];
  const targetLang: TargetLanguage =
    typeof msg.targetLang === 'string' &&
    (TARGET_LANGUAGE_IDS as readonly string[]).includes(msg.targetLang)
      ? (msg.targetLang as TargetLanguage)
      : 'zh-CN';

  translateTexts(texts, targetLang)
    .then((results) => sendResponse({ ok: true, results }))
    .catch((err) =>
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  return true;
});
