import type { ChatMessage } from '@/lib/llm/protocols';
import { getLanguagePromptName } from '@/lib/settings/defaults';
import { filterRelevantGlossary, formatGlossaryPromptBlock } from '@/lib/translation/glossary';
import type { GlossaryEntry, TargetLanguage, TextActionMode } from '@/types';

const MAX_SELECTED_TEXT_CHARS = 8000;
const MAX_CONTEXT_CHARS = 520;
const MAX_TITLE_CHARS = 120;

const EXPLAIN_SECTION_LABELS: Record<
  TargetLanguage,
  { translation: string; meaning: string; points: string }
> = {
  'zh-CN': { translation: '译文：', meaning: '语境含义：', points: '要点：' },
  en: { translation: 'Translation: ', meaning: 'In Context: ', points: 'Key Points: ' },
  ja: { translation: '訳文：', meaning: '文脈上の意味：', points: 'ポイント：' },
  ko: { translation: '번역: ', meaning: '문맥적 의미: ', points: '핵심 포인트: ' },
};

export interface TextActionPromptInput {
  mode: TextActionMode;
  text: string;
  context?: string;
  pageTitle?: string;
  targetLang: TargetLanguage;
  glossary?: GlossaryEntry[];
}

function clampText(raw: string | undefined, maxLen: number): string {
  if (!raw) return '';
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen).trimEnd()}…`;
}

function clampPreservingNewlines(raw: string | undefined, maxLen: number): string {
  if (!raw) return '';
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen).trimEnd()}…`;
}

/** Build messages for inline text translation (selection or input box) and contextual explanation. */
export function buildTextActionMessages(input: TextActionPromptInput): ChatMessage[] {
  const langName = getLanguagePromptName(input.targetLang);
  const selected =
    input.mode === 'translate'
      ? clampPreservingNewlines(input.text, MAX_SELECTED_TEXT_CHARS)
      : clampText(input.text, 1500);
  const context = clampText(input.context, MAX_CONTEXT_CHARS);
  const pageTitle = clampText(input.pageTitle, MAX_TITLE_CHARS);
  const matchedGlossary = filterRelevantGlossary(input.glossary, [selected]);
  const glossaryBlock = formatGlossaryPromptBlock(matchedGlossary);

  const contextLines: string[] = [];
  if (pageTitle) contextLines.push(`Page title: ${pageTitle}`);
  if (context && context !== selected) contextLines.push(`Surrounding context: ${context}`);

  if (input.mode === 'translate') {
    const promptParts = [
      `You are a precise technical and academic translator. Translate ONLY the user's target text into natural, idiomatic ${langName}.`,
      'Rules:',
      '1. Use the optional page title and surrounding context strictly to disambiguate domain terms, acronyms, and tone—do NOT translate the surrounding context.',
      '2. Output ONLY the translated text itself. No quotes, no labels, no extra commentary.',
      '3. Preserve original paragraph breaks / line breaks and keep code identifiers, API names, variable names, and brand names naturally where appropriate.',
    ];
    if (glossaryBlock) promptParts.push('', glossaryBlock);

    const userContent =
      contextLines.length > 0
        ? `${contextLines.join('\n')}\n\nSelected text to translate:\n${selected}`
        : `Selected text to translate:\n${selected}`;

    return [
      { role: 'system', content: promptParts.join('\n') },
      { role: 'user', content: userContent },
    ];
  }

  const labels = EXPLAIN_SECTION_LABELS[input.targetLang] ?? EXPLAIN_SECTION_LABELS['zh-CN'];
  const explainParts = [
    `You are a concise, expert reading assistant for engineers and researchers. Explain the selected text in ${langName}, grounded in its webpage context.`,
    'Rules:',
    '1. Be sharp, accurate, and concise (prefer under 180 words). Avoid filler or textbook boilerplate.',
    '2. Format cleanly in plain readable lines (no markdown headers or code fences):',
    `   ${labels.translation}<contextual accurate translation>`,
    `   ${labels.meaning}<what it specifically means in this technical/domain context>`,
    `   ${labels.points}<1-3 concise bullet points covering key terminology, idioms, or sentence structure; omit if trivial>`,
    '3. If the selection contains technical identifiers or idioms, clarify their real domain meaning instead of literal word-by-word translation.',
  ];
  if (glossaryBlock) explainParts.push('', glossaryBlock);

  const userContent =
    contextLines.length > 0
      ? `${contextLines.join('\n')}\n\nSelected text to explain:\n${selected}`
      : `Selected text to explain:\n${selected}`;

  return [
    { role: 'system', content: explainParts.join('\n') },
    { role: 'user', content: userContent },
  ];
}

export function extractSelectionContext(selection: Selection | null): string {
  if (!selection || selection.rangeCount === 0) return '';
  const anchor = selection.anchorNode;
  if (!anchor) return '';

  let el: HTMLElement | null =
    anchor.nodeType === Node.ELEMENT_NODE ? (anchor as HTMLElement) : anchor.parentElement;

  const blockTags = new Set([
    'P',
    'LI',
    'BLOCKQUOTE',
    'TD',
    'TH',
    'DD',
    'DT',
    'FIGCAPTION',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'ARTICLE',
    'SECTION',
    'DIV',
  ]);

  let depth = 0;
  while (el && depth < 6) {
    if (blockTags.has(el.tagName)) {
      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length >= 20) return clampText(text, MAX_CONTEXT_CHARS);
    }
    el = el.parentElement;
    depth++;
  }

  return '';
}
