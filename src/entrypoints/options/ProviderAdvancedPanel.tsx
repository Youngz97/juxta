import { useEffect, useState } from 'react';
import { getUiLocale } from '@/lib/i18n';
import { resolveDefaultAuthMode } from '@/lib/llm/transport';
import { API_FORMAT_OPTIONS, AUTH_MODE_OPTIONS } from '@/lib/settings/provider-presets';
import { isSafeRecordKey } from '@/lib/settings/storage';
import type { ProviderApiFormat, ProviderAuthMode, ProviderProfile } from '@/types';

interface Props {
  profile: ProviderProfile;
  onPatch: (patch: Partial<ProviderProfile>, immediate?: boolean) => void;
  onFlush: () => Promise<void>;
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

export default function ProviderAdvancedPanel({ profile, onPatch, onFlush }: Props) {
  const isZh = getUiLocale() === 'zh-CN';
  const [open, setOpen] = useState(false);
  const [headersDraft, setHeadersDraft] = useState(() => serializeHeaders(profile.customHeaders));
  const [extraBodyDraft, setExtraBodyDraft] = useState(() => serializeExtraBody(profile.extraBody));
  const [extraBodyError, setExtraBodyError] = useState('');

  const serializedHeaders = serializeHeaders(profile.customHeaders);
  const serializedExtraBody = serializeExtraBody(profile.extraBody);

  useEffect(() => {
    setHeadersDraft(serializedHeaders);
    setExtraBodyDraft(serializedExtraBody);
    setExtraBodyError('');
  }, [profile.id]);

  useEffect(() => {
    if (parseHeadersText(headersDraft) === undefined && !serializedHeaders) return;
    const currentParsed = serializeHeaders(parseHeadersText(headersDraft));
    if (currentParsed !== serializedHeaders) {
      setHeadersDraft(serializedHeaders);
    }
  }, [serializedHeaders]);

  useEffect(() => {
    if (extraBodyError) return;
    const currentTrimmed = extraBodyDraft.trim();
    if (!currentTrimmed && !serializedExtraBody) return;
    try {
      const normalized = currentTrimmed ? JSON.stringify(JSON.parse(currentTrimmed), null, 2) : '';
      if (normalized !== serializedExtraBody) {
        setExtraBodyDraft(serializedExtraBody);
      }
    } catch {
      // keep user's in-progress draft
    }
  }, [serializedExtraBody]);

  const apiFormat: ProviderApiFormat = profile.apiFormat ?? 'openai';
  const authMode: ProviderAuthMode = resolveDefaultAuthMode(profile);
  const defaultAuthForFormat = resolveDefaultAuthMode({ apiFormat });

  const hasAdvancedConfigured = Boolean(
    apiFormat !== 'openai' ||
      authMode !== defaultAuthForFormat ||
      profile.exactEndpoint ||
      (profile.customHeaders && Object.keys(profile.customHeaders).length > 0) ||
      (profile.extraBody && Object.keys(profile.extraBody).length > 0),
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

  return (
    <div className="mt-4 rounded-xl border border-slate-200/90 bg-slate-50/70">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:text-slate-900"
      >
        <span className="flex items-center gap-2">
          <span>
            {open ? '▾' : '▸'} {isZh ? '高级选项' : 'Advanced options'}
          </span>
          {hasAdvancedConfigured && (
            <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
              {isZh ? '已自定义' : 'Customized'}
            </span>
          )}
        </span>
        <span className="text-[11px] text-slate-400">
          {open ? (isZh ? '收起' : 'Collapse') : isZh ? '展开' : 'Expand'}
        </span>
      </button>

      {open && (
        <div className="flex flex-col gap-3 border-t border-slate-200/80 px-3.5 py-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '接口协议' : 'API Protocol'}
              </label>
              <select
                value={apiFormat}
                title={API_FORMAT_OPTIONS.find((o) => o.value === apiFormat)?.description}
                onChange={(e) => {
                  const nextFormat = e.target.value as ProviderApiFormat;
                  const prevDefault = resolveDefaultAuthMode({ apiFormat });
                  const nextDefault = resolveDefaultAuthMode({ apiFormat: nextFormat });
                  const nextAuth = authMode === prevDefault ? nextDefault : authMode;
                  onPatch({ apiFormat: nextFormat, authMode: nextAuth }, true);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500"
              >
                {API_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} title={opt.description}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '鉴权方式' : 'Authentication'}
              </label>
              <select
                value={authMode}
                title={AUTH_MODE_OPTIONS.find((o) => o.value === authMode)?.description}
                onChange={(e) => onPatch({ authMode: e.target.value as ProviderAuthMode }, true)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-blue-500"
              >
                {AUTH_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} title={opt.description}>
                    {opt.label}
                  </option>
                ))}
              </select>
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
                onBlur={() => void onFlush()}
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
              {isZh
                ? '完整地址模式（原样请求 Base URL，不自动拼接接口路径）'
                : 'Exact endpoint URL (send requests to Base URL verbatim)'}
            </span>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                {isZh ? '附加请求头（每行 Key: Value）' : 'Custom Headers (Key: Value)'}
              </label>
              <textarea
                rows={2}
                value={headersDraft}
                onChange={(e) => {
                  setHeadersDraft(e.target.value);
                  onPatch({ customHeaders: parseHeadersText(e.target.value) });
                }}
                onBlur={() => void onFlush()}
                placeholder={'X-App-Id: juxta-reader'}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
                <label className="font-semibold text-slate-700">
                  {isZh ? '附加请求体（JSON）' : 'Extra Body (JSON)'}
                </label>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => applyExtraBodySnippet({ reasoning: { effort: 'none' } })}
                    className="cursor-pointer rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600 ring-1 ring-slate-200 hover:bg-blue-50 hover:text-blue-700"
                  >
                    {isZh ? '+ OpenRouter 关思考' : '+ No reasoning'}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyExtraBodySnippet({ enable_thinking: false })}
                    className="cursor-pointer rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600 ring-1 ring-slate-200 hover:bg-blue-50 hover:text-blue-700"
                  >
                    {isZh ? '+ Qwen/通用 关思考' : '+ enable_thinking: false'}
                  </button>
                </div>
              </div>
              <textarea
                rows={2}
                value={extraBodyDraft}
                onChange={(e) => handleExtraBodyChange(e.target.value)}
                onBlur={() => void onFlush()}
                placeholder='{"enable_thinking": false}'
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500"
              />
              {extraBodyError && <p className="mt-1 text-[11px] text-red-600">{extraBodyError}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
