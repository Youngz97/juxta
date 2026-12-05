import { useEffect, useMemo, useState } from 'react';
import { getUiLocale } from '@/lib/i18n';
import {
  CHROME_AI_TARGET_CODE,
  checkChromeAiAvailability,
  getTranslatorApi,
  type ChromeAiAvailability,
} from '@/lib/free-engines/chrome-offline';
import type { TargetLanguage } from '@/types';

const SOURCE_LANG_OPTIONS: ReadonlyArray<{ code: string; zh: string; en: string }> = [
  { code: 'en', zh: '英文', en: 'English' },
  { code: 'zh', zh: '中文', en: 'Chinese' },
  { code: 'ja', zh: '日文', en: 'Japanese' },
  { code: 'ko', zh: '韩文', en: 'Korean' },
];

function defaultSourceFor(targetLang: TargetLanguage): string {
  return targetLang === 'en' ? 'zh' : 'en';
}

function statusText(status: ChromeAiAvailability, isZh: boolean): string {
  switch (status) {
    case 'available':
      return isZh
        ? '离线语言模型已就绪，内容严格不出本机'
        : 'Offline language model ready; text never leaves this device';
    case 'downloadable':
      return isZh
        ? '需先下载该语言对离线模型（只需下载一次）'
        : 'Offline model for this language pair needs to be downloaded once';
    case 'downloading':
      return isZh ? '离线语言模型下载中…' : 'Downloading offline language model…';
    case 'unavailable':
      return isZh
        ? '当前语言对暂不支持离线翻译（不会自动外发到联网引擎，请切换微软或大模型）'
        : 'Language pair unsupported offline (will NOT silently send data online; switch engine if needed)';
    case 'unsupported':
      return isZh
        ? '当前浏览器不支持 Chrome 内置翻译（需桌面版 Chrome 138+，严格离线不回退联网引擎）'
        : 'Requires desktop Chrome 138+ (strictly offline; never falls back to a network engine)';
  }
}

export default function ChromeAiPanel({ targetLang }: { targetLang: TargetLanguage }) {
  const isZh = getUiLocale() === 'zh-CN';
  const targetCode = CHROME_AI_TARGET_CODE[targetLang];
  const [sourceLang, setSourceLang] = useState<string>(() => defaultSourceFor(targetLang));
  const [status, setStatus] = useState<ChromeAiAvailability | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');

  const availableSources = useMemo(
    () => SOURCE_LANG_OPTIONS.filter((opt) => opt.code !== targetCode),
    [targetCode],
  );

  const effectiveSource =
    sourceLang === targetCode ? defaultSourceFor(targetLang) : sourceLang;

  useEffect(() => {
    if (sourceLang === targetCode) {
      setSourceLang(defaultSourceFor(targetLang));
    }
  }, [sourceLang, targetCode, targetLang]);

  useEffect(() => {
    let active = true;
    setError('');
    checkChromeAiAvailability(targetLang, effectiveSource).then((next) => {
      if (active) setStatus(next);
    });
    return () => {
      active = false;
    };
  }, [targetLang, effectiveSource]);

  const download = async () => {
    const api = getTranslatorApi();
    if (!api) return;
    setError('');
    setProgress(0);
    setStatus('downloading');
    try {
      await api.create({
        sourceLanguage: effectiveSource,
        targetLanguage: targetCode,
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const loaded = (e as Event & { loaded?: number }).loaded ?? 0;
            setProgress(Math.round(loaded * 100));
          });
        },
      });
      setStatus(await checkChromeAiAvailability(targetLang, effectiveSource));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus(await checkChromeAiAvailability(targetLang, effectiveSource));
    } finally {
      setProgress(null);
    }
  };

  if (!status) return null;
  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
      <div className="flex flex-wrap items-center gap-2">
        {status !== 'unsupported' && (
          <label className="inline-flex items-center gap-1 text-slate-500">
            <span>{isZh ? '源语言' : 'Source'}</span>
            <select
              value={effectiveSource}
              onChange={(e) => setSourceLang(e.target.value)}
              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700 outline-none focus:border-blue-500"
            >
              {availableSources.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {isZh ? opt.zh : opt.en}
                </option>
              ))}
            </select>
            <span>→ {targetCode}</span>
          </label>
        )}
        <span>
          {statusText(status, isZh)}
          {progress !== null && status === 'downloading' ? ` (${progress}%)` : ''}
          {error ? `: ${error}` : ''}
        </span>
      </div>
      {(status === 'downloadable' || (status === 'downloading' && progress === null)) && (
        <button
          type="button"
          onClick={download}
          className="shrink-0 cursor-pointer rounded-md bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-700"
        >
          {isZh ? '下载离线模型' : 'Download model'}
        </button>
      )}
    </div>
  );
}
