import { describe, expect, it } from 'vitest';
import { extractTranslatableBlocks, shouldTranslateText } from '@/lib/page/dom-extractor';
import { matchSiteRule } from '@/lib/page/site-rules';

describe('site-rules matching', () => {
  it('matches major sites from user browsing workflow', () => {
    expect(matchSiteRule('x.com')?.name).toBe('X (Twitter)');
    expect(matchSiteRule('www.reddit.com')?.name).toBe('Reddit');
    expect(matchSiteRule('news.ycombinator.com')?.name).toBe('Hacker News');
    expect(matchSiteRule('www.lesswrong.com')?.name).toBe('LessWrong');
    expect(matchSiteRule('latent.space')?.name).toBe('Substack / Newsletter');
    expect(matchSiteRule('newsletter.semianalysis.com')?.name).toBe('Substack / Newsletter');
    expect(matchSiteRule('arxiv.org')?.name).toBe('arXiv HTML & Abstract');
    expect(matchSiteRule('mail.google.com')?.name).toBe('Gmail');
    expect(matchSiteRule('openrouter.ai')?.name).toBe('OpenRouter & Artificial Analysis');
    expect(matchSiteRule('artificialanalysis.ai')?.name).toBe('OpenRouter & Artificial Analysis');
    expect(matchSiteRule('openai.com')?.name).toBe('OpenAI');
    expect(matchSiteRule('claude.com')?.name).toBe('Anthropic / Claude');
    expect(matchSiteRule('www.netflix.com')?.name).toBe('Netflix (剧集简介与详情)');
    expect(matchSiteRule('www.oaktreecapital.com')?.name).toBe(
      'Epoch AI / Arena / Oaktree / Mailchimp',
    );
  });

  it('auto-detects custom-domain Substack newsletters via DOM markers', () => {
    const doc = document.createElement('div');
    doc.innerHTML = `<div class="body markup"><p>Custom domain newsletter body.</p></div>`;
    const matched = matchSiteRule('blog.example-ai-writer.io', doc);
    expect(matched?.name).toBe('Substack / Newsletter');
  });
});

describe('site-specific extraction & noise filtering', () => {
  it('filters model IDs, token prices, context metrics, and relative timestamps', () => {
    expect(shouldTranslateText('anthropic/claude-opus-4.5', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('deepseek-ai/deepseek-chat', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('$0.15/M', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('128K tokens', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('45.2 tok/s', 'zh-CN')).toBe(false);
    expect(shouldTranslateText('3 hours ago', 'zh-CN')).toBe(false);
    expect(
      shouldTranslateText(
        'Compare reasoning latency and coding benchmark scores across frontier models.',
        'zh-CN',
      ),
    ).toBe(true);
  });

  it('extracts Gmail subject and body while ignoring navigation and toolbar chrome', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div role="navigation"><div>Inbox</div><div>Sent Mail</div></div>
      <h2 class="hP">Quarterly Research Sync Invitation</h2>
      <div class="a3s aiL">
        <p>Hi team, please review the updated evaluation report before Friday.</p>
        <div class="gmail_signature">Best regards, Research Ops</div>
      </div>
    `;

    const gmailRule = matchSiteRule('mail.google.com');
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), gmailRule);
    expect(blocks.map((b) => b.text)).toEqual([
      'Quarterly Research Sync Invitation',
      'Hi team, please review the updated evaluation report before Friday.',
    ]);
  });

  it('extracts arXiv HTML paragraphs while protecting inline LaTeX math and skipping authors', () => {
    const root = document.createElement('article');
    root.innerHTML = `
      <h1 class="ltx_title">LayoutNet: Scaling Document Understanding</h1>
      <div class="ltx_authors"><p class="ltx_p">Alice Smith, Bob Lee</p></div>
      <p class="ltx_p">We optimize <span class="ltx_Math">L(θ)</span> across interactive environments.</p>
    `;

    const arxivRule = matchSiteRule('arxiv.org');
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), arxivRule);
    expect(blocks.map((b) => b.text)).toEqual([
      'LayoutNet: Scaling Document Understanding',
      'We optimize {{C0}} across interactive environments.',
    ]);
    expect(blocks[1].placeholders.get('{{C0}}')?.textContent).toBe('L(θ)');
  });
});
