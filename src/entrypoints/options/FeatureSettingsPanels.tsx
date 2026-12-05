import { useEffect, useRef, useState } from 'react';
import { SectionCard, ToggleCard } from '@/entrypoints/options/OptionPrimitives';
import { getUiLocale, t } from '@/lib/i18n';
import { TARGET_LANGUAGES } from '@/lib/settings/defaults';
import { parseGlossaryLines } from '@/lib/translation/glossary';
import type { SitePolicy, TargetLanguage, UserSettings } from '@/types';

interface Props {
  settings: UserSettings;
  persist: (next: UserSettings) => Promise<void>;
  persistDebounced: (next: UserSettings) => void;
}

const labelClass = 'mb-1.5 block text-xs font-semibold text-slate-700';

function glossaryToText(settings: UserSettings): string {
  return settings.glossary
    .filter((e) => e.enabled)
    .map((e) => `${e.source} => ${e.target}`)
    .join('\n');
}

export default function FeatureSettingsPanels({ settings, persist, persistDebounced }: Props) {
  const isZh = getUiLocale() === 'zh-CN';
  const savedGlossaryText = glossaryToText(settings);
  const [glossaryText, setGlossaryText] = useState(savedGlossaryText);
  const [glossaryNotice, setGlossaryNotice] = useState('');
  const prevSavedRef = useRef(savedGlossaryText);

  useEffect(() => {
    if (savedGlossaryText !== prevSavedRef.current) {
      const wasClean = glossaryText.trim() === prevSavedRef.current.trim();
      prevSavedRef.current = savedGlossaryText;
      if (wasClean) {
        setGlossaryText(savedGlossaryText);
      }
    }
  }, [savedGlossaryText, glossaryText]);

  const glossaryDirty = glossaryText.trim() !== savedGlossaryText.trim();
  const subtitle = settings.subtitle;
  const input = settings.inputTranslate;
  const policyEntries = Object.entries(settings.sitePolicies).sort(([a], [b]) => a.localeCompare(b));

  const saveGlossary = async () => {
    const entries = parseGlossaryLines(glossaryText);
    const formatted = entries.map((e) => `${e.source} => ${e.target}`).join('\n');
    prevSavedRef.current = formatted;
    setGlossaryText(formatted);
    await persist({ ...settings, glossary: entries });
    setGlossaryNotice(
      isZh ? `已保存 ${entries.length} 条术语` : `Saved ${entries.length} terms`,
    );
    window.setTimeout(() => setGlossaryNotice(''), 2000);
  };

  const removeSitePolicy = (host: string) => {
    const next = { ...settings.sitePolicies };
    delete next[host];
    void persist({ ...settings, sitePolicies: next });
  };

  return (
    <>
      <SectionCard
        title={
          isZh
            ? '4. 视频双语字幕（YouTube / Netflix）'
            : '4. Video Bilingual Subtitles (YouTube & Netflix)'
        }
        description={
          isZh
            ? '直接复用播放器已加载的字幕（YouTube JSON3/XML、Netflix TTML/WebVTT），零额外请求；支持官方双语轨直显、按句重组与可跳转侧栏。'
            : 'Reuses caption streams already loaded by YouTube and Netflix players with zero extra requests, human-track detection, and a searchable transcript sidebar.'
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <ToggleCard
            label={isZh ? '自动开启双语字幕' : 'Enable bilingual subtitles'}
            checked={subtitle.enabled}
            onChange={(v) => void persist({ ...settings, subtitle: { ...subtitle, enabled: v } })}
          />
          <ToggleCard
            label={isZh ? '显示原文' : 'Show original subtitles'}
            hint={isZh ? '关闭后只显示译文' : 'Disable to show translations only'}
            checked={subtitle.bilingual}
            onChange={(v) => void persist({ ...settings, subtitle: { ...subtitle, bilingual: v } })}
          />
          <ToggleCard
            label={isZh ? '用大模型校正自动字幕断句' : 'LLM sentence refinement for ASR'}
            hint={
              isZh
                ? '需配置大模型；无标点自动字幕提升明显'
                : 'Uses your configured LLM to punctuate unpunctuated ASR captions'
            }
            checked={subtitle.useLlmSegmentation}
            onChange={(v) =>
              void persist({ ...settings, subtitle: { ...subtitle, useLlmSegmentation: v } })
            }
          />
          <div className="rounded-xl border border-slate-200 px-3.5 py-2.5">
            <span className={labelClass}>
              {isZh ? `译文字号：${subtitle.fontSize}px` : `Subtitle size: ${subtitle.fontSize}px`}
            </span>
            <input
              type="range"
              min={13}
              max={36}
              value={subtitle.fontSize}
              className="w-full accent-blue-600"
              onChange={(e) =>
                persistDebounced({
                  ...settings,
                  subtitle: { ...subtitle, fontSize: Number(e.target.value) },
                })
              }
            />
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={isZh ? '5. 输入框翻译' : '5. Input-Box Translation'}
        description={
          isZh
            ? '在网页输入框中按 Option/Alt + T 将草稿原地译为目标语言（可选开启连按三下空格触发），支持一键撤销。'
            : 'Press Option/Alt + T in any input field to translate your draft in place (optional triple-Space trigger) with 1-click undo.'
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <ToggleCard
            label={isZh ? '启用输入框翻译' : 'Enable input-box translation'}
            hint={isZh ? '默认仅通过 Option/Alt + T 触发' : 'Triggered via Option/Alt + T'}
            checked={input.enabled}
            onChange={(v) =>
              void persist({ ...settings, inputTranslate: { ...input, enabled: v } })
            }
          />
          <div className="rounded-xl border border-slate-200 px-3.5 py-2.5">
            <span className={labelClass}>{isZh ? '翻译成' : 'Target language'}</span>
            <select
              value={input.targetLang}
              className="w-full cursor-pointer rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
              onChange={(e) =>
                void persist({
                  ...settings,
                  inputTranslate: { ...input, targetLang: e.target.value as TargetLanguage },
                })
              }
            >
              {TARGET_LANGUAGES.map((lang) => (
                <option key={lang.value} value={lang.value}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>
          {input.enabled && (
            <div className="sm:col-span-2">
              <ToggleCard
                label={isZh ? '连按三下空格触发' : 'Trigger by triple Space'}
                hint={
                  isZh
                    ? '连续快速按三下空格即可原地翻译；关闭可避免在文档或编辑器中误触'
                    : 'Press Space three times quickly to translate; leave off to avoid accidental triggers in editors'
                }
                checked={input.triggerByTripleSpace}
                onChange={(v) =>
                  void persist({
                    ...settings,
                    inputTranslate: { ...input, triggerByTripleSpace: v },
                  })
                }
              />
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard
        title={isZh ? '6. 自定义术语表' : '6. Custom Glossary'}
        description={
          isZh
            ? '大模型翻译网页、字幕与 PDF 时强制遵循术语表（每行一条：source => target，# 开头为注释）。'
            : 'Enforced across webpage, subtitle, and PDF LLM translations (one rule per line: source => target).'
        }
        badge={
          glossaryDirty ? (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
              {isZh ? '有未保存改动' : 'Unsaved changes'}
            </span>
          ) : undefined
        }
      >
        <textarea
          value={glossaryText}
          onChange={(e) => setGlossaryText(e.target.value)}
          rows={5}
          placeholder={'Transformer => Transformer\ntoken => 词元\nKV cache => KV 缓存'}
          className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
        />
        <div className="mt-2 flex items-center gap-3">
          <button
            type="button"
            onClick={saveGlossary}
            disabled={!glossaryDirty}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              glossaryDirty
                ? 'cursor-pointer bg-blue-600 text-white hover:bg-blue-700'
                : 'cursor-default bg-slate-100 text-slate-400'
            }`}
          >
            {isZh ? '保存术语表' : 'Save glossary'}
          </button>
          <span className="text-xs text-slate-500">
            {glossaryNotice ||
              (isZh
                ? `当前 ${settings.glossary.filter((e) => e.enabled).length} 条`
                : `${settings.glossary.filter((e) => e.enabled).length} active terms`)}
          </span>
        </div>
      </SectionCard>

      <SectionCard
        title={isZh ? '7. 按网站策略' : '7. Per-Site Rules'}
        description={
          isZh
            ? '可在工具栏弹窗中对任意网站设置「总是翻译」或「永不翻译」，在此集中管理。'
            : 'Manage sites marked as Always translate or Never translate from the toolbar popup.'
        }
      >
        {policyEntries.length === 0 ? (
          <p className="text-xs text-slate-400">
            {isZh ? '还没有自定义网站规则' : 'No per-site rules configured yet'}
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {policyEntries.map(([host, policy]) => (
              <li key={host} className="flex items-center justify-between px-3.5 py-2 text-sm">
                <span className="font-mono text-slate-800">{host}</span>
                <span className="flex items-center gap-3">
                  <span className={policy === 'never' ? 'text-slate-500' : 'text-blue-700'}>
                    {(policy as SitePolicy) === 'always'
                      ? t('popup.policyAlways')
                      : t('popup.policyNever')}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeSitePolicy(host)}
                    className="cursor-pointer text-xs text-slate-400 hover:text-red-600"
                  >
                    {t('common.delete')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </>
  );
}
