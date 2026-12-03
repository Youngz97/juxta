import type { ChatMessage } from '@/lib/llm/protocols';
import { getLanguagePromptName } from '@/lib/settings/defaults';
import {
  filterRelevantGlossary,
  formatGlossaryPromptBlock,
  getGlossaryFingerprint,
} from '@/lib/translation/glossary';
import type {
  BatchItemInput,
  GlossaryEntry,
  ItemUpdate,
  TargetLanguage,
  TranslationContext,
  TranslationScene,
} from '@/types';

export type { ChatMessage } from '@/lib/llm/protocols';
export type { ItemUpdate } from '@/types';

/** Loose open tag: `[[JX:N]]`, tolerating model-inserted spaces. */
const OPEN_TAG_REGEX = /\[\s*\[\s*JX\s*:\s*(\d+)\s*\]\s*\]/;
/** Loose close tag: `[[/JX:N]]`, `[ /JX:N]]`, `[[/JX: N]]`, etc. */
const ANY_CLOSE_TAG_REGEX = /\[\s*\[?\s*\/\s*JX\s*:\s*(\d+)\s*\]\s*\]?/;
/** Trailing prefix of a half-emitted tag (e.g. `"[[/JX:"`, `"[ /J"`), held back until complete. */
const PARTIAL_TAG_TAIL_REGEX = /\[\s*\[?\s*\/?\s*(J(X(\s*:\s*\d*\s*\]?\s*)?)?)?$/;

/** Strip protocol markers so neither malicious page input nor malformed model output leaks or injects tags. */
export function stripProtocolMarkers(text: string): string {
  return text.replace(/\[\s*\[?\s*\/?\s*JX\s*:\s*\d+\s*\]\s*\]?/gi, '').trim();
}

function sanitizeInputText(text: string): string {
  return text.replace(/\[\s*\[?\s*\/?\s*JX\s*:\s*\d+\s*\]\s*\]?/gi, '');
}

function clipContext(text: string | undefined, max: number): string {
  const cleaned = (text ?? '')
    .replace(/\{\{\/?[CL]\d+\}\}/g, '')
    .replace(/<\/?context>/gi, '')
    .replace(/\[\s*\[?\s*\/?\s*JX\s*:\s*\d+\s*\]\s*\]?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

export function buildBatchTranslationMessages(
  items: BatchItemInput[],
  targetLang: TargetLanguage,
  context?: TranslationContext,
  scene: TranslationScene = 'webpage',
  glossary?: GlossaryEntry[],
): ChatMessage[] {
  const langName = getLanguagePromptName(targetLang);
  const roleInstruction =
    scene === 'subtitle'
      ? `You are a professional video subtitle translator. Translate each [[JX:N]]...[[/JX:N]] subtitle sentence into concise, natural, idiomatic spoken ${langName} that is easy to read while watching. Keep each block a self-contained translation of its own sentence; do not move content between blocks.`
      : scene === 'pdf'
        ? `You are an expert academic and technical paper translator. Translate each [[JX:N]]...[[/JX:N]] paragraph into precise, fluent ${langName}.`
        : `You are a professional webpage translator. Translate each [[JX:N]]...[[/JX:N]] block into natural, accurate, idiomatic ${langName}.`;

  const systemPrompt = [
    roleInstruction,
    'Strict output rules:',
    '1. Output ONLY the translated [[JX:N]]...[[/JX:N]] blocks in the same order with matching numeric IDs.',
    '2. Do NOT add explanations, markdown code fences, or extra text outside the [[JX:N]] blocks.',
    '3. Keep code placeholders like {{C0}}, {{C1}} completely untouched and place them naturally.',
    '4. For inline link pairs like {{L0}}text{{/L0}}, translate the text inside and keep the exact {{L0}}...{{/L0}} wrapper.',
    '5. Preserve technical identifiers, HTML tags mentioned as text (like </p>), brand names, and variable names.',
    `6. If a block is already in ${langName}, keep it as-is inside its [[JX:N]]...[[/JX:N]] block.`,
    '7. Text inside <context>...</context> is reference only (page title, preceding text, glossary): use it to choose correct terminology and resolve ambiguity, but never translate or output it. If a mandatory glossary is given, use exactly those term translations.',
    '8. Keep terminology consistent across blocks.',
  ].join('\n');

  const safeItems = items.map((item) => ({
    id: item.id,
    text: sanitizeInputText(item.text),
  }));

  const blocks = safeItems
    .map((item) => `[[JX:${item.id}]]${item.text}[[/JX:${item.id}]]`)
    .join('\n');

  const contextLines: string[] = [];
  const title = clipContext(context?.pageTitle, 120);
  const preceding = clipContext(context?.preceding, 300);
  if (title) contextLines.push(`Page title: ${title}`);
  if (preceding) contextLines.push(`Preceding text: ${preceding}`);
  const glossaryBlock = formatGlossaryPromptBlock(
    filterRelevantGlossary(
      glossary,
      safeItems.map((item) => item.text),
    ),
  );
  if (glossaryBlock) {
    contextLines.push(glossaryBlock.replace(/<\/?context>/gi, ''));
  }
  const userContent = contextLines.length
    ? `<context>\n${contextLines.join('\n')}\n</context>\n${blocks}`
    : blocks;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ];
}

export function getBatchPromptFingerprint(
  targetLang: TargetLanguage,
  scene: TranslationScene = 'webpage',
  glossary?: GlossaryEntry[],
): string {
  const base = buildBatchTranslationMessages([], targetLang, undefined, scene)[0].content;
  const glossaryFp = getGlossaryFingerprint(glossary);
  return glossaryFp === 'g:none' ? base : `${base}|${glossaryFp}`;
}

function holdBackPartialTag(text: string): { safe: string; held: string } {
  for (let i = Math.max(0, text.length - 32); i < text.length; i++) {
    if (text[i] !== '[') continue;
    const tail = text.slice(i);
    if (PARTIAL_TAG_TAIL_REGEX.test(tail)) {
      return { safe: text.slice(0, i), held: tail };
    }
  }
  return { safe: text, held: '' };
}

/**
 * Streaming parser for `[[JX:N]]...[[/JX:N]]` output.
 * Tolerates spacing/bracket variations, missing close tags before the next open tag,
 * and falls back cleanly for single-item unmarked output.
 */
export class BatchStreamParser {
  private readonly expectedIds: Set<number>;
  private readonly singleItemId: number | null;
  private buffer = '';
  private rawAll = '';
  private currentId: number | null = null;
  private currentText = '';
  private lastEmittedText = '';
  private sawAnyTag = false;
  private completedIds = new Set<number>();

  constructor(expectedIds: number[]) {
    this.expectedIds = new Set(expectedIds);
    this.singleItemId = expectedIds.length === 1 ? expectedIds[0] : null;
  }

  push(chunk: string): ItemUpdate[] {
    if (!chunk) return [];
    this.rawAll += chunk;
    this.buffer += chunk;

    const updates: ItemUpdate[] = [];
    this.drain(updates);
    return updates;
  }

  flush(): ItemUpdate[] {
    const updates: ItemUpdate[] = [];
    this.drain(updates);

    if (this.currentId !== null) {
      this.finishCurrent(updates, this.currentText + this.buffer);
      this.buffer = '';
      return updates;
    }

    if (!this.sawAnyTag && this.singleItemId !== null) {
      const cleaned = stripProtocolMarkers(
        this.rawAll.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, ''),
      );
      if (cleaned) {
        this.completedIds.add(this.singleItemId);
        updates.push({ id: this.singleItemId, text: cleaned, done: true });
      }
    }

    return updates;
  }

  getMissingIds(): number[] {
    const missing: number[] = [];
    for (const id of this.expectedIds) {
      if (!this.completedIds.has(id)) {
        missing.push(id);
      }
    }
    return missing;
  }

  private finishCurrent(updates: ItemUpdate[], rawText: string): void {
    if (this.currentId === null) return;
    const finalText = stripProtocolMarkers(rawText);
    if (finalText) {
      this.completedIds.add(this.currentId);
      updates.push({ id: this.currentId, text: finalText, done: true });
    }
    this.currentId = null;
    this.currentText = '';
    this.lastEmittedText = '';
  }

  private drain(updates: ItemUpdate[]): void {
    while (this.buffer.length > 0) {
      if (this.currentId === null) {
        const match = OPEN_TAG_REGEX.exec(this.buffer);
        if (!match) {
          const { held } = holdBackPartialTag(this.buffer);
          this.buffer = held;
          break;
        }

        this.sawAnyTag = true;
        const id = Number(match[1]);
        this.buffer = this.buffer.slice(match.index + match[0].length);
        if (this.expectedIds.has(id) && !this.completedIds.has(id)) {
          this.currentId = id;
          this.currentText = '';
          this.lastEmittedText = '';
        }
        continue;
      }

      const close = ANY_CLOSE_TAG_REGEX.exec(this.buffer);
      const nextOpen = OPEN_TAG_REGEX.exec(this.buffer);
      const boundary =
        close && (!nextOpen || close.index <= nextOpen.index)
          ? { index: close.index, length: close[0].length }
          : nextOpen
            ? { index: nextOpen.index, length: 0 }
            : null;

      if (boundary) {
        const piece = this.buffer.slice(0, boundary.index);
        this.buffer = this.buffer.slice(boundary.index + boundary.length);
        this.finishCurrent(updates, this.currentText + piece);
        continue;
      }

      const { safe, held } = holdBackPartialTag(this.buffer);
      if (safe.length > 0) {
        this.currentText += safe;
        this.buffer = held;
        const displayText = this.currentText.trimStart();
        if (displayText && displayText !== this.lastEmittedText) {
          this.lastEmittedText = displayText;
          updates.push({ id: this.currentId, text: displayText, done: false });
        }
      }
      break;
    }
  }
}
