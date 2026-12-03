import { describe, expect, it } from 'vitest';
import { buildBatchTranslationMessages, getBatchPromptFingerprint } from '@/lib/translation/batch-protocol';
import {
  filterRelevantGlossary,
  getGlossaryFingerprint,
  parseGlossaryLines,
} from '@/lib/translation/glossary';
import type { GlossaryEntry } from '@/types';

describe('glossary utilities', () => {
  const entries: GlossaryEntry[] = [
    { id: '1', source: 'props', target: 'props', note: 'React 属性', enabled: true },
    { id: '2', source: 'AI', target: '人工智能', enabled: true },
    { id: '3', source: 'disabled-term', target: '禁用', enabled: false },
  ];

  it('filters only matching enabled glossary entries with ASCII word boundaries', () => {
    // "wait" contains "ai" as substring, must NOT match word-bounded "AI"
    const firstMatch = filterRelevantGlossary(entries, ['Please wait while mutating props in place.']);
    expect(firstMatch.map((e) => e.source)).toEqual(['props']);

    const secondMatch = filterRelevantGlossary(entries, ['Modern AI systems and disabled-term']);
    expect(secondMatch.map((e) => e.source)).toEqual(['AI']);
  });

  it('changes fingerprint when active glossary entries change', () => {
    const fp1 = getGlossaryFingerprint(entries);
    const fp2 = getGlossaryFingerprint([
      ...entries,
      { id: '4', source: 'LLM', target: '大语言模型', enabled: true },
    ]);
    expect(fp1).not.toBe(fp2);
    expect(getBatchPromptFingerprint('zh-CN', 'webpage', entries)).not.toBe(
      getBatchPromptFingerprint('zh-CN', 'webpage', []),
    );
  });

  it('parses bulk glossary lines with =>, ->, =, and tabs', () => {
    const parsed = parseGlossaryLines(`
      # comment line
      props => props
      LLM -> 大语言模型
      token = 词元
      kv cache\tKV 缓存
      props => duplicate ignored
    `);
    expect(parsed.map((p) => [p.source, p.target])).toEqual([
      ['props', 'props'],
      ['LLM', '大语言模型'],
      ['token', '词元'],
      ['kv cache', 'KV 缓存'],
    ]);
  });

  it('injects page context, preceding text, and matching glossary into batch prompt', () => {
    const msgs = buildBatchTranslationMessages(
      [{ id: 1, text: 'Avoid mutating props directly.' }],
      'zh-CN',
      { pageTitle: 'React Docs', preceding: 'Components receive immutable inputs.' },
      'webpage',
      entries,
    );
    expect(msgs[1].content).toContain('"props" -> "props"');
    expect(msgs[1].content).not.toContain('"AI"');
    expect(msgs[1].content).toContain('Page title: React Docs');
    expect(msgs[1].content).toContain('Preceding text: Components receive immutable inputs.');
    // 术语表放在 user 消息里，系统提示词保持稳定（利于服务商的提示词缓存）
    expect(msgs[0].content).not.toContain('props');
  });
});
