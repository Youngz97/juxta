import type { GlossaryEntry } from '@/types';

/**
 * 筛选当前批次文本中实际出现过的术语，减少无关提示词占用 Token
 */
export function filterRelevantGlossary(
  entries: GlossaryEntry[] | undefined,
  texts: string[],
): GlossaryEntry[] {
  if (!entries || entries.length === 0 || texts.length === 0) return [];
  const enabled = entries.filter(
    (e) => e.enabled && e.source.trim().length > 0 && e.target.trim().length > 0,
  );
  if (enabled.length === 0) return [];

  const combined = texts.join('\n');
  const combinedLower = combined.toLowerCase();

  return enabled.filter((entry) => {
    const src = entry.source.trim();
    const isAsciiWord = /^[A-Za-z0-9_.-]+$/.test(src);
    if (isAsciiWord) {
      const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`, 'i').test(combined);
    }
    return combinedLower.includes(src.toLowerCase());
  });
}

/**
 * 格式化术语表指令，供 System Prompt 注入
 */
export function formatGlossaryPromptBlock(entries: GlossaryEntry[]): string {
  if (entries.length === 0) return '';
  const lines = entries.map((e) => {
    const base = `- "${e.source.trim()}" -> "${e.target.trim()}"`;
    return e.note?.trim() ? `${base} (${e.note.trim()})` : base;
  });
  return `Mandatory glossary (strictly follow these term translations):\n${lines.join('\n')}`;
}

/**
 * 生成启用术语表的稳定指纹，确保修改术语后缓存自动失效
 */
export function getGlossaryFingerprint(entries: GlossaryEntry[] | undefined): string {
  if (!entries || entries.length === 0) return 'g:none';
  const active = entries
    .filter((e) => e.enabled && e.source.trim() && e.target.trim())
    .map((e) => {
      const note = e.note?.trim();
      return note
        ? `${e.source.trim().toLowerCase()}=${e.target.trim()}(${note})`
        : `${e.source.trim().toLowerCase()}=${e.target.trim()}`;
    })
    .sort();
  if (active.length === 0) return 'g:none';
  return `g:${active.join(';')}`;
}

/**
 * 支持用多行文本快速导入术语表：每行支持 `source => target`、`source -> target`、`source = target` 或制表符分隔
 */
export function parseGlossaryLines(raw: string): GlossaryEntry[] {
  const results: GlossaryEntry[] = [];
  const seen = new Set<string>();
  const lines = raw.split(/\r?\n/);

  let idx = 1;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    let sepIndex = -1;
    let sepLen = 0;
    for (const sep of ['=>', '->', '\t', '=']) {
      const pos = line.indexOf(sep);
      if (pos > 0) {
        sepIndex = pos;
        sepLen = sep.length;
        break;
      }
    }

    if (sepIndex <= 0) continue;
    const source = line.slice(0, sepIndex).trim();
    const target = line.slice(sepIndex + sepLen).trim();
    if (!source || !target) continue;

    const key = source.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      id: `gloss-${Date.now()}-${idx++}`,
      source,
      target,
      enabled: true,
    });
  }

  return results;
}
