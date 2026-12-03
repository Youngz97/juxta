import { useMemo, useState } from 'react';
import ProviderAdvancedPanel from '@/entrypoints/options/ProviderAdvancedPanel';
import { getUiLocale, t } from '@/lib/i18n';
import { buildEndpointUrl, endpointOrigin } from '@/lib/llm/transport';
import { sendToBackground } from '@/lib/messaging';
import { PROVIDER_PRESETS, type ProviderPreset } from '@/lib/settings/provider-presets';
import { getActiveProfile } from '@/lib/settings/storage';
import { isProfileReady, profileRequiresApiKey } from '@/lib/translation/engine';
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
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<ProviderModelOption[]>([]);
  const [modelPickerError, setModelPickerError] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [securityBanner, setSecurityBanner] = useState('');

  const selectedProfile = useMemo(
    () => settings.profiles.find((p) => p.id === selectedId) ?? settings.profiles[0],
    [settings.profiles, selectedId],
  );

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
    setTestResult(null);
    setConfirmDelete(false);

    let clearedKeyForNewOrigin = false;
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

    const hasNewKey = patch.apiKey !== undefined && Boolean(patch.apiKey.trim());
    const currentActive = getActiveProfile(settings);
    const shouldAutoActivate = hasNewKey && !isProfileReady(currentActive);

    const next: UserSettings = {
      ...settings,
      translationMode:
        hasNewKey && (shouldAutoActivate || selectedProfile.id === settings.activeProfileId)
          ? 'auto'
          : settings.translationMode,
      activeProfileId: shouldAutoActivate ? selectedProfile.id : settings.activeProfileId,
      profiles,
    };
    if (immediate || clearedKeyForNewOrigin) void persist(next);
    else persistDebounced(next);
  };

  const handleAddPreset = (preset: ProviderPreset) => {
    const id = `profile-${Date.now()}`;
    const newProfile: ProviderProfile = {
      id,
      name: preset.defaultName,
      apiFormat: preset.apiFormat,
      baseUrl: preset.baseUrl,
      apiKey: '',
      model: preset.model,
      authMode: preset.authMode,
      authHeaderName: preset.authHeaderName,
    };
    onSelectId(id);
    setTestResult(null);
    setFetchedModels([]);
    setModelPickerError('');
    setConfirmDelete(false);
    setShowKey(false);
    setSecurityBanner('');
    const currentActive = getActiveProfile(settings);
    void persist({
      ...settings,
      activeProfileId: !isProfileReady(currentActive) ? id : settings.activeProfileId,
      profiles: [...settings.profiles, newProfile],
    });
  };

  const handleImportProfiles = (imported: ProviderProfile[]) => {
    if (imported.length === 0) return;
    const first = imported[0];
    onSelectId(first.id);
    setTestResult(null);
    setFetchedModels([]);
    setConfirmDelete(false);
    const currentActive = getActiveProfile(settings);
    const autoActivate = !isProfileReady(currentActive);
    setSecurityBanner(
      autoActivate ? t('options.importActivatedNotice', { name: first.name }) : '',
    );
    void persist({
      ...settings,
      activeProfileId: autoActivate ? first.id : settings.activeProfileId,
      profiles: [...settings.profiles, ...imported],
    });
  };

  const handleDeleteProfile = () => {
    if (settings.profiles.length <= 1) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      window.setTimeout(() => setConfirmDelete(false), 3500);
      return;
    }
    setConfirmDelete(false);
    const remaining = settings.profiles.filter((p) => p.id !== selectedProfile.id);
    const nextActiveId =
      settings.activeProfileId === selectedProfile.id
        ? remaining[0].id
        : settings.activeProfileId;
    onSelectId(remaining[0].id);
    setTestResult(null);
    setFetchedModels([]);
    setSecurityBanner('');
    void persist({
      ...settings,
      activeProfileId: nextActiveId,
      profiles: remaining,
    });
  };

  const handleTestConnection = async () => {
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

  const isSelectedActive =
    settings.translationMode !== 'free' && settings.activeProfileId === selectedProfile.id;
  const selectedNeedsKey = profileRequiresApiKey(selectedProfile);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            {isZh
              ? '2. 大模型与自定义 API 网关（BYOK，可选）'
              : '2. LLM & Custom API Gateways (BYOK, Optional)'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {isZh
              ? '原生支持 OpenRouter、DeepSeek、OpenAI、Anthropic Claude、Google Gemini、本地 Ollama 及企业内部网关'
              : 'Supports OpenRouter, DeepSeek, OpenAI, Claude, Gemini, local Ollama, and custom enterprise gateways'}
          </p>
        </div>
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
        </div>
      </div>

      <div className="mb-5 flex flex-wrap gap-2 border-b border-slate-100 pb-4">
        {settings.profiles.map((profile) => {
          const isSelected = profile.id === selectedProfile.id;
          const isActive =
            settings.translationMode !== 'free' && profile.id === settings.activeProfileId;
          const ready = isProfileReady(profile);
          const needsKey = profileRequiresApiKey(profile);
          return (
            <button
              key={profile.id}
              type="button"
              onClick={() => {
                onSelectId(profile.id);
                setTestResult(null);
                setFetchedModels([]);
                setModelPickerError('');
                setConfirmDelete(false);
                setShowKey(false);
                setSecurityBanner('');
              }}
              className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition ${
                isSelected
                  ? 'border-blue-500 bg-blue-50 text-blue-800 shadow-xs'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>{profile.name || (isZh ? '未命名配置' : 'Untitled')}</span>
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
      </div>

      {securityBanner && (
        <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-800">
          {securityBanner}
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
                        const patch: Partial<ProviderProfile> = { model: m.id };
                        if (m.inputPricePerMillion !== undefined) {
                          patch.inputPricePerMillion = m.inputPricePerMillion;
                        }
                        if (m.outputPricePerMillion !== undefined) {
                          patch.outputPricePerMillion = m.outputPricePerMillion;
                        }
                        updateSelectedProfile(patch, true);
                        setFetchedModels([]);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-blue-50"
                    >
                      <span className="truncate font-mono text-slate-800">{m.id}</span>
                      {m.inputPricePerMillion !== undefined &&
                        m.outputPricePerMillion !== undefined && (
                          <span className="shrink-0 font-mono text-[10px] text-slate-400">
                            ${m.inputPricePerMillion}/${m.outputPricePerMillion} /1M
                          </span>
                        )}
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
                  {isZh ? '（当前配置支持留空免 Key）' : '(Optional for keyless / local endpoint)'}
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
              placeholder={selectedNeedsKey ? 'sk-...' : isZh ? '免鉴权可留空' : 'Leave blank if keyless'}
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
        onImportProfiles={handleImportProfiles}
      />

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isSelectedActive}
            onClick={() =>
              persist({
                ...settings,
                translationMode: 'auto',
                activeProfileId: selectedProfile.id,
              })
            }
            className="cursor-pointer rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-default disabled:bg-emerald-600"
          >
            {isSelectedActive
              ? isZh
                ? '✓ 当前正在使用此配置'
                : '✓ Active provider'
              : isZh
                ? '设为当前使用'
                : 'Set as active'}
          </button>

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
        </div>

        {settings.profiles.length > 1 && (
          <button
            type="button"
            onClick={handleDeleteProfile}
            className={`cursor-pointer rounded-lg px-3 py-2 text-xs font-medium transition ${
              confirmDelete
                ? 'bg-red-600 text-white hover:bg-red-700'
                : 'text-red-600 hover:bg-red-50'
            }`}
          >
            {confirmDelete ? t('common.confirmDelete') : t('common.delete')}
          </button>
        )}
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
    </section>
  );
}
