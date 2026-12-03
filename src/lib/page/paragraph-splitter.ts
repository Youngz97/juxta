/**
 * 长段落切分：把视口内的长段落按句子切成若干段并行翻译，缩短「整屏译完」的等待。
 * 只在句子边界切，不切开链接标记 {{Ln}}…{{/Ln}}，占位符 {{Cn}} 原样留在所在句子里。
 */

/** 超过这个长度（字符）的段落才切分 */
export const SPLIT_MIN_CHARS = 420;
/** 每段的目标长度（字符） */
export const SEGMENT_TARGET_CHARS = 260;

// 句末标点（含中文），后面跟空白，再接大写字母、数字、引号、括号或占位符开头
const SENTENCE_BOUNDARY = /([.!?。！？]["'”’)\]]?)\s+(?=[A-Z0-9"“'‘(\[{])/g;

/** 粗略过滤缩写（e.g. / i.e. / Mr. / Fig. 等），避免在缩写后切开 */
const ABBREVIATION_TAIL =
  /(?:\b(?:e\.g|i\.e|etc|vs|cf|al|Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|No|Fig|Eq|Sec|Ch|Vol|pp|approx|U\.S|U\.K)\.)$/i;

function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  let match: RegExpExecArray | null;
  SENTENCE_BOUNDARY.lastIndex = 0;
  while ((match = SENTENCE_BOUNDARY.exec(text)) !== null) {
    const end = match.index + match[1].length;
    const candidate = text.slice(start, end);
    if (ABBREVIATION_TAIL.test(candidate)) continue;
    if (!isLinkBalanced(candidate)) continue;
    sentences.push(candidate.trim());
    start = match.index + match[0].length;
  }
  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

/** 片段内 {{Ln}} 与 {{/Ln}} 是否成对出现（不允许把一个链接切成两半） */
function isLinkBalanced(fragment: string): boolean {
  const open = fragment.match(/\{\{L\d+\}\}/g)?.length ?? 0;
  const close = fragment.match(/\{\{\/L\d+\}\}/g)?.length ?? 0;
  return open === close;
}

/**
 * 把长段落切成若干段（每段由完整句子组成，长度约 SEGMENT_TARGET_CHARS）。
 * 不需要切分时返回只含原文的单元素数组。
 */
export function splitLongText(
  text: string,
  options: { minChars?: number; targetChars?: number } = {},
): string[] {
  const minChars = options.minChars ?? SPLIT_MIN_CHARS;
  const targetChars = options.targetChars ?? SEGMENT_TARGET_CHARS;
  if (text.length < minChars) return [text];

  const sentences = splitSentences(text);
  if (sentences.length < 2) return [text];

  const segments: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && current.length + 1 + sentence.length > targetChars) {
      segments.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) segments.push(current);

  // 最后一段太短时并入前一段，避免出现孤零零的半句
  if (segments.length > 1 && segments[segments.length - 1].length < targetChars / 3) {
    const last = segments.pop() as string;
    segments[segments.length - 1] = `${segments[segments.length - 1]} ${last}`;
  }
  return segments.length > 1 ? segments : [text];
}

/** 拼接各段译文：中日韩目标语言不加空格 */
export function joinSegmentTranslations(parts: string[], targetLang: string): string {
  const separator = /^(zh|ja|ko)/i.test(targetLang) ? '' : ' ';
  return parts.map((p) => p.trim()).filter(Boolean).join(separator);
}
