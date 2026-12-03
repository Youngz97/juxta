import { useEffect, useState } from 'react';
import { getUiLocale } from '@/lib/i18n';
import {
  CHROME_AI_TARGET_CODE,
  checkChromeAiAvailability,
  getTranslatorApi,
  type ChromeAiAvailability,
} from '@/lib/free-engines/chrome-offline';
import type { TargetLanguage } from '@/types';

function statusText(status: ChromeAiAvailability, isZh: boolean): string {
  switch (status) {
    case 'available':
      return isZh ? '离线语言模型已就绪，内容严格不出本机' : 'Offline language model ready; text never leaves this device';
    case 'downloadable':
      return isZh ? '需先下载离线语言模型（只需下载一次）' : 'Offline language model needs to be downloaded once';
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
  const [status, setStatus] = useState<ChromeAiAvailability | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    checkChromeAiAvailability(targetLang).then(setStatus);
  }, [targetLang]);

  const download = async () => {
    const api = getTranslatorApi();
    if (!api) return;
    setError('');
    setProgress(0);
    setStatus('downloading');
    try {
      await api.create({
        sourceLanguage: 'en',
        targetLanguage: CHROME_AI_TARGET_CODE[targetLang],
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const loaded = (e as Event & { loaded?: number }).loaded ?? 0;
            setProgress(Math.round(loaded * 100));
          });
        },
      });
      setStatus(await checkChromeAiAvailability(targetLang));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus(await checkChromeAiAvailability(targetLang));
    } finally {
      setProgress(null);
    }
  };

  if (!status) return null;
  return (
    <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
      <span>
        {statusText(status, isZh)}
        {progress !== null && status === 'downloading' ? ` (${progress}%)` : ''}
        {error ? `: ${error}` : ''}
      </span>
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
