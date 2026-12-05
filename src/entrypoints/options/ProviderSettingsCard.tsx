import { useMemo, useState } from 'react';
import ChromeAiPanel from '@/entrypoints/options/ChromeAiPanel';
import ProviderAdvancedPanel from '@/entrypoints/options/ProviderAdvancedPanel';
import { getUiLocale, t } from '@/lib/i18n';
import { buildEndpointUrl, endpointOrigin } from '@/lib/llm/transport';
import { sendToBackground } from '@/lib/messaging';
import { FREE_ENGINES } from '@/lib/settings/defaults';
import { PROVIDER_PRESETS, type ProviderPreset } from '@/lib/settings/provider-presets';
import { exportProfileTemplate, parseProfileTemplates } from '@/lib/settings/storage';
import {
  formatProfileOptionLabel,
  getEngineLabel,
  hasApiKey,
  isProfileReady,
  profileRequiresApiKey,
  resolveEngine,
} from '@/lib/translation/engine';
import type {
  ProviderModelOption,
  ProviderProfile,
  TestConnectionResult,
  UserSettings,
} from '@/types';

interface Props {
  settings: UserSettings;
  selectedId: string;
  onSelectId: (id: string) => void;
  persist: (next: UserSettings) => Promise<void>;
  persistDebounced: (next: UserSettings) => void;
  flushPending: () => Promise<void>;
}

export default function ProviderSettingsCard({
  settings,
  selectedId,
  onSelectId,
  persist,
  persistDebounced,
  flushPending,
}: Props) {
  const isZh = getUiLocale() === 'zh-CN';
  const [draft, setDraft] = useState<ProviderProfile | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<ProviderModelOption[]>([]);
  const [modelPickerError, setModelPickerError] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [securityBanner, setSecurityBanner] = useState('');
  const [copyNotice, setCopyNotice] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState('');

  const effectiveEngine = useMemo(() => resolveEngine(settings), [settings]);

  const savedSelectedProfile = useMemo(
    () =>
      settings.profiles.find((p) => p.id === selectedId) ??
      settings.profiles.find((p) => p.id === settings.activeProfileId) ??
      settings.profiles[0] ??
      null,
    [settings.profiles, settings.activeProfileId, selectedId],
  );

  const isDraft = draft !== null;
  const selectedProfile: ProviderProfile | null = draft ?? savedSelectedProfile;

  const resetEditorEphemeralState = () => {
    setTestResult(null);
    setFetchedModels([]);
    setModelPickerError('');
    setConfirmDelete(false);
    setShowKey(false);
    setSecurityBanner('');
  };

  const resolvedEndpoint = useMemo(() => {
    if (!selectedProfile?.baseUrl.trim()) return '';
    try {
      return buildEndpointUrl(selectedProfile, true);
    } catch (err) {
      return err instanceof Error ? err.message : t('error.baseUrl.invalid');
    }
  }, [
    selectedProfile?.baseUrl,
    selectedProfile?.apiFormat,
    selectedProfile?.exactEndpoint,
    selectedProfile?.model,
  ]);

  const filteredModels = useMemo(() => {
    if (fetchedModels.length === 0) return [];
    const q = modelFilter.trim().toLowerCase();
    const list = q
      ? fetchedModels.filter(
          (m) => m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q),
        )
      : fetchedModels;
    return list.slice(0, 60);
  }, [fetchedModels, modelFilter]);

  const updateSelectedProfile = (patch: Partial<ProviderProfile>, immediate = false) => {
    if (!selectedProfile) return;
    setTestResult(null);
    setConfirmDelete(false);

    if (draft) {
      const merged: ProviderProfile = { ...draft, ...patch };
      merged.hasApiKey = Boolean(merged.apiKey.trim()) || undefined;

      if (isProfileReady(merged)) {
        const shouldAutoActivate = effectiveEngine.kind === 'free';
        setDraft(null);
        onSelectId(merged.id);
        const next: UserSettings = {
          ...settings,
          translationMode: shouldAutoActivate ? 'auto' : settings.translationMode,
          activeProfileId: shouldAutoActivate ? merged.id : settings.activeProfileId,
          profiles: [...settings.profiles, merged],
        };
        if (immediate) void persist(next);
        else persistDebounced(next);
      } else {
        setDraft(merged);
      }
      return;
    }

    let clearedKeyForNewOrigin = false;
    let explicitlyClearedKey = false;

    const profiles = settings.profiles.map((p) => {
      if (p.id !== selectedProfile.id) return p;
      const merged = { ...p, ...patch };
      // Origin-binding safeguard: changing Base URL to a different origin immediately drops the
      // previous origin's API key so credentials can never be sent or re-bound to another host.
      if (
        patch.baseUrl !== undefined &&
        patch.apiKey === undefined &&
        endpointOrigin(patch.baseUrl) !== endpointOrigin(p.baseUrl) &&
        (p.apiKey.trim() || p.hasApiKey)
      ) {
        merged.apiKey = '';
        merged.hasApiKey = undefined;
        clearedKeyForNewOrigin = true;
      } else if (patch.apiKey !== undefined) {
        const hasKey = Boolean(merged.apiKey.trim());
        merged.hasApiKey = hasKey || undefined;
        if (!hasKey && (p.apiKey.trim() || p.hasApiKey)) {
          explicitlyClearedKey = true;
        }
      } else {
        merged.hasApiKey = Boolean(merged.apiKey.trim() || merged.hasApiKey) || undefined;
      }
      return merged;
    });

    if (clearedKeyForNewOrigin) {
      setSecurityBanner(t('options.originClearedNotice'));
    } else if (patch.apiKey !== undefined && patch.apiKey.trim()) {
      setSecurityBanner('');
    }

    const updatedSelected = profiles.find((p) => p.id === selectedProfile.id);
    const hasNewKey = patch.apiKey !== undefined && Boolean(patch.apiKey.trim());
    const becameReady =
      Boolean(updatedSelected && isProfileReady(updatedSelected)) && !isProfileReady(selectedProfile);
    const shouldAutoActivate = (hasNewKey || becameReady) && effectiveEngine.kind === 'free';

    const next: UserSettings = {
      ...settings,
      translationMode: shouldAutoActivate ? 'auto' : settings.translationMode,
      activeProfileId: shouldAutoActivate ? selectedProfile.id : settings.activeProfileId,
      profiles,
    };
    if (immediate || clearedKeyForNewOrigin || explicitlyClearedKey) void persist(next);
    else persistDebounced(next);
  };

  const handleAddPreset = (preset: ProviderPreset) => {
    setImportOpen(false);
    setImportError('');

    // Reuse an already-open draft for the same preset instead of resetting it
    if (
      draft &&
      draft.name === preset.defaultName &&
      endpointOrigin(draft.baseUrl) === endpointOrigin(preset.baseUrl)
    ) {
      return;
    }

    // Reuse an existing unready saved profile matching the same preset instead of creating duplicates
    const existingUnready = settings.profiles.find(
      (p) =>
        !isProfileReady(p) &&
        p.name === preset.defaultName &&
        endpointOrigin(p.baseUrl) === endpointOrigin(preset.baseUrl),
    );
    if (existingUnready) {
      setDraft(null);
      onSelectId(existingUnready.id);
      resetEditorEphemeralState();
      return;
    }

    const id = `profile-${Date.now()}`;
    const candidate: ProviderProfile = {
      id,
      name: preset.defaultName,
      apiFormat: preset.apiFormat,
      baseUrl: preset.baseUrl,
      apiKey: '',
      model: preset.model,
      authMode: preset.authMode,
      authHeaderName: preset.authHeaderName,
    };

    resetEditorEphemeralState();

    // Keyless presets (e.g. local Ollama) are immediately ready; save directly.
    if (isProfileReady(candidate)) {
      setDraft(null);
      onSelectId(id);
      const shouldAutoActivate = effectiveEngine.kind === 'free';
      void persist({
        ...settings,
        translationMode: shouldAutoActivate ? 'auto' : settings.translationMode,
        activeProfileId: shouldAutoActivate ? id : settings.activeProfileId,
        profiles: [...settings.profiles, candidate],
      });
      return;
    }

    // Keep key-requiring presets as a local draft until configured, avoiding orphan "No Key" shells.
    setDraft(candidate);
  };

  const handleImportSubmit = () => {
    try {
      const imported = parseProfileTemplates(importDraft);
      const first = imported[0];
      setImportError('');
      setImportDraft('');
      setImportOpen(false);
      setDraft(null);
      onSelectId(first.id);
      resetEditorEphemeralState();
      setSecurityBanner(t('options.importActivatedNotice', { name: first.name }));
      const shouldActivateNow = isProfileReady(first) && effectiveEngine.kind === 'free';
      void persist({
        ...settings,
        translationMode: shouldActivateNow ? 'auto' : settings.translationMode,
        activeProfileId: shouldActivateNow ? first.id : settings.activeProfileId,
        profiles: [...settings.profiles, ...imported],
      });
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('error.template.invalidJson'));
    }
  };

  const handleDeleteProfile = () => {
    if (!selectedProfile) return;
    if (draft) {
      setDraft(null);
      resetEditorEphemeralState();
      return;
    }
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3500);
      return;
    }
    setConfirmDelete(false);
    const remaining = settings.profiles.filter((p) => p.id !== selectedProfile.id);
    const deletedActive = settings.activeProfileId === selectedProfile.id;
    const nextReady = remaining.find(isProfileReady);
    const nextActiveId = deletedActive
      ? (nextReady?.id ?? remaining[0]?.id ?? '')
      : settings.activeProfileId;
    const nextMode = deletedActive && !nextReady ? 'free' : settings.translationMode;

    onSelectId(remaining[0]?.id ?? '');
    resetEditorEphemeralState();
    void persist({
      ...settings,
      translationMode: nextMode,
      activeProfileId: nextActiveId,
      profiles: remaining,
    });
  };

  const handleTestConnection = async () => {
    if (!selectedProfile) return;
    await flushPending();
    setTesting(true);
    setTestResult(null);
    try {
      const result = await sendToBackground({
        type: 'TEST_CONNECTION',
        profile: selectedProfile,
      });
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleFetchModels = async () => {
    if (!selectedProfile) return;
    if (profileRequiresApiKey(selectedProfile) && !hasApiKey(selectedProfile)) {
      setFetchedModels([]);
      setModelPickerError(t('error.profile.noKey', { name: selectedProfile.name || 'LLM' }));
      return;
    }
    await flushPending();
    setFetchingModels(true);
    setModelPickerError('');
    try {
      const res = await sendToBackground({
        type: 'FETCH_MODELS',
        profile: selectedProfile,
      });
      if (res?.ok && res.models.length > 0) {
        setFetchedModels(res.models);
        setModelFilter('');
      } else {
        setFetchedModels([]);
        setModelPickerError(res?.error || t('error.models.empty'));
      }
    } catch (err) {
      setModelPickerError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleCopyTemplate = async () => {
    if (!selectedProfile) return;
    const json = exportProfileTemplate(selectedProfile);
    try {
      await navigator.clipboard.writeText(json);
      setCopyNotice(true);
      window.setTimeout(() => setCopyNotice(false), 2200);
    } catch {
      // ignore clipboard permission denial
    }
  };

  const selectedReady = isProfileReady(selectedProfile);
  const selectedNeedsKey = profileRequiresApiKey(selectedProfile);
  const isSelectedActive = Boolean(
    selectedProfile &&
      !isDraft &&
      effectiveEngine.kind === 'llm' &&
      effectiveEngine.profile.id === selectedProfile.id,
  );

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            {isZh ? '1. 翻译引擎' : '1. Translation Engine'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {isZh
              ? '内置免费机翻开箱即用，也可添加自己的大模型或企业 API 网关，点选即切换'
              : 'Works out of the box with free machine translation, or add your own LLM / gateway'}
          </p>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${
            effectiveEngine.kind === 'llm'
              ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
              : 'bg-slate-50 text-slate-700 ring-slate-200'
          }`}
        >
          {isZh ? '当前生效：' : 'Active: '}
          {effectiveEngine.kind === 'llm'
            ? getEngineLabel(effectiveEngine)
            : getEngineLabel(effectiveEngine)}
        </span>
      </div>

      {/* Free engines selector */}
      <div className="mb-5 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700">
            {isZh ? '免费机器翻译（免 Key）' : 'Free Machine Translation (No Key)'}
          </span>
          {effectiveEngine.kind === 'free' && (
            <span className="text-[11px] text-slate-500">
              {FREE_ENGINES.find((e) => e.value === effectiveEngine.engine)?.description}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {FREE_ENGINES.map((item) => {
            const active =
              effectiveEngine.kind === 'free' && effectiveEngine.engine === item.value;
            return (
              <button
                key={item.value}
                type="button"
                title={item.description}
                onClick={() =>
                  void persist({
                    ...settings,
                    translationMode: 'free',
                    freeEngine: item.value,
                  })
                }
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${
                  active
                    ? 'border-blue-500 bg-blue-50 text-blue-700 shadow-2xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{item.shortLabel}</span>
                {active && (
                  <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                    {isZh ? '使用中' : 'Active'}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {effectiveEngine.kind === 'free' && settings.freeEngine === 'chrome' && (
          <ChromeAiPanel targetLang={settings.targetLang} />
        )}
      </div>

      {/* LLM & Custom Gateway management */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
        <span className="text-xs font-semibold text-slate-700">
          {isZh ? '我的大模型与网关（BYOK，可选）' : 'My LLM & API Gateways (BYOK, Optional)'}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {PROVIDER_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              title={preset.description}
              onClick={() => handleAddPreset(preset)}
              className="cursor-pointer rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
            >
              + {preset.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setImportOpen((v) => !v);
              setImportError('');
            }}
            className="cursor-pointer rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-xs font-medium text-blue-700 transition hover:bg-blue-100"
          >
            {isZh ? '导入模板' : 'Import JSON'}
          </button>
        </div>
      </div>

      {importOpen && (
        <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50/40 p-3">
          <textarea
            rows={3}
            value={importDraft}
            onChange={(e) => setImportDraft(e.target.value)}
            placeholder={
              isZh
                ? '粘贴同事分享的 juxta-provider-v1 JSON 模板（不含 API Key）…'
                : 'Paste a shared juxta-provider-v1 JSON template…'
            }
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
          />
          {importError && <p className="mt-1 text-[11px] text-red-600">{importError}</p>}
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setImportOpen(false);
                setImportError('');
              }}
              className="cursor-pointer rounded-lg px-2.5 py-1 text-xs text-slate-500 hover:bg-slate-100"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={!importDraft.trim()}
              onClick={handleImportSubmit}
              className="cursor-pointer rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {isZh ? '确认导入' : 'Import'}
            </button>
          </div>
        </div>
      )}

      {(settings.profiles.length > 0 || draft) && (
        <div className="mb-5 flex flex-wrap gap-2 border-b border-slate-100 pb-4">
          {settings.profiles.map((profile) => {
            const isSelected = !isDraft && profile.id === selectedProfile?.id;
            const isActive =
              effectiveEngine.kind === 'llm' && effectiveEngine.profile.id === profile.id;
            const ready = isProfileReady(profile);
            const needsKey = profileRequiresApiKey(profile);
            return (
              <button
                key={profile.id}
                type="button"
                onClick={() => {
                  setDraft(null);
                  onSelectId(profile.id);
                  resetEditorEphemeralState();
                }}
                className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition ${
                  isSelected
                    ? 'border-blue-500 bg-blue-50 text-blue-800 shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{formatProfileOptionLabel(profile, settings.profiles)}</span>
                {isActive && (
                  <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                    {isZh ? '使用中' : 'Active'}
                  </span>
                )}
                {!needsKey && (
                  <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-700">
                    {isZh ? '免 Key' : 'Keyless'}
                  </span>
                )}
                {needsKey && !ready && (
                  <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                    {isZh ? '待填 Key' : 'No Key'}
                  </span>
                )}
              </button>
            );
          })}

          {draft && (
            <button
              type="button"
              className="flex cursor-default items-center gap-2 rounded-xl border border-dashed border-blue-400 bg-blue-50/70 px-3.5 py-2 text-xs font-medium text-blue-800"
            >
              <span>{draft.name || (isZh ? '新配置' : 'New profile')}</span>
              <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                {isZh ? '草稿' : 'Draft'}
              </span>
            </button>
          )}
        </div>
      )}

      {!selectedProfile ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-xs text-slate-500">
          {isZh
            ? '暂未配置大模型，当前已可直接使用免费机翻；点击上方「+ DeepSeek / + OpenRouter / + 自定义网关」或「导入模板」即可随时添加。'
            : 'No LLM configured yet — free translation works out of the box. Click any preset above or "Import JSON" to add one.'}
        </div>
      ) : (
        <>
          {securityBanner && (
            <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-800">
              {securityBanner}
            </div>
          )}

          {isDraft && (
            <div className="mb-4 flex items-center justify-between rounded-xl border border-blue-100 bg-blue-50/60 px-3.5 py-2 text-xs text-blue-800">
              <span>
                {isZh
                  ? '正在新建配置草稿：填入 API Key 后会自动保存，不会留下未完成的空配置。'
                  : 'New profile draft: automatically saves once you enter an API key.'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  resetEditorEphemeralState();
                }}
                className="ml-3 shrink-0 cursor-pointer font-medium text-slate-500 hover:text-slate-800"
              >
                {t('common.cancel')}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                {isZh ? '配置名称' : 'Profile Name'}
              </label>
              <input
                type="text"
                value={selectedProfile.name}
                onChange={(e) => updateSelectedProfile({ name: e.target.value })}
                onBlur={() => {
                  if (!isDraft) void flushPending();
                }}
                placeholder="OpenRouter / DeepSeek / Enterprise Gateway"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>

            <div>
              <label className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>{isZh ? 'Model 名称' : 'Model Name'}</span>
                <button
                  type="button"
                  disabled={fetchingModels}
                  onClick={handleFetchModels}
                  className="cursor-pointer font-medium text-blue-600 hover:underline disabled:opacity-50"
                >
                  {fetchingModels
                    ? isZh
                      ? '拉取中…'
                      : 'Fetching…'
                    : isZh
                      ? '拉取模型列表'
                      : 'Fetch models'}
                </button>
              </label>
              <input
                type="text"
                value={selectedProfile.model}
                onChange={(e) => updateSelectedProfile({ model: e.target.value })}
                onBlur={() => {
                  if (!isDraft) void flushPending();
                }}
                placeholder="deepseek/deepseek-v3.2, deepseek-chat, gpt-4.1-mini"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>

            {(fetchedModels.length > 0 || modelPickerError) && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                {modelPickerError ? (
                  <p className="text-xs text-red-600">{modelPickerError}</p>
                ) : (
                  <>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                        placeholder={
                          isZh
                            ? `搜索 ${fetchedModels.length} 个可用模型…`
                            : `Filter ${fetchedModels.length} models…`
                        }
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => setFetchedModels([])}
                        className="shrink-0 cursor-pointer rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-200"
                      >
                        {t('common.close')}
                      </button>
                    </div>
                    <div className="max-h-44 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200 bg-white">
                      {filteredModels.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            updateSelectedProfile({ model: m.id }, true);
                            setFetchedModels([]);
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-blue-50"
                        >
                          <span className="truncate font-mono text-slate-800">{m.id}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="sm:col-span-2">
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">Base URL</label>
              <input
                type="url"
                value={selectedProfile.baseUrl}
                onChange={(e) => updateSelectedProfile({ baseUrl: e.target.value })}
                onBlur={() => {
                  if (!isDraft) void flushPending();
                }}
                placeholder="https://openrouter.ai/api/v1"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
              {resolvedEndpoint && (
                <p className="mt-1.5 break-all font-mono text-[11px] text-slate-500">
                  {isZh ? '实际请求端点：' : 'Resolved endpoint: '}
                  {resolvedEndpoint}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>
                  API Key / Token
                  {!selectedNeedsKey && (
                    <span className="ml-2 font-normal text-sky-600">
                      {isZh
                        ? '（当前配置支持留空免 Key）'
                        : '(Optional for keyless / local endpoint)'}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-normal text-slate-400">
                  {isZh
                    ? '按域名隔离保存在本机扩展 IndexedDB，不向网页暴露'
                    : 'Origin-bound in extension IndexedDB; never exposed to webpages'}
                </span>
              </label>
              <div className="flex gap-2">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={selectedProfile.apiKey}
                  onChange={(e) => updateSelectedProfile({ apiKey: e.target.value })}
                  onBlur={() => {
                    if (!isDraft) void flushPending();
                  }}
                  placeholder={
                    selectedNeedsKey ? 'sk-...' : isZh ? '免鉴权可留空' : 'Leave blank if keyless'
                  }
                  autoComplete="off"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  className="shrink-0 cursor-pointer rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  {showKey ? (isZh ? '隐藏' : 'Hide') : isZh ? '显示' : 'Show'}
                </button>
              </div>
            </div>
          </div>

          <ProviderAdvancedPanel
            profile={selectedProfile}
            onPatch={updateSelectedProfile}
            onFlush={() => (isDraft ? Promise.resolve() : flushPending())}
          />

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap items-center gap-2.5">
              {!isDraft && (
                <button
                  type="button"
                  disabled={isSelectedActive || !selectedReady}
                  onClick={() =>
                    void persist({
                      ...settings,
                      translationMode: 'auto',
                      activeProfileId: selectedProfile.id,
                    })
                  }
                  className={`rounded-lg px-4 py-2 text-xs font-semibold transition ${
                    isSelectedActive
                      ? 'cursor-default bg-emerald-600 text-white'
                      : !selectedReady
                        ? 'cursor-not-allowed bg-slate-200 text-slate-500'
                        : 'cursor-pointer bg-blue-600 text-white hover:bg-blue-700'
                  }`}
                >
                  {isSelectedActive
                    ? isZh
                      ? '✓ 当前正在使用此配置'
                      : '✓ Active provider'
                    : !selectedReady
                      ? isZh
                        ? '请先填写 API Key'
                        : 'Enter API key first'
                      : isZh
                        ? '设为当前使用'
                        : 'Set as active'}
                </button>
              )}

              <button
                type="button"
                disabled={testing}
                onClick={handleTestConnection}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
              >
                {testing
                  ? isZh
                    ? '正在测试连接…'
                    : 'Testing…'
                  : isZh
                    ? '测试连接'
                    : 'Test connection'}
              </button>

              {!isDraft && (
                <button
                  type="button"
                  onClick={handleCopyTemplate}
                  title={
                    isZh
                      ? '复制不含 API Key 的 JSON 配置模板分享给同事'
                      : 'Copy key-free JSON template for team sharing'
                  }
                  className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
                >
                  {copyNotice
                    ? isZh
                      ? '✓ 已复制模板'
                      : '✓ Copied'
                    : isZh
                      ? '复制脱敏模板'
                      : 'Copy template'}
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleDeleteProfile}
              className={`cursor-pointer rounded-lg px-3 py-2 text-xs font-medium transition ${
                confirmDelete
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'text-red-600 hover:bg-red-50'
              }`}
            >
              {isDraft
                ? t('common.cancel')
                : confirmDelete
                  ? t('common.confirmDelete')
                  : t('common.delete')}
            </button>
          </div>

          {testResult && (
            <div
              className={`mt-4 rounded-xl border px-3.5 py-2.5 text-xs ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {testResult.ok ? (
                <span>
                  {isZh ? '连接成功 · 耗时 ' : 'Connected in '}
                  <strong>{testResult.latencyMs}ms</strong>
                  {isZh ? ' · 返回：' : ' · Reply: '}
                  <code className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 font-mono">
                    {testResult.reply}
                  </code>
                </span>
              ) : (
                <span>
                  {isZh ? '连接失败' : 'Connection failed'}
                  {testResult.latencyMs ? ` (${testResult.latencyMs}ms)` : ''}: {testResult.error}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
