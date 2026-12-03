import { useEffect, useRef, useState } from 'react';
import ChromeAiPanel from '@/entrypoints/options/ChromeAiPanel';
import FeatureSettingsPanels from '@/entrypoints/options/FeatureSettingsPanels';
import { ChoiceGrid, SectionCard } from '@/entrypoints/options/OptionPrimitives';
import ProviderSettingsCard from '@/entrypoints/options/ProviderSettingsCard';
import { getUiLocale, t } from '@/lib/i18n';
import { sendToBackground } from '@/lib/messaging';
import {
  FLOATING_BUTTON_MODES,
  FREE_ENGINES,
  SELECTION_TRIGGER_MODES,
  TARGET_LANGUAGES,
  TRANSLATION_MODES,
  TRANSLATION_THEMES,
  getHoverTriggerKeyLabel,
  getToggleShortcutLabel,
  readBoundToggleShortcut,
} from '@/lib/settings/defaults';
import {
  getActiveProfile,
  onSettingsChanged,
  parseProfileImportHash,
} from '@/lib/settings/storage';
import { getEngineLabel, isProfileReady, resolveEngine } from '@/lib/translation/engine';
import type {
  DisplayMode,
  HoverTriggerKey,
  ProviderProfile,
  SelectionTriggerMode,
  TranslationTheme,
  UserSettings,
} from '@/types';

export default function App() {
  const isZh = getUiLocale() === 'zh-CN';
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [selectedId, setSelectedId] = useState<string>('');
  const [saveNotice, setSaveNotice] = useState<'idle' | 'saved'>('idle');
  const [actualShortcut, setActualShortcut] = useState<string>(getToggleShortcutLabel());
  const [cacheNotice, setCacheNotice] = useState<'idle' | 'clearing' | 'cleared'>('idle');
  const [pendingHashImport, setPendingHashImport] = useState<ProviderProfile[] | null>(null);

  const saveTimerRef = useRef<number | null>(null);
  const debounceWriteTimerRef = useRef<number | null>(null);
  const pendingSettingsRef = useRef<UserSettings | null>(null);
  const selfWriteUntilRef = useRef<number>(0);

  const flushPersist = async (next: UserSettings) => {
    if (debounceWriteTimerRef.current !== null) {
      window.clearTimeout(debounceWriteTimerRef.current);
      debounceWriteTimerRef.current = null;
    }
    pendingSettingsRef.current = null;
    selfWriteUntilRef.current = Date.now() + 600;

    await sendToBackground({ type: 'SAVE_FULL_SETTINGS', settings: next }).catch(() => {});
    setSaveNotice('saved');
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => setSaveNotice('idle'), 1800);
  };

  useEffect(() => {
    document.documentElement.lang = getUiLocale();
    document.title = t('options.pageTitle');
    let active = true;

    const hashImported = parseProfileImportHash(window.location.hash);
    if (hashImported) {
      setPendingHashImport(hashImported);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    sendToBackground({ type: 'LOAD_FULL_SETTINGS' }).then((loaded) => {
      if (!active) return;
      setSettings(loaded);
      setSelectedId(loaded.activeProfileId);
    });

    const unsub = onSettingsChanged(() => {
      if (!active || Date.now() < selfWriteUntilRef.current || pendingSettingsRef.current) return;
      sendToBackground({ type: 'LOAD_FULL_SETTINGS' })
        .then((reloaded) => {
          if (active) setSettings(reloaded);
        })
        .catch(() => {});
    });

    readBoundToggleShortcut().then(setActualShortcut);

    return () => {
      active = false;
      unsub();
      if (pendingSettingsRef.current) {
        void flushPersist(pendingSettingsRef.current);
      }
    };
  }, []);

  const persist = async (next: UserSettings) => {
    setSettings(next);
    await flushPersist(next);
  };

  const persistDebounced = (next: UserSettings) => {
    setSettings(next);
    pendingSettingsRef.current = next;
    if (debounceWriteTimerRef.current !== null) {
      window.clearTimeout(debounceWriteTimerRef.current);
    }
    debounceWriteTimerRef.current = window.setTimeout(() => {
      if (pendingSettingsRef.current) void flushPersist(pendingSettingsRef.current);
    }, 350);
  };

  const flushPending = async () => {
    if (pendingSettingsRef.current) {
      await flushPersist(pendingSettingsRef.current);
    }
  };

  const clearTranslationCache = async () => {
    setCacheNotice('clearing');
    try {
      await sendToBackground({ type: 'CLEAR_TRANSLATION_CACHE' });
    } finally {
      setCacheNotice('cleared');
      window.setTimeout(() => setCacheNotice('idle'), 2000);
    }
  };

  if (!settings) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-400">
        {isZh ? '正在加载配置…' : 'Loading settings…'}
      </div>
    );
  }

  const effectiveEngine = resolveEngine(settings);

  const confirmHashImport = () => {
    if (!pendingHashImport || pendingHashImport.length === 0) return;
    const first = pendingHashImport[0];
    const currentActive = getActiveProfile(settings);
    const autoActivate = !isProfileReady(currentActive);
    setSelectedId(first.id);
    setPendingHashImport(null);
    void persist({
      ...settings,
      activeProfileId: autoActivate ? first.id : settings.activeProfileId,
      profiles: [...settings.profiles, ...pendingHashImport],
    });
  };

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <header className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-base font-bold text-white shadow-sm">
            JX
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">{t('options.pageTitle')}</h1>
            <p className="text-xs text-slate-500">{t('options.subtitle')}</p>
          </div>
        </div>
        <div className="h-7">
          {saveNotice === 'saved' && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {t('common.saved')}
            </span>
          )}
        </div>
      </header>

      {pendingHashImport && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-xs text-blue-900">
          <div>
            <strong>{isZh ? '检测到网关配置模板导入请求：' : 'Import provider template? '}</strong>
            <span className="ml-1 font-mono">
              {pendingHashImport
                .map((p) => {
                  const auth = p.authMode ?? 'bearer';
                  const modelInfo = p.model ? ` · model: ${p.model}` : '';
                  const headerNames = p.customHeaders ? Object.keys(p.customHeaders) : [];
                  const headerInfo =
                    headerNames.length > 0
                      ? isZh
                        ? ` · ${headerNames.length} 个自定义头 [${headerNames.join(', ')}]`
                        : ` · ${headerNames.length} custom header(s) [${headerNames.join(', ')}]`
                      : '';
                  return `${p.name} (${p.baseUrl}${modelInfo} · auth: ${auth}${headerInfo})`;
                })
                .join(', ')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingHashImport(null)}
              className="cursor-pointer rounded-lg border border-blue-200 bg-white px-3 py-1.5 font-medium text-slate-600 hover:bg-slate-50"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={confirmHashImport}
              className="cursor-pointer rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700"
            >
              {isZh ? '确认导入' : 'Confirm Import'}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-6">
        <SectionCard
          title={isZh ? '1. 翻译引擎' : '1. Translation Engine'}
          description={
            isZh
              ? '没有 API Key 也能开箱即用：网页、悬停、划词与 PDF 自动使用免费机器翻译'
              : 'Works out of the box without an API key using built-in free machine translation'
          }
          badge={
            <span
              className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${
                effectiveEngine.kind === 'llm'
                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                  : 'bg-slate-50 text-slate-700 ring-slate-200'
              }`}
            >
              {isZh ? '当前生效：' : 'Active: '}
              {effectiveEngine.kind === 'llm'
                ? `LLM · ${getEngineLabel(effectiveEngine)}`
                : getEngineLabel(effectiveEngine)}
            </span>
          }
        >
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label className="mb-2 block text-xs font-semibold text-slate-700">
                {isZh ? '使用策略' : 'Engine Mode'}
              </label>
              <ChoiceGrid
                value={settings.translationMode}
                options={TRANSLATION_MODES}
                onChange={(translationMode) => void persist({ ...settings, translationMode })}
              />
              <p className="mt-1.5 text-[11px] text-slate-500">
                {TRANSLATION_MODES.find((m) => m.value === settings.translationMode)?.description}
              </p>
            </div>

            <div>
              <label className="mb-2 block text-xs font-semibold text-slate-700">
                {isZh ? '免费机器翻译引擎' : 'Free Machine Translation'}
              </label>
              <ChoiceGrid
                columns={3}
                value={settings.freeEngine}
                options={FREE_ENGINES.map((e) => ({
                  value: e.value,
                  label: e.shortLabel,
                  description: e.description,
                }))}
                onChange={(freeEngine) => void persist({ ...settings, freeEngine })}
              />
              <p className="mt-1.5 text-[11px] text-slate-500">
                {FREE_ENGINES.find((e) => e.value === settings.freeEngine)?.description}
              </p>
              {settings.freeEngine === 'chrome' && <ChromeAiPanel targetLang={settings.targetLang} />}
            </div>
          </div>
        </SectionCard>

        <ProviderSettingsCard
          settings={settings}
          selectedId={selectedId}
          onSelectId={setSelectedId}
          persist={persist}
          persistDebounced={persistDebounced}
          flushPending={flushPending}
        />

        <SectionCard
          title={isZh ? '3. 翻译偏好与译文样式' : '3. Reading Preferences & Theme'}
        >
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label className="mb-2 block text-xs font-semibold text-slate-700">
                {isZh ? '默认目标语言' : 'Target Language'}
              </label>
              <ChoiceGrid
                value={settings.targetLang}
                options={TARGET_LANGUAGES}
                onChange={(targetLang) => void persist({ ...settings, targetLang })}
              />
            </div>

            <div className="flex flex-col gap-4">
              <div>
                <label className="mb-2 block text-xs font-semibold text-slate-700">
                  {isZh ? '默认显示模式' : 'Display Mode'}
                </label>
                <ChoiceGrid<DisplayMode>
                  value={settings.displayMode}
                  options={[
                    { value: 'bilingual', label: t('common.bilingual') },
                    { value: 'replace', label: t('common.translatedOnly') },
                  ]}
                  onChange={(displayMode) => void persist({ ...settings, displayMode })}
                />
              </div>

              <div>
                <label className="mb-2 block text-xs font-semibold text-slate-700">
                  {isZh ? '右下角悬浮按钮' : 'Floating Button'}
                </label>
                <ChoiceGrid
                  columns={3}
                  value={settings.floatingButtonMode}
                  options={FLOATING_BUTTON_MODES}
                  onChange={(floatingButtonMode) =>
                    void persist({ ...settings, floatingButtonMode })
                  }
                />
                <p className="mt-1.5 text-[11px] text-slate-500">
                  {
                    FLOATING_BUTTON_MODES.find((m) => m.value === settings.floatingButtonMode)
                      ?.description
                  }
                </p>
              </div>
            </div>
          </div>

          {settings.hiddenFloatingDomains.length > 0 && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700">
                  {isZh
                    ? `已隐藏悬浮球的站点（${settings.hiddenFloatingDomains.length}）`
                    : `Hidden floating button domains (${settings.hiddenFloatingDomains.length})`}
                </span>
                <button
                  type="button"
                  onClick={() => void persist({ ...settings, hiddenFloatingDomains: [] })}
                  className="cursor-pointer text-[11px] font-medium text-blue-600 hover:text-blue-700"
                >
                  {isZh ? '全部恢复' : 'Restore all'}
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {settings.hiddenFloatingDomains.map((domain) => (
                  <span
                    key={domain}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-700"
                  >
                    {domain}
                    <button
                      type="button"
                      onClick={() =>
                        void persist({
                          ...settings,
                          hiddenFloatingDomains: settings.hiddenFloatingDomains.filter(
                            (d) => d !== domain,
                          ),
                        })
                      }
                      className="cursor-pointer text-slate-400 hover:text-red-600"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="mt-5">
            <label className="mb-2 block text-xs font-semibold text-slate-700">
              {isZh ? '双语译文视觉样式' : 'Bilingual Visual Style'}
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {TRANSLATION_THEMES.map((item) => {
                const active = settings.theme === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() =>
                      void persist({ ...settings, theme: item.value as TranslationTheme })
                    }
                    className={`cursor-pointer rounded-xl border p-3.5 text-left transition ${
                      active
                        ? 'border-blue-500 bg-blue-50/40 ring-1 ring-blue-200'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900">{item.label}</span>
                      {active && (
                        <span className="text-[11px] font-semibold text-blue-600">
                          {isZh ? '已选' : 'Selected'}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">{item.description}</p>
                    <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs leading-relaxed">
                      <div className={item.value === 'weakening' ? 'text-slate-400' : 'text-slate-600'}>
                        Build simple, reliable tools first.
                      </div>
                      <div
                        className={`mt-1.5 text-slate-900 ${
                          item.value === 'border'
                            ? 'border-l-2 border-blue-400/70 pl-2'
                            : item.value === 'subtle'
                              ? 'rounded bg-slate-200/60 px-2 py-1'
                              : ''
                        }`}
                      >
                        先把工具做对、做简单。
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title={isZh ? '4. 网页轻交互（划词 & 悬停单段）' : '4. Micro-Interactions (Selection & Hover)'}
          description={
            isZh
              ? '无需整页翻译时，通过划词气泡与快捷键悬停单段按需翻译，零打扰更省 Token'
              : 'Translate individual phrases or hovered paragraphs on demand without translating the entire page'
          }
        >
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
              <label className="flex cursor-pointer items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-slate-900">
                    {isZh ? '划词翻译 & 语境解释' : 'Selection Translate & Explain'}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {isZh
                      ? '自动携带所在段落语境与页面标题消歧'
                      : 'Includes surrounding paragraph context for accurate terminology'}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.enableSelectionTranslate}
                  onChange={(e) =>
                    void persist({ ...settings, enableSelectionTranslate: e.target.checked })
                  }
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              {settings.enableSelectionTranslate && (
                <div className="grid grid-cols-1 gap-2">
                  {SELECTION_TRIGGER_MODES.map((mode) => (
                    <button
                      key={mode.value}
                      type="button"
                      onClick={() =>
                        void persist({
                          ...settings,
                          selectionTriggerMode: mode.value as SelectionTriggerMode,
                        })
                      }
                      className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition ${
                        settings.selectionTriggerMode === mode.value
                          ? 'border-blue-500 bg-blue-50/70 text-blue-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-semibold">{mode.label}</div>
                      <div className="mt-0.5 text-[11px] opacity-80">{mode.description}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
              <label className="flex cursor-pointer items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-slate-900">
                    {isZh ? '快捷键悬停单段翻译' : 'Modifier + Hover Paragraph'}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {isZh
                      ? '按住修饰键悬停段落即可流式翻译，再次触发还原'
                      : 'Hold modifier key and hover any paragraph to toggle translation'}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.enableHoverTranslate}
                  onChange={(e) =>
                    void persist({
                      ...settings,
                      enableHoverTranslate: e.target.checked,
                      hoverTriggerKey:
                        e.target.checked && settings.hoverTriggerKey === 'off'
                          ? 'Alt'
                          : settings.hoverTriggerKey,
                    })
                  }
                  className="h-4 w-4 accent-blue-600"
                />
              </label>

              {settings.enableHoverTranslate && (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-slate-600">
                    {isZh ? '触发修饰键' : 'Modifier Key'}
                  </div>
                  <ChoiceGrid<HoverTriggerKey>
                    columns={3}
                    value={settings.hoverTriggerKey}
                    options={(['Alt', 'Shift', 'Control'] as HoverTriggerKey[]).map((key) => ({
                      value: key,
                      label: getHoverTriggerKeyLabel(key),
                    }))}
                    onChange={(hoverTriggerKey) =>
                      void persist({ ...settings, hoverTriggerKey })
                    }
                  />
                </div>
              )}
            </div>
          </div>
        </SectionCard>

        <FeatureSettingsPanels settings={settings} persist={persist} />

        <section className="rounded-2xl border border-slate-200 bg-white px-6 py-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-1.5">
              <strong className="text-slate-800">
                {isZh ? '整页翻译快捷键：' : 'Page Shortcut:'}
              </strong>
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-800">
                {actualShortcut}
              </kbd>
              <button
                type="button"
                onClick={() => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
                className="cursor-pointer rounded bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
              >
                {isZh ? '修改快捷键 ↗' : 'Customize in Chrome ↗'}
              </button>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={clearTranslationCache}
                disabled={cacheNotice === 'clearing'}
                className="cursor-pointer rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-60"
              >
                {cacheNotice === 'cleared'
                  ? isZh
                    ? '已清除译文缓存'
                    : 'Cache cleared'
                  : isZh
                    ? '清除译文缓存'
                    : 'Clear translation cache'}
              </button>
              <span className="text-slate-400">
                {t('common.appName')} v{chrome.runtime.getManifest().version}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
