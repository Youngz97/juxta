import { describe, expect, it } from 'vitest';
import {
  buildTranslatedFragment,
  extractTextWithPlaceholders,
  extractTranslatableBlocks,
  findTranslatableBlockAtPoint,
  isTriviallyIdenticalTranslation,
  shouldTranslateText,
} from '@/lib/page/dom-extractor';
import { matchSiteRule } from '@/lib/page/site-rules';

describe('extractTextWithPlaceholders & buildTranslatedFragment', () => {
  it('protects inline <code>, <kbd>, and restores clickable <a> links safely', () => {
    const p = document.createElement('p');
    p.innerHTML =
      'Read the <a href="https://example.com/docs" target="_blank">official guide</a> and run <code>npm test</code> or press <kbd>⌥S</kbd>.';

    const { text, placeholders, links } = extractTextWithPlaceholders(p);
    expect(text).toBe(
      'Read the {{L0}}official guide{{/L0}} and run {{C0}} or press {{C1}}.',
    );
    expect(placeholders.size).toBe(2);
    expect(links.size).toBe(1);

    const frag = buildTranslatedFragment(
      '阅读{{L0}}官方文档{{/L0}}并运行 {{C0}} 或按下 {{C1}}（<script>alert(1)</script>）。',
      placeholders,
      links,
    );
    const host = document.createElement('div');
    host.appendChild(frag);

    const anchor = host.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('https://example.com/docs');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.textContent).toBe('官方文档');
    expect(host.querySelector('code')?.textContent).toBe('npm test');
    expect(host.querySelector('kbd')?.textContent).toBe('⌥S');
    expect(host.querySelector('script')).toBeNull();
    expect(host.textContent).toContain('<script>alert(1)</script>');
  });

  it('ignores unsafe javascript: and control-char-obfuscated links while keeping their text translatable', () => {
    const p = document.createElement('p');
    p.innerHTML =
      'Click <a href="javascript:alert(1)">here</a> or <a href="java&#x09;script:alert(2)">there</a> for details.';
    const { text, links } = extractTextWithPlaceholders(p);
    expect(text).toBe('Click here or there for details.');
    expect(links.size).toBe(0);
  });

  it('sanitizes cloned protected elements (including lowercase SVG script, name clobbering) and caps amplification', () => {
    const p = document.createElement('p');
    p.innerHTML =
      'Inspect <code id="dup-id" name="location" onclick="alert(1)">fn()<script>evil()</script></code> and <button translate="no">Submit</button> and <code style="display:none">secret</code> now.';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const svgScript = document.createElementNS('http://www.w3.org/2000/svg', 'script');
    svgScript.textContent = 'svgEvil()';
    svg.appendChild(svgScript);
    p.querySelector('code')!.appendChild(svg);

    const { text, placeholders, links } = extractTextWithPlaceholders(p);
    expect(text).toBe('Inspect {{C0}} and and now.');
    expect(placeholders.size).toBe(1);

    const cloned = placeholders.get('{{C0}}')!;
    expect(cloned.hasAttribute('id')).toBe(false);
    expect(cloned.hasAttribute('name')).toBe(false);
    expect(cloned.hasAttribute('onclick')).toBe(false);
    expect(cloned.querySelector('script')).toBeNull();
    expect(cloned.textContent).toBe('fn()');

    // 模型异常重复输出 5 次 {{C0}} 时最多克隆 2 次，防止放大攻击；未闭合 {{L0}} 线性扫描回退为纯文本
    const frag = buildTranslatedFragment(
      '检查 {{C0}} {{C0}} {{C0}} {{C0}} {{C0}} {{L0}}unclosed',
      placeholders,
      links,
    );
    const host = document.createElement('div');
    host.appendChild(frag);
    expect(host.querySelectorAll('code')).toHaveLength(2);
    expect(host.textContent).toContain('unclosed');
  });

  it('uses plain link styling for full-block non-underlined card links while keeping inline links underlined', () => {
    const plainLinks = new Map([
      ['0', { href: 'https://example.com/post', plain: true }],
    ]);

    const fullCardFrag = buildTranslatedFragment('{{L0}}完整卡片标题译文{{/L0}}', new Map(), plainLinks);
    const fullCardHost = document.createElement('div');
    fullCardHost.appendChild(fullCardFrag);
    expect(fullCardHost.querySelector('a')?.className).toBe('jx-trans-link jx-trans-link-plain');

    const inlineProseFrag = buildTranslatedFragment(
      '请先阅读{{L0}}完整指南{{/L0}}再继续配置其他选项。',
      new Map(),
      plainLinks,
    );
    const inlineHost = document.createElement('div');
    inlineHost.appendChild(inlineProseFrag);
    expect(inlineHost.querySelector('a')?.className).toBe('jx-trans-link');
  });
});

describe('shouldTranslateText & deduplication', () => {
  it('skips numbers, URLs, @handles, and Chinese text containing English brand names', () => {
    expect(shouldTranslateText('2026-12-01', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('https://api.deepseek.com/v1', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('@SampleOrg', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('docs.example.org', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('这是一段纯中文内容，不需要重复翻译。', 'zh-CN')).toBe(false);
    expect(
      shouldTranslateText(
        '2026年11月30日，开源社区发布了新一代 WebAssembly 渲染引擎 AlphaRender，并将默认分支切换为“Release Mainline”。',
        'zh-CN',
      ),
    ).toBe(false);
    expect(shouldTranslateText('Translate this English sentence cleanly.', 'zh-CN')).toBe(true);
  });

  it('translates Japanese text with kanji to zh-CN and European languages to en', () => {
    // 汉字占比高的日语技术句子不应被误判为中文而跳过
    expect(shouldTranslateText('新機能の設計書を確認します。', 'zh-CN')).toBe(true);
    expect(shouldTranslateText('人工知能と機械学習の最新論文を解説する。', 'zh-CN')).toBe(true);

    // 译成英文时，法/德/西语不应被误判为英文而跳过，而纯英文仍应跳过
    expect(shouldTranslateText('Bonjour, comment allez-vous dans ce projet?', 'en')).toBe(true);
    expect(shouldTranslateText('Die neue Version unterstützt mehr Modelle für alle Nutzer.', 'en')).toBe(true);
    expect(shouldTranslateText('Esta aplicación permite traducir documentos con precisión.', 'en')).toBe(true);
    expect(shouldTranslateText('This application translates technical documents with precision.', 'en')).toBe(false);
  });

  it('detects trivially identical translations regardless of whitespace/punctuation', () => {
    expect(isTriviallyIdenticalTranslation('OpenRender Core', 'OpenRender Core')).toBe(true);
    expect(isTriviallyIdenticalTranslation('测试用户Alex', '测试用户 Alex')).toBe(true);
    expect(isTriviallyIdenticalTranslation('Hello world', '你好世界')).toBe(false);
    // 译文为空但原文非空时不得误判为“相同”而静默吞错
    expect(isTriviallyIdenticalTranslation('Hello world', '')).toBe(false);
  });
});

describe('extractTranslatableBlocks on X/Twitter structure', () => {
  it('extracts full English tweets with inline @mention divs while ignoring usernames, sidebar, and Chinese tweets', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <main>
        <div data-testid="socialContext">Sample Lab 已转帖</div>
        <article>
          <div data-testid="User-Name"><span>OpenRender Core</span><span>@OpenRenderCore</span></div>
          <div data-testid="tweetText">
            <span>Watch </span>
            <div style="display:inline"><a href="/SampleLab">@SampleLab</a></div>
            <span>'s streaming agent tackle an architectural proposal locally.</span>
          </div>
        </article>
        <article>
          <div data-testid="User-Name"><span>测试用户Alex</span><span>@sample_alex</span></div>
          <div data-testid="tweetText">
            <span>2026年11月30日，开源社区发布了新一代 WebAssembly 渲染引擎 AlphaRender，并将默认分支切换为“Release Mainline”。</span>
          </div>
        </article>
      </main>
      <div data-testid="sidebarColumn">
        <div data-testid="UserCell"><span>Sample Reviewer</span><span>@sample_bob</span></div>
      </div>
    `;

    const xRule = matchSiteRule('x.com');
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), xRule);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe(
      "Watch {{C0}} 's streaming agent tackle an architectural proposal locally.",
    );
    expect(blocks[0].placeholders.get('{{C0}}')?.textContent).toBe('@SampleLab');
  });
});

describe('extractTranslatableBlocks', () => {
  it('keeps div > span sentences intact and filters sr-only and landmark short labels', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <header><p>Home</p></header>
      <article>
        <header><h1>Hello Juxta</h1></header>
        <span class="sr-only">Screen reader hidden label text</span>
        <div class="tweet"><span>Shipping</span> <span>a clean Chrome extension today.</span></div>
        <pre><code>const x = "do not translate";</code></pre>
        <ul>
          <li><p>First list item paragraph.</p></li>
          <li>Second direct list item.</li>
        </ul>
      </article>
      <footer><p>Privacy Policy</p></footer>
    `;

    const blocks = extractTranslatableBlocks(root, 'zh-CN');
    const texts = blocks.map((b) => b.text);

    expect(texts).toEqual([
      'Hello Juxta',
      'Shipping a clean Chrome extension today.',
      'First list item paragraph.',
      'Second direct list item.',
    ]);
  });

  it('skips contenteditable editors and avoids wrapping React-managed inline runs', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div contenteditable="">
        <p>Draft message inside rich editor should never be translated.</p>
      </div>
      <div contenteditable="plaintext-only">Plaintext editable note should also be skipped.</div>
      <article>
        <div id="react-host">
          Inline lead text before a child card.
          <div class="nested-card"><p>Card description paragraph.</p></div>
        </div>
      </article>
    `;
    const reactHost = root.querySelector('#react-host') as HTMLElement & Record<string, unknown>;
    reactHost['__reactFiber$mock123'] = { tag: 5 };

    const blocks = extractTranslatableBlocks(root, 'zh-CN');
    const texts = blocks.map((b) => b.text);
    // 编辑器内的段落必须跳过
    expect(texts.some((t) => t.includes('Draft message'))).toBe(false);
    expect(texts.some((t) => t.includes('Plaintext editable'))).toBe(false);
    // React 托管容器内的散落文本不会被强行用 jx-inline-run 包裹迁移，而嵌套 <p> 正常提取
    expect(reactHost.querySelector('.jx-inline-run')).toBeNull();
    expect(texts).toContain('Card description paragraph.');
  });
});

describe('findTranslatableBlockAtPoint', () => {
  it('resolves enclosing paragraph when hovering inline code and skips pre/input/ui', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <p id="p1">Wrap state updates in <code id="inline-code">startTransition</code> to keep UI responsive.</p>
      <pre><code id="block-code">const a = 1;</code></pre>
      <input id="inp" value="hello world" />
      <div data-juxta-ui="1"><p id="ui-p">Juxta UI text</p></div>
    `;
    document.body.appendChild(root);

    try {
      const inlineCode = root.querySelector('#inline-code');
      const block = findTranslatableBlockAtPoint(inlineCode, 'zh-CN');
      expect(block?.element.id).toBe('p1');
      expect(block?.text).toBe('Wrap state updates in {{C0}} to keep UI responsive.');

      expect(findTranslatableBlockAtPoint(root.querySelector('#block-code'), 'zh-CN')).toBeNull();
      expect(findTranslatableBlockAtPoint(root.querySelector('#inp'), 'zh-CN')).toBeNull();
      expect(findTranslatableBlockAtPoint(root.querySelector('#ui-p'), 'zh-CN')).toBeNull();
    } finally {
      root.remove();
    }
  });

  it('resolves existing translated host when hovering injected translation span', () => {
    const p = document.createElement('p');
    p.setAttribute('data-jx-host', '1');
    p.innerHTML = 'Hello world <span class="jx-trans" data-juxta-trans="1">你好世界</span>';
    document.body.appendChild(p);

    try {
      const transSpan = p.querySelector('.jx-trans');
      const found = findTranslatableBlockAtPoint(transSpan, 'zh-CN');
      expect(found?.element).toBe(p);
      expect(found?.text).toBe('Hello world');
    } finally {
      p.remove();
    }
  });

  it('prefers enclosing paragraph over inline link, but falls back to standalone link titles', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <p id="para">Read <a id="inline-link" href="/guide">the full architecture guide</a> carefully.</p>
      <div class="card">
        <a id="standalone-link" href="/post"><span>Why Have Sentence Lengths Decreased?</span></a>
        <div class="meta"><span>42 comments</span></div>
      </div>
    `;
    document.body.appendChild(root);

    try {
      const inlineHit = findTranslatableBlockAtPoint(root.querySelector('#inline-link'), 'zh-CN');
      expect(inlineHit?.element.id).toBe('para');

      const standaloneHit = findTranslatableBlockAtPoint(
        root.querySelector('#standalone-link span'),
        'zh-CN',
      );
      expect(standaloneHit?.element.id).toBe('standalone-link');
      expect(standaloneHit?.text).toBe('Why Have Sentence Lengths Decreased?');
    } finally {
      root.remove();
    }
  });
});
