import { useEffect, useState } from 'react';
import { getUiLocale, t } from '@/lib/i18n';
import type { TabMessage } from '@/lib/messaging';
import { buildPdfViewerUrl, getArxivHtmlUrl, isPdfUrl } from '@/lib/pdf/url';
import {
  FLOATING_BUTTON_MODES,
  FREE_ENGINES,
  TARGET_LANGUAGES,
  getHoverTriggerKeyLabel,
  getToggleShortcutLabel,
  readBoundToggleShortcut,
} from '@/lib/settings/defaults';
import {
  getSettings,
  normalizeHostname,
  setSitePolicy,
  updateSettings,
} from '@/lib/settings/storage';
import {
  getEngineLabel,
  getSelectedEngineOptionValue,
  isProfileReady,
  resolveEngine,
  resolveEngineSelectionPatch,
  toFreeEngineOptionValue,
  toProfileOptionValue,
} from '@/lib/translation/engine';
import { formatUsageSummary } from '@/lib/translation/usage';
import type {
  DisplayMode,
  FloatingButtonMode,
  PageTranslationState,
  SitePolicy,
  TargetLanguage,
  UserSettings,
} from '@/types';

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

async function sendToActiveTab(message: TabMessage): Promise<PageTranslationState | null> {
  const tab = await getActiveTab();
  if (!tab?.id) return null;
  try {
    const res = (await chrome.tabs.sendMessage(tab.id, message)) as
      | PageTranslationState
      | undefined;
    return res ?? null;
  } catch {
    return null;
  }
}

export default function App() {
  const isZh = getUiLocale() === 'zh-CN';
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [pageState, setPageState] = useState<PageTranslationState | null>(null);
  const [activeTabUrl, setActiveTabUrl] = useState<string>('');
  const [actualShortcut, setActualShortcut] = useState<string>(getToggleShortcutLabel());
  const [tabStatus, setTabStatus] = useState<'ready' | 'pdf' | 'need-reload' | 'unsupported'>(
    'ready',
  );

  useEffect(() => {
    document.documentElement.lang = getUiLocale();
    getSettings().then(setSettings);
    readBoundToggleShortcut().then(setActualShortcut);

    (async () => {
      const tab = await getActiveTab();
      const url = tab?.url ?? '';
      setActiveTabUrl(url);

      if (isPdfUrl(url)) {
        setTabStatus('pdf');
        return;
      }

      const state = await sendToActiveTab({ type: 'GET_PAGE_STATUS' });
      if (state) {
        setPageState(state);
        setTabStatus('ready');
      } else if (url && /^https?:\/\//i.test(url)) {
        setTabStatus('need-reload');
      } else {
        setTabStatus('unsupported');
      }
    })();
  }, []);

  useEffect(() => {
    if (!pageState?.active) return;
    const timer = window.setInterval(async () => {
      const next = await sendToActiveTab({ type: 'GET_PAGE_STATUS' });
      if (next) setPageState(next);
    }, 600);
    return () => window.clearInterval(timer);
  }, [pageState?.active]);

  if (!settings) {
    return (
      <div className="flex h-48 items-center justify-center text-sm text-slate-400">
        {isZh ? '加载中…' : 'Loading…'}
      </div>
    );
  }

  const engine = resolveEngine(settings);
  const isTranslated = Boolean(pageState?.active);
  const arxivHtmlUrl = getArxivHtmlUrl(activeTabUrl);

  const openOptions = () => chrome.runtime.openOptionsPage();

  const openPdfReader = (srcUrl?: string) => {
    chrome.tabs.create({ url: buildPdfViewerUrl(srcUrl) });
    window.close();
  };

  const openArxivHtml = () => {
    if (!arxivHtmlUrl) return;
    chrome.tabs.create({ url: arxivHtmlUrl });
    window.close();
  };

  const handleReloadTab = async () => {
    const tab = await getActiveTab();
    if (tab?.id) {
      await chrome.tabs.reload(tab.id);
      window.close();
    }
  };

  const handleToggleTranslate = async () => {
    const next = await sendToActiveTab({ type: 'TOGGLE_TRANSLATE' });
    if (next) {
      setPageState(next);
      setTabStatus('ready');
    } else {
      setTabStatus('need-reload');
    }
  };

  const handleDisplayModeChange = async (mode: DisplayMode) => {
    const updated = await updateSettings({ displayMode: mode });
    setSettings(updated);
    const next = await sendToActiveTab({ type: 'SET_DISPLAY_MODE', mode });
    if (next) setPageState(next);
  };

  const handleEngineChange = async (optionValue: string) => {
    const resolvedPatch = resolveEngineSelectionPatch(settings, optionValue);
    if (!resolvedPatch) return;
    const updated = await updateSettings(resolvedPatch.patch);
    setSettings(updated);
    if (resolvedPatch.needsKeySetup) {
      openOptions();
      return;
    }
    if (pageState?.active) {
      const next = await sendToActiveTab({ type: 'RETRANSLATE_PAGE' });
      if (next) setPageState(next);
    }
  };

  const handleLangChange = async (targetLang: TargetLanguage) => {
    setSettings(await updateSettings({ targetLang }));
  };

  const handleFloatingModeChange = async (mode: FloatingButtonMode) => {
    setSettings(await updateSettings({ floatingButtonMode: mode }));
  };

  const handleToggleSiteFloatingHidden = async (hostname: string, currentlyHidden: boolean) => {
    const normalized = normalizeHostname(hostname);
    if (!normalized) return;
    const next = currentlyHidden
      ? settings.hiddenFloatingDomains.filter((d) => d !== normalized)
      : Array.from(new Set([...settings.hiddenFloatingDomains, normalized]));
    setSettings(await updateSettings({ hiddenFloatingDomains: next }));
  };

  const handleQuickToggle = async (field: 'enableSelectionTranslate' | 'enableHoverTranslate') => {
    setSettings(await updateSettings({ [field]: !settings[field] }));
  };

  const currentHostname = (() => {
    if (pageState?.hostname) return normalizeHostname(pageState.hostname);
    try {
      return normalizeHostname(new URL(activeTabUrl).hostname);
    } catch {
      return '';
    }
  })();

  const isSiteHidden =
    Boolean(currentHostname) && settings.hiddenFloatingDomains.includes(currentHostname);

  const currentSitePolicy: SitePolicy =
    currentHostname && Object.hasOwn(settings.sitePolicies, currentHostname)
      ? settings.sitePolicies[currentHostname]
      : 'auto';

  const handleSitePolicyChange = async (policy: SitePolicy) => {
    if (!currentHostname) return;
    const updated = await setSitePolicy(currentHostname, policy);
    setSettings(updated);
    if (policy === 'never' && pageState?.active) {
      const next = await sendToActiveTab({ type: 'TOGGLE_TRANSLATE' });
      if (next) setPageState(next);
    } else {
      const next = await sendToActiveTab({ type: 'GET_PAGE_STATUS' });
      if (next) setPageState(next);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-4">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white shadow-sm">
            JX
          </div>
          <div>
            <h1 className="text-sm font-bold leading-tight text-slate-900">{t('common.appName')}</h1>
            <p className="text-[11px] text-slate-500">{t('popup.subtitle')}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => openPdfReader()}
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
            title={t('popup.pdfViewerMenu')}
          >
            PDF
          </button>
          <button
            type="button"
            onClick={openOptions}
            className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            {t('common.settings')}
          </button>
        </div>
      </header>

      {tabStatus === 'pdf' ? (
        <section className="rounded-xl border border-blue-200 bg-white p-3.5 shadow-xs">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-blue-700">
            <span className="inline-block h-2 w-2 rounded-full bg-blue-600" />
            {isZh ? '检测到 PDF 文档' : 'PDF document detected'}
          </div>
          <button
            type="button"
            onClick={() => openPdfReader(activeTabUrl)}
            className="flex w-full cursor-pointer items-center justify-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700"
          >
            {t('popup.openPdfViewer')}
          </button>
          {arxivHtmlUrl && (
            <button
              type="button"
              onClick={openArxivHtml}
              className="mt-2 flex w-full cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
            >
              {isZh ? '打开 arXiv HTML 版（原生网页排版） ↗' : 'Open arXiv HTML edition ↗'}
            </button>
          )}
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            {isZh
              ? `左侧原版保留公式图表，右侧合并双栏流式翻译；按 ${actualShortcut} 也可直接唤起。`
              : `Side-by-side bilingual layout preserving formulas & figures; press ${actualShortcut} anytime.`}
          </p>
        </section>
      ) : (
        <section className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs">
          <button
            type="button"
            disabled={tabStatus !== 'ready'}
            onClick={handleToggleTranslate}
            className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
              isTranslated
                ? 'bg-slate-900 text-white hover:bg-slate-800'
                : 'bg-blue-600 text-white hover:bg-blue-700'
            }`}
          >
            <span>{isTranslated ? t('popup.restoreOriginal') : t('popup.translatePage')}</span>
            {isTranslated && pageState && pageState.totalBlocks > 0 && (
              <span className="rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-normal">
                {pageState.translatedBlocks}/{pageState.totalBlocks}
              </span>
            )}
          </button>

          {isTranslated &&
            pageState?.usage &&
            (pageState.usage.requests > 0 || pageState.usage.cacheHits > 0) && (
              <p className="mt-2 text-center text-[11px] text-slate-500">
                {t('popup.pageUsage')}:{' '}
                {formatUsageSummary({ ...pageState.usage, engineLabel: pageState.engineLabel })}
              </p>
            )}

          {isTranslated && pageState && pageState.errorCount > 0 && (
            <p className="mt-2 text-center text-[11px] text-red-600">
              {isZh
                ? `有 ${pageState.errorCount} 段翻译失败，可在页面点击红色提示重试`
                : `${pageState.errorCount} paragraphs failed; click failed blocks on the page to retry`}
            </p>
          )}

          {tabStatus === 'need-reload' && (
            <div className="mt-2.5 flex items-center justify-between rounded-lg bg-slate-100 px-2.5 py-2 text-[11px] text-slate-600">
              <span>{isZh ? '刷新当前网页即可启用翻译' : 'Reload this tab to activate Juxta'}</span>
              <button
                type="button"
                onClick={handleReloadTab}
                className="cursor-pointer rounded bg-blue-600 px-2 py-1 font-medium text-white hover:bg-blue-700"
              >
                {isZh ? '刷新网页' : 'Reload'}
              </button>
            </div>
          )}

          {tabStatus === 'unsupported' && (
            <p className="mt-2 text-center text-[11px] text-slate-400">
              {t('popup.unsupportedTab')}
            </p>
          )}

          <div className="mt-3 grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => handleDisplayModeChange('bilingual')}
              className={`cursor-pointer rounded-md py-1.5 text-xs font-medium transition ${
                settings.displayMode === 'bilingual'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t('common.bilingual')}
            </button>
            <button
              type="button"
              onClick={() => handleDisplayModeChange('replace')}
              className={`cursor-pointer rounded-md py-1.5 text-xs font-medium transition ${
                settings.displayMode === 'replace'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t('common.translatedOnly')}
            </button>
          </div>
        </section>
      )}

      <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs">
        <div>
          <label className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-slate-600">
            <span className="shrink-0">{t('popup.activeEngine')}</span>
            <span
              className={`truncate text-[11px] ${
                engine.kind === 'free' ? 'text-slate-500' : 'font-mono text-slate-400'
              }`}
              title={getEngineLabel(engine)}
            >
              {engine.kind === 'free' ? getEngineLabel(engine) : engine.profile.model}
            </span>
          </label>
          <select
            value={getSelectedEngineOptionValue(settings)}
            onChange={(e) => handleEngineChange(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
          >
            <optgroup label={isZh ? '免费机器翻译（免 Key）' : 'Free Translation (No Key)'}>
              {FREE_ENGINES.map((item) => (
                <option key={item.value} value={toFreeEngineOptionValue(item.value)}>
                  {item.label}
                  {isZh ? '（免费）' : ' (Free)'}
                </option>
              ))}
            </optgroup>
            <optgroup label={isZh ? '大模型（BYOK / 网关）' : 'LLM Providers (BYOK)'}>
              {settings.profiles.map((profile) => (
                <option key={profile.id} value={toProfileOptionValue(profile.id)}>
                  {profile.name}
                  {isProfileReady(profile)
                    ? ''
                    : isZh
                      ? '（未填 Key · 点击配置）'
                      : ' (Set up key…)'}
                </option>
              ))}
            </optgroup>
          </select>
          {engine.kind === 'free' && !settings.profiles.some(isProfileReady) && (
            <button
              type="button"
              onClick={openOptions}
              className="mt-1 cursor-pointer text-[11px] text-slate-400 hover:text-blue-600"
            >
              {isZh
                ? '正在用免费机翻 · 配置 API Key 可开启大模型翻译 →'
                : 'Using free engine · Configure an API key to unlock LLM translation →'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              {t('popup.targetLang')}
            </label>
            <select
              value={settings.targetLang}
              onChange={(e) => handleLangChange(e.target.value as TargetLanguage)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
            >
              {TARGET_LANGUAGES.map((lang) => (
                <option key={lang.value} value={lang.value}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-between">
            <label className="mb-1 block text-xs font-medium text-slate-600">
              {isZh ? '悬浮按钮' : 'Floating Button'}
            </label>
            <select
              value={settings.floatingButtonMode}
              onChange={(e) => handleFloatingModeChange(e.target.value as FloatingButtonMode)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
            >
              {FLOATING_BUTTON_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {tabStatus === 'ready' && currentHostname && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
            <span className="truncate" title={currentHostname}>
              <strong className="font-mono text-slate-800">{currentHostname}</strong>
            </span>
            <div className="flex shrink-0 overflow-hidden rounded-md border border-slate-200">
              {(
                [
                  { value: 'auto', label: t('popup.policyAuto') },
                  { value: 'always', label: t('popup.policyAlways') },
                  { value: 'never', label: t('popup.policyNever') },
                ] as Array<{ value: SitePolicy; label: string }>
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handleSitePolicyChange(option.value)}
                  className={`cursor-pointer px-2 py-1 font-medium transition ${
                    currentSitePolicy === option.value
                      ? 'bg-blue-600 text-white'
                      : 'bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {tabStatus === 'ready' && isSiteHidden && currentHostname && (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
            <span className="truncate">{t('popup.floatingHiddenHere')}</span>
            <button
              type="button"
              onClick={() => handleToggleSiteFloatingHidden(currentHostname, true)}
              className="ml-2 shrink-0 cursor-pointer font-semibold text-blue-600 hover:text-blue-700"
            >
              {isZh ? '恢复' : 'Restore'}
            </button>
          </div>
        )}

        {tabStatus === 'ready' &&
          !isSiteHidden &&
          settings.floatingButtonMode === 'auto' &&
          pageState?.pageIsTargetLang &&
          !isTranslated && (
            <p className="text-[11px] text-slate-400">{t('popup.targetLangSameHint')}</p>
          )}

        <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2.5">
          <button
            type="button"
            onClick={() => handleQuickToggle('enableSelectionTranslate')}
            className={`flex cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
              settings.enableSelectionTranslate
                ? 'border-blue-200 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-slate-50 text-slate-500'
            }`}
          >
            <span>{isZh ? '划词翻译' : 'Selection'}</span>
            <span>{settings.enableSelectionTranslate ? (isZh ? '开' : 'ON') : isZh ? '关' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleQuickToggle('enableHoverTranslate')}
            className={`flex cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
              settings.enableHoverTranslate && settings.hoverTriggerKey !== 'off'
                ? 'border-blue-200 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-slate-50 text-slate-500'
            }`}
            title={t('popup.hoverHint', {
              key: getHoverTriggerKeyLabel(settings.hoverTriggerKey),
            })}
          >
            <span className="truncate">
              {isZh ? '悬停单段' : 'Hover'}
              {settings.enableHoverTranslate && settings.hoverTriggerKey !== 'off'
                ? ` · ${settings.hoverTriggerKey === 'Alt' ? '⌥/Alt' : settings.hoverTriggerKey}`
                : ''}
            </span>
            <span>
              {settings.enableHoverTranslate && settings.hoverTriggerKey !== 'off'
                ? isZh
                  ? '开'
                  : 'ON'
                : isZh
                  ? '关'
                  : 'OFF'}
            </span>
          </button>
        </div>
      </section>

      <footer className="flex items-center justify-between px-1 text-[11px] text-slate-400">
        <button
          type="button"
          onClick={() => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
          className="cursor-pointer hover:text-blue-600"
        >
          {isZh ? `快捷键：${actualShortcut}` : `Shortcut: ${actualShortcut}`}
        </button>
        <span>v{chrome.runtime.getManifest().version}</span>
      </footer>
    </div>
  );
}
