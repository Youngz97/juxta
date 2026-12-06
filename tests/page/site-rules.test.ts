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
      'Epoch AI / Oaktree / Mailchimp',
    );
    expect(matchSiteRule('epoch.ai')?.name).toBe('Epoch AI / Oaktree / Mailchimp');
    expect(matchSiteRule('arena.ai')?.name).toBe('Arena / LMArena');
    expect(matchSiteRule('www.producthunt.com')?.name).toBe('Product Hunt');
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

  it('extracts LessWrong homepage titles, widgets, and post bodies while excluding authors and karma', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <header class="Header-appBar"><a class="Header-titleLink" href="/">LESSWRONG</a></header>
      <div class="SectionTitle-root">
        <h1><span><a href="/review"><h3 class="FrontpageReviewWidget-reviewtitle">The 2025 Review</h3></a></span></h1>
      </div>
      <div class="LWPostsItem-row">
        <span class="PostsTitle-root">
          <span class="PostsTitle-eaTitleDesktopEllipsis">
            <a href="/posts/123"><span>Methods for strong human germline engineering</span></a>
          </span>
        </span>
        <div class="LWPostsItem-interaction">
          <div class="PostsUserAndCoauthors-lengthLimited">
            <span><span><a class="UsersNameDisplay-noColor" href="/profiles/author-one">Sample Author</a></span></span>
          </div>
          <span class="KarmaDisplay-root">142 karma</span>
        </div>
      </div>
      <div class="ContentStyles-base">
        <p>Newer models exhibit emergent planning capabilities under longer horizons.</p>
      </div>
    `;

    const lwRule = matchSiteRule('www.lesswrong.com');
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), lwRule);
    const texts = blocks.map((b) => b.text);
    expect(texts).toEqual([
      'The 2025 Review',
      'Methods for strong human germline engineering',
      'Newer models exhibit emergent planning capabilities under longer horizons.',
    ]);
  });

  it('extracts Product Hunt React card links and descriptions while skipping nav, footer, and vote buttons', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <nav><a href="/topics">Browse Topics</a></nav>
      <section class="feed">
        <div id="ph-card" class="post-item">
          <a href="/posts/acme-ai">Acme AI Workspace</a>
          <span class="tagline">Collaborate with autonomous agents directly in your editor</span>
          <div data-test="vote-button"><button>Upvote 412</button></div>
          <p>Built for small engineering teams shipping daily.</p>
        </div>
      </section>
      <footer><p>Copyright Product Hunt Inc. All rights reserved.</p></footer>
    `;
    const phCard = root.querySelector('#ph-card') as HTMLElement & Record<string, unknown>;
    phCard['__reactFiber$ph1'] = { tag: 5 };

    const phRule = matchSiteRule('www.producthunt.com');
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), phRule);
    const texts = blocks.map((b) => b.text);
    expect(texts).toEqual([
      'Acme AI Workspace',
      'Collaborate with autonomous agents directly in your editor',
      'Built for small engineering teams shipping daily.',
    ]);
  });

  it('extracts Epoch AI badges, display:contents card headlines, consultation links, tables, and opacity-0 sections', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <nav><a href="/data">Data Explorer</a></nav>
      <div class="page-body">
        <section style="opacity: 0">
          <h1>Investigating the trajectory of AI for the benefit of society.</h1>
          <div class="card">
            <div class="badge">Report</div>
            <div class="button-parent" style="display: contents">
              <a href="/data-insights/spending" class="cover-link" aria-labelledby="t1"></a>
              <span id="t1" class="button button-m" style="display: block">Compute accounts for the majority of expenses of AI companies</span>
            </div>
            <p>The ECI frontier has advanced rapidly across recent releases.</p>
            <a class="button" href="/consult">Book a consultation</a>
          </div>
          <table>
            <thead><tr><th>Benchmark Name</th><th>Annual Improvement Rate</th></tr></thead>
            <tbody><tr><td>FrontierMath</td><td>Substantial progress in graduate mathematics</td></tr></tbody>
          </table>
        </section>
      </div>
      <footer><p>Epoch AI is a nonprofit research institute.</p></footer>
    `;

    const epochRule = matchSiteRule('epoch.ai');
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), epochRule);
    const texts = blocks.map((b) => b.text);
    expect(texts).toEqual([
      'Investigating the trajectory of AI for the benefit of society.',
      'Report',
      'Compute accounts for the majority of expenses of AI companies',
      'The ECI frontier has advanced rapidly across recent releases.',
      'Book a consultation',
      'Benchmark Name',
      'Annual Improvement Rate',
      'FrontierMath',
      'Substantial progress in graduate mathematics',
    ]);
    // Must target the real layout box (<span>), NOT the display:contents wrapper (which breaks IntersectionObserver)
    const headlineBlock = blocks.find((b) => b.text.includes('Compute accounts'));
    expect(headlineBlock?.element.tagName).toBe('SPAN');
  });

  it('extracts Substack Pencraft archive titles & subtitles while skipping menu bar and author bylines', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="main-menu">
        <div class="section-bar">
          <div class="menu-item"><a href="/models">Models & Research</a></div>
          <div class="menu-item selected"><a href="/archive">Archive</a></div>
        </div>
      </div>
      <div class="container-Qnseki">
        <div class="pencraft pc-display-flex pc-flexDirection-column pc-reset">
          <a href="/p/hardware-architecture-review" style="text-decoration: none">Next-Generation Accelerator Interconnects and Memory Bandwidth Trends</a>
        </div>
        <div class="pencraft pc-display-flex pc-flexDirection-column pc-reset">
          <a href="/p/hardware-architecture-review" style="text-decoration: none">Comparing cluster utilization, interconnect scaling, and inference cost across recent designs</a>
        </div>
        <div class="pencraft pc-display-inline font-meta-f3aYKb meta-Pxbe6k">
          <time>Dec 5</time> • <a href="https://substack.com/@authorone">Sample Analyst</a>, <a href="https://substack.com/@authortwo">Editorial Team</a>
        </div>
      </div>
    `;

    const substackRule = matchSiteRule('newsletter.semianalysis.com', root);
    const blocks = extractTranslatableBlocks(root, 'zh-CN', new WeakSet(), substackRule);
    expect(blocks.map((b) => b.text)).toEqual([
      '{{L0}}Next-Generation Accelerator Interconnects and Memory Bandwidth Trends{{/L0}}',
      '{{L0}}Comparing cluster utilization, interconnect scaling, and inference cost across recent designs{{/L0}}',
    ]);
  });
});
