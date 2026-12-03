import { describe, expect, it } from 'vitest';
import {
  detectPageIsTargetLanguage,
  isSampleInTargetLanguage,
} from '@/lib/page/language';

describe('isSampleInTargetLanguage', () => {
  it('recognizes pure Chinese and Chinese-English mixed tech blogs as zh-CN', () => {
    expect(
      isSampleInTargetLanguage(
        '本文介绍如何使用深度学习和流式渲染构建轻量级浏览器翻译插件，让技术阅读更顺畅。',
        'zh-CN',
      ),
    ).toBe(true);

    // 中文技术文章中夹杂大量英文框架/API 名称，依然应判定为中文页
    expect(
      isSampleInTargetLanguage(
        '在 React 19 中使用 startTransition 和 Concurrent Rendering 优化 TypeScript 组件性能，避免在 useEffect 中直接 mutate props 导致 DOM 抖动与重复渲染问题。',
        'zh-CN',
      ),
    ).toBe(true);
  });

  it('does not misclassify English or Japanese pages as zh-CN', () => {
    expect(
      isSampleInTargetLanguage(
        'While React concurrent rendering is not a silver bullet, wrapping expensive state updates in startTransition keeps the UI responsive under heavy DOM updates.',
        'zh-CN',
      ),
    ).toBe(false);

    expect(
      isSampleInTargetLanguage(
        'これは日本語の技術記事です。ブラウザ拡張機能の翻訳システムを構築する方法について詳しく解説します。',
        'zh-CN',
      ),
    ).toBe(false);

    expect(
      isSampleInTargetLanguage(
        'これは日本語の技術記事です。ブラウザ拡張機能の翻訳システムを構築する方法について詳しく解説します。',
        'ja',
      ),
    ).toBe(true);
  });

  it('recognizes English pages when targetLang is en without misclassifying French/German/Spanish', () => {
    expect(
      isSampleInTargetLanguage(
        'Building a fast, privacy-first Chrome extension with streaming LLM translation and inline code preservation.',
        'en',
      ),
    ).toBe(true);

    expect(
      isSampleInTargetLanguage(
        'Cette extension permet de traduire des pages web et des documents techniques avec une grande précision pour tous les utilisateurs.',
        'en',
      ),
    ).toBe(false);

    expect(
      isSampleInTargetLanguage(
        'Diese Erweiterung übersetzt technische Dokumente und Webseiten schnell und zuverlässig für Entwickler.',
        'en',
      ),
    ).toBe(false);

    expect(
      isSampleInTargetLanguage(
        'Esta aplicación permite traducir artículos técnicos y documentación en tiempo real para cualquier usuario.',
        'en',
      ),
    ).toBe(false);
  });
});

describe('detectPageIsTargetLanguage', () => {
  it('samples main content while skipping code blocks and plugin UI', () => {
    const doc = document.implementation.createHTMLDocument('React 性能优化实战');
    doc.documentElement.lang = 'zh-CN';
    doc.body.innerHTML = `
      <main>
        <pre><code>function startTransition(callback) { return scheduleUpdateOnFiber(callback); }</code></pre>
        <p>这篇文章记录了我们在生产环境排查页面卡顿与内存泄漏的完整过程，涵盖渲染调度与缓存设计。</p>
      </main>
    `;
    expect(detectPageIsTargetLanguage(doc, 'zh-CN')).toBe(true);
  });

  it('falls back to html[lang] when SPA body has not rendered enough text yet', () => {
    const zhDoc = document.implementation.createHTMLDocument('App');
    zhDoc.documentElement.lang = 'zh-Hans';
    zhDoc.body.innerHTML = '<div id="root"></div>';
    expect(detectPageIsTargetLanguage(zhDoc, 'zh-CN')).toBe(true);

    const enDoc = document.implementation.createHTMLDocument('Docs');
    enDoc.documentElement.lang = 'en-US';
    enDoc.body.innerHTML = '<div id="root"></div>';
    expect(detectPageIsTargetLanguage(enDoc, 'zh-CN')).toBe(false);
  });
});
