import { afterEach, describe, expect, it } from 'vitest';
import {
  extractTextWithPlaceholders,
  extractTranslatableBlocks,
  unwrapInlineRun,
} from '@/lib/page/dom-extractor';

function mount(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('main-content extraction', () => {
  it('splits mixed text and block content into inline runs and can restore the DOM', () => {
    const host = mount(
      '<table><tr><td><font>The first paragraph of a classic essay without p tags.<br><br>' +
        'The second paragraph continues the argument at some length.' +
        '<blockquote><p>A quoted passage that stands on its own.</p></blockquote>' +
        'A closing paragraph after the quote ends the essay.</font></td></tr></table>',
    );
    const before = host.innerHTML;
    const blocks = extractTranslatableBlocks(host, 'zh-CN', new WeakSet(), null);
    const texts = blocks.map((b) => b.text);
    expect(texts).toEqual([
      'The first paragraph of a classic essay without p tags.',
      'The second paragraph continues the argument at some length.',
      'A closing paragraph after the quote ends the essay.',
      'A quoted passage that stands on its own.',
    ]);
    for (const b of blocks) unwrapInlineRun(b.element);
    expect(host.innerHTML).toBe(before);
  });

  it('extracts the text of a list item that also contains a nested list', () => {
    const host = mount(
      '<ul><li>Parent item explaining the concept<ul><li>Child item number one</li><li>Child item number two</li></ul></li></ul>',
    );
    const texts = extractTranslatableBlocks(host, 'zh-CN', new WeakSet(), null).map((b) => b.text);
    expect(texts).toContain('Parent item explaining the concept');
    expect(texts).toContain('Child item number one');
  });

  it('does not treat link clusters next to blocks as paragraphs', () => {
    const host = mount(
      '<div><a href="/a">Home page</a> | <a href="/b">About us</a> | <a href="/c">Contact</a><p>Real paragraph content goes here.</p></div>',
    );
    const texts = extractTranslatableBlocks(host, 'zh-CN', new WeakSet(), null).map((b) => b.text);
    expect(texts).toEqual(['Real paragraph content goes here.']);
  });

  it('skips navigation anywhere and page-level header/footer/aside, but keeps article headers', () => {
    const host = mount(
      '<header><p>Site wide banner text that is long enough to pass length checks</p></header>' +
        '<nav><p>Navigation paragraph that is definitely long enough to be counted</p></nav>' +
        '<main><article><header><h1>Article title</h1></header><p>Body paragraph of the article.</p>' +
        '<aside><p>A helpful note inside the article body.</p></aside></article></main>' +
        '<aside><p>Sidebar promotion text that should never be translated at all</p></aside>' +
        '<footer><p>Copyright notice and other footer text that is quite long</p></footer>',
    );
    const texts = extractTranslatableBlocks(host, 'zh-CN', new WeakSet(), null).map((b) => b.text);
    expect(texts).toEqual([
      'Article title',
      'Body paragraph of the article.',
      'A helpful note inside the article body.',
    ]);
  });

  it('keeps spaces between block children and drops heading permalink anchors', () => {
    const th = mount(
      '<table><tr><th><div>Machine learning</div>and<div>data mining</div></th></tr></table>',
    ).querySelector('th')!;
    expect(extractTextWithPlaceholders(th).text).toBe('Machine learning and data mining');

    const h2 = mount(
      '<h2>9.1. A Word About Names<a class="headerlink" href="#names">¶</a></h2>',
    ).querySelector('h2')!;
    expect(extractTextWithPlaceholders(h2).text).toBe('9.1. A Word About Names');
  });
});
