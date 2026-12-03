import { describe, expect, it } from 'vitest';
import { buildTextActionMessages } from '@/lib/translation/text-action-prompt';

describe('buildTextActionMessages', () => {
  it('injects page title and surrounding context for translate mode', () => {
    const messages = buildTextActionMessages({
      mode: 'translate',
      text: 'mutating props in place',
      context:
        "Don't shoot yourself in the foot by mutating props in place inside a React component.",
      pageTitle: 'React Concurrent Rendering Guide',
      targetLang: 'zh-CN',
    });

    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('Simplified Chinese');
    expect(messages[1].content).toContain('Page title: React Concurrent Rendering Guide');
    expect(messages[1].content).toContain('Surrounding context:');
    expect(messages[1].content).toContain('Selected text to translate:\nmutating props in place');
  });

  it('omits duplicate context when selection equals full context', () => {
    const messages = buildTextActionMessages({
      mode: 'translate',
      text: 'Concurrent rendering',
      context: 'Concurrent rendering',
      targetLang: 'zh-CN',
    });

    expect(messages[1].content).not.toContain('Surrounding context:');
  });

  it('localizes explain section labels by target language and clamps long inputs', () => {
    const longContext = 'a'.repeat(900);
    const zhMessages = buildTextActionMessages({
      mode: 'explain',
      text: 'silver bullet',
      context: longContext,
      targetLang: 'zh-CN',
    });
    expect(zhMessages[0].content).toContain('译文：');
    expect(zhMessages[0].content).toContain('语境含义：');
    expect(zhMessages[1].content.length).toBeLessThan(700);

    const enMessages = buildTextActionMessages({
      mode: 'explain',
      text: '银弹',
      context: '软件工程没有银弹。',
      targetLang: 'en',
    });
    expect(enMessages[0].content).toContain('Translation:');
    expect(enMessages[0].content).toContain('In Context:');
    expect(enMessages[0].content).not.toContain('译文：');
  });
});
