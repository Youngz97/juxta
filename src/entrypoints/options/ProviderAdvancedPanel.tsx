import { useEffect, useState } from 'react';
import { getUiLocale, t } from '@/lib/i18n';
import { resolveDefaultAuthMode } from '@/lib/llm/transport';
import { API_FORMAT_OPTIONS, AUTH_MODE_OPTIONS } from '@/lib/settings/provider-presets';
import { exportProfileTemplate, isSafeRecordKey, parseProfileTemplates } from '@/lib/settings/storage';
import type { ProviderApiFormat, ProviderAuthMode, ProviderProfile } from '@/types';

interface Props {
  profile: ProviderProfile;
  onPatch: (patch: Partial<ProviderProfile>, immediate?: boolean) => void;
  onImportProfiles: (profiles: ProviderProfile[]) => void;
}

function serializeHeaders(headers: Record<string, string> | undefined): string {
  if (!headers) return '';
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

function parseHeadersText(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (k && v && isSafeRecordKey(k.toLowerCase())) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function serializeExtraBody(extraBody: Record<string, unknown> | undefined): string {
  if (!extraBody || Object.keys(extraBody).length === 0) return '';
  return JSON.stringify(extraBody, null, 2);
}

export default function ProviderAdvancedPanel({ profile, onPatch, onImportProfiles }: Props) {
  const isZh = getUiLocale() === 'zh-CN';
  const [open, setOpen] = useState(false);
  const [headersDraft, setHeadersDraft] = useState(() => serializeHeaders(profile.customHeaders));
  const [extraBodyDraft, setExtraBodyDraft] = useState(() => serializeExtraBody(profile.extraBody));
  const [extraBodyError, setExtraBodyError] = useState('');
  const [copyNotice, setCopyNotice] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState('');

  useEffect(() => {
    setHeadersDraft(serializeHeaders(profile.customHeaders));
    setExtraBodyDraft(serializeExtraBody(profile.extraBody));
    setExtraBodyError('');
  }, [profile.id]);

  const apiFormat: ProviderApiFormat = profile.apiFormat ?? 'openai';
  const authMode: ProviderAuthMode = resolveDefaultAuthMode(profile);

  const hasAdvancedConfigured = Boolean(
    apiFormat !== 'openai' ||
      authMode !== 'bearer' ||
      profile.exactEndpoint ||
      (profile.customHeaders && Object.keys(profile.customHeaders).length > 0) ||
      (profile.extraBody && Object.keys(profile.extraBody).length > 0) ||
      profile.inputPricePerMillion !== undefined ||
      profile.outputPricePerMillion !== undefined,
  );

  const handleExtraBodyChange = (nextText: string) => {
    setExtraBodyDraft(nextText);
    const trimmed = nextText.trim();
    if (!trimmed) {
      setExtraBodyError('');
      onPatch({ extraBody: undefined });
      return;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setExtraBodyError(
          isZh ? '必须是 JSON 对象，例如 {"enable_thinking": false}' : 'Must be a JSON object',
        );
        return;
      }
      setExtraBodyError('');
      onPatch({ extraBody: parsed as Record<string, unknown> });
    } catch {
      setExtraBodyError(
        isZh ? 'JSON 格式有误，暂未保存该字段' : 'Invalid JSON syntax (not saved yet)',
      );
    }
  };

  const applyExtraBodySnippet = (snippet: Record<string, unknown>) => {
    const merged = { ...(profile.extraBody ?? {}), ...snippet };
    setExtraBodyDraft(JSON.stringify(merged, null, 2));
    setExtraBodyError('');
    onPatch({ extraBody: merged }, true);
  };

  const handleCopyTemplate = async () => {
    const json = exportProfileTemplate(profile);
    try {
      await navigator.clipboard.writeText(json);
      setCopyNotice(true);
      window.setTimeout(() => setCopyNotice(false), 2200);
    } catch {
      // ignore clipboard permission denial
    }
  };

  const handleImportSubmit = () => {
    try {
      const imported = parseProfileTemplates(importDraft);
      setImportError('');
      setImportDraft('');
      setImportOpen(false);
      onImportProfiles(imported);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('error.template.invalidJson'));
    }
  };

  return (
    <div className="mt-4 rounded-xl border border-slate-200/90 bg-slate-50/70">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:text-slate-900"
      >
        <span className="flex items-center gap-2">
          <span>
            {open ? '▾' : '▸'}{' '}
            {isZh
              ? '高级网关与企业自定义选项（协议 / 鉴权头 / 自定义 Header / 模板分享）'
              : 'Advanced & Enterprise Gateway Options (Protocol / Auth / Headers / Templates)'}
          </span>
          {hasAdvancedConfigured && (
            <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
              {isZh ? '已自定义' : 'Customized'}
            </span>
          )}
        </span>
        <span className="text-[11px] text-slate-400">{open ? (isZh ? '收起' : 'Collapse') : isZh ? '展开' : 'Expand'}</span>
      </button>

      {open && (
        <div className="flex flex-col gap-4 border-t border-slate-200/80 px-3.5 py-3.5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '接口协议' : 'API Protocol'}
              </label>
              <select
                value={apiFormat}
                onChange={(e) => {
                  const nextFormat = e.target.value as ProviderApiFormat;
                  const prevDefault = resolveDefaultAuthMode({ apiFormat });
                  const nextDefault = resolveDefaultAuthMode({ apiFormat: nextFormat });
                  // Preserve explicit custom auth (e.g. Enterprise Anthropic gateway using Bearer)
                  const nextAuth = authMode === prevDefault ? nextDefault : authMode;
                  onPatch({ apiFormat: nextFormat, authMode: nextAuth }, true);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500"
              >
                {API_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                {API_FORMAT_OPTIONS.find((o) => o.value === apiFormat)?.description}
              </p>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '鉴权方式' : 'Authentication'}
              </label>
              <select
                value={authMode}
                onChange={(e) => onPatch({ authMode: e.target.value as ProviderAuthMode }, true)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500"
              >
                {AUTH_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                {AUTH_MODE_OPTIONS.find((o) => o.value === authMode)?.description}
              </p>
            </div>
          </div>

          {authMode === 'custom-header' && (
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '自定义鉴权头名称' : 'Custom Auth Header Name'}
              </label>
              <input
                type="text"
                value={profile.authHeaderName ?? ''}
                onChange={(e) => onPatch({ authHeaderName: e.target.value })}
                placeholder="X-Gateway-Key"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
              />
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2 text-slate-700">
            <input
              type="checkbox"
              checked={Boolean(profile.exactEndpoint)}
              onChange={(e) => onPatch({ exactEndpoint: e.target.checked || undefined }, true)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>
              {isZh ? (
                <>
                  原样使用 Base URL 作为完整请求地址（不自动拼接{' '}
                  <code className="font-mono">/v1/chat/completions</code>）
                </>
              ) : (
                <>
                  Use Base URL verbatim without appending{' '}
                  <code className="font-mono">/v1/chat/completions</code>
                </>
              )}
            </span>
          </label>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              {isZh ? (
                <>
                  附加请求头 Custom Headers（每行一条 <code className="font-mono">Key: Value</code>）
                </>
              ) : (
                <>
                  Custom Headers (one <code className="font-mono">Key: Value</code> per line)
                </>
              )}
            </label>
            <textarea
              rows={2}
              value={headersDraft}
              onChange={(e) => {
                setHeadersDraft(e.target.value);
                onPatch({ customHeaders: parseHeadersText(e.target.value) });
              }}
              placeholder={'X-App-Id: juxta-reader\nX-Tenant-Id: team-ai'}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <label className="font-semibold text-slate-700">
                {isZh ? '附加请求体参数 Extra Body（JSON，可选）' : 'Extra Request Body (JSON, optional)'}
              </label>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => applyExtraBodySnippet({ reasoning: { effort: 'none' } })}
                  className="cursor-pointer rounded bg-white px-2 py-0.5 text-[10px] text-slate-600 ring-1 ring-slate-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  {isZh ? '+ OpenRouter 关思考' : '+ Disable OpenRouter reasoning'}
                </button>
                <button
                  type="button"
                  onClick={() => applyExtraBodySnippet({ enable_thinking: false })}
                  className="cursor-pointer rounded bg-white px-2 py-0.5 text-[10px] text-slate-600 ring-1 ring-slate-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  {isZh ? '+ Qwen/通用 关思考' : '+ enable_thinking: false'}
                </button>
              </div>
            </div>
            <textarea
              rows={2}
              value={extraBodyDraft}
              onChange={(e) => handleExtraBodyChange(e.target.value)}
              placeholder='{"enable_thinking": false}'
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
            />
            {extraBodyError && <p className="mt-1 text-[11px] text-red-600">{extraBodyError}</p>}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '输入单价（美元 / 1M tokens，可选）' : 'Input Price (USD / 1M tokens, optional)'}
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={profile.inputPricePerMillion ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const num = val === '' ? undefined : Number(val);
                  onPatch({
                    inputPricePerMillion:
                      num !== undefined && Number.isFinite(num) && num >= 0 ? num : undefined,
                  });
                }}
                placeholder={isZh ? '留空按内置价格表估算' : 'Default table estimate'}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '输出单价（美元 / 1M tokens，可选）' : 'Output Price (USD / 1M tokens, optional)'}
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={profile.outputPricePerMillion ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const num = val === '' ? undefined : Number(val);
                  onPatch({
                    outputPricePerMillion:
                      num !== undefined && Number.isFinite(num) && num >= 0 ? num : undefined,
                  });
                }}
                placeholder={isZh ? '留空按内置价格表估算' : 'Default table estimate'}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-3">
            <span className="text-[11px] text-slate-500">
              {isZh
                ? '团队分享：导出的 JSON 自动剥离 API Key，同事导入后填入自己的 Key 即可自动生效'
                : 'Team sharing: exported JSON never contains API keys'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyTemplate}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
              >
                {copyNotice
                  ? isZh
                    ? '✓ 已复制脱敏模板'
                    : '✓ Template copied'
                  : isZh
                    ? '复制脱敏模板'
                    : 'Copy template JSON'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportOpen((v) => !v);
                  setImportError('');
                }}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
              >
                {isZh ? '导入模板 JSON' : 'Import template'}
              </button>
            </div>
          </div>

          {importOpen && (
            <div className="rounded-lg border border-blue-200 bg-white p-3">
              <textarea
                rows={4}
                value={importDraft}
                onChange={(e) => setImportDraft(e.target.value)}
                placeholder={
                  isZh
                    ? '粘贴 juxta-provider-v1 JSON 模板…'
                    : 'Paste a juxta-provider-v1 JSON template…'
                }
                className="w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-900 outline-none focus:border-blue-500"
              />
              {importError && <p className="mt-1 text-[11px] text-red-600">{importError}</p>}
              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="cursor-pointer rounded px-2.5 py-1 text-[11px] text-slate-500 hover:bg-slate-100"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={!importDraft.trim()}
                  onClick={handleImportSubmit}
                  className="cursor-pointer rounded bg-blue-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {isZh ? '导入并启用' : 'Import & Select'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
