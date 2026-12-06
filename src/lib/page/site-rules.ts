export interface SiteRule {
  name: string;
  hostPattern: RegExp;
  /**
   * 精准正文选择器：命中后只翻译这些核心阅读区域，
   * 彻底避开导航栏、侧边栏、用户名、统计数字、按钮与推荐卡片。
   */
  includeSelectors?: string[];
  /**
   * 正文根节点：只在这些容器内部做通用提取（保留嵌套列表、混排文字等通用能力），
   * 适合 GitHub 这类「正文在 .markdown-body 里、四周全是文件列表和元数据」的站点。
   */
  rootSelectors?: string[];
  /** 明确排除不翻译的噪音区域 */
  excludeSelectors?: string[];
  /** 动态特征检测（如识别自定义域名的 Substack / Ghost / Docusaurus 站点） */
  detectDom?: (root: ParentNode) => boolean;
}

const SUBSTACK_RULE: SiteRule = {
  name: 'Substack / Newsletter',
  hostPattern: /(^|\.)(substack\.com|latent\.space|semianalysis\.com)$/i,
  includeSelectors: [
    'h1.post-title',
    'h3.subtitle',
    '.body.markup p',
    '.body.markup h1',
    '.body.markup h2',
    '.body.markup h3',
    '.body.markup h4',
    '.body.markup li',
    '.body.markup blockquote',
    '.body.markup figcaption',
    '.comment-body p',
    '[class*="post-preview-title"]',
    '[class*="post-preview-description"]',
    '[class*="feed-item"] p',
  ],
  excludeSelectors: [
    'nav',
    'header',
    'footer',
    '.main-menu',
    '.section-bar',
    '.menu-item',
    '.topbar',
    '.subscribe-widget',
    '.subscription-widget',
    '.captioned-button-wrap',
    '.post-ufi',
    '.pencraft [role="button"]',
    '[class*="font-meta-"]',
    '[class*="byline"]',
    '[class*="post-meta"]',
    '[class*="post-date"]',
    'pre',
    'code',
  ],
  detectDom: (root) =>
    Boolean(
      root.querySelector?.('.body.markup, .available-content, link[href*="substackcdn.com"]'),
    ),
};

export const SITE_RULES: SiteRule[] = [
  // ===== 社媒与深度社区 =====
  {
    name: 'X (Twitter)',
    hostPattern: /(^|\.)(x\.com|twitter\.com)$/i,
    includeSelectors: [
      '[data-testid="tweetText"]',
      '[data-testid="UserDescription"]',
      '[data-testid="longformRichTextComponent"] p',
      '[data-testid="longformRichTextComponent"] h1',
      '[data-testid="longformRichTextComponent"] h2',
      '[data-testid="longformRichTextComponent"] h3',
      '[data-testid="longformRichTextComponent"] li',
      '[data-testid="longformRichTextComponent"] blockquote',
      '[data-testid="card.layoutLarge.detail"] span',
      '[data-testid="card.layoutSmall.detail"] span',
    ],
    excludeSelectors: [
      '[data-testid="User-Name"]',
      '[data-testid="UserCell"]',
      '[data-testid="sidebarColumn"]',
      '[data-testid="trend"]',
      '[data-testid="socialContext"]',
      '[data-testid="app-text-transition-container"]',
      'nav',
      'header',
    ],
  },
  {
    name: 'Reddit',
    hostPattern: /(^|\.)reddit\.com$/i,
    includeSelectors: [
      'shreddit-post h1',
      'shreddit-post [slot="title"]',
      'shreddit-post [slot="text-body"] p',
      'shreddit-post [slot="text-body"] li',
      'shreddit-post [slot="text-body"] blockquote',
      'shreddit-comment [slot="comment"] p',
      'shreddit-comment [slot="comment"] li',
      'shreddit-comment [slot="comment"] blockquote',
      'a[slot="title"]',
      '[data-testid="post-container"] h3',
      '[data-testid="comment"] p',
    ],
    excludeSelectors: [
      'header',
      'nav',
      'aside',
      '[slot="credit-bar"]',
      '[slot="actionRow"]',
      '[slot="authorName"]',
      'shreddit-async-loader[bundlename="sidebar"]',
    ],
  },
  {
    name: 'Hacker News',
    hostPattern: /^news\.ycombinator\.com$/i,
    includeSelectors: ['.titleline > a', '.commtext', '.toptext'],
    excludeSelectors: ['.sitebit', '.subtext', '.comhead', '.reply', '.hnuser'],
  },
  {
    name: 'LessWrong',
    hostPattern: /(^|\.)(lesswrong\.com|alignmentforum\.org)$/i,
    excludeSelectors: [
      'header',
      'nav',
      '.Header-appBar',
      '.TableOfContents-root',
      '[class*="TableOfContents"]',
      '[class*="PostsPageDate"]',
      '[class*="PostsItemDate"]',
      '[class*="UsersNameDisplay"]',
      '[class*="PostsUserAndCoauthors"]',
      '[class*="ItemMeta-username"]',
      '[class*="CommentUserName"]',
      '[class*="KarmaDisplay"]',
      '[class*="Vote"]',
      '.mjx-container',
      'math',
      'pre',
      'code',
    ],
  },
  {
    name: 'Product Hunt',
    hostPattern: /(^|\.)producthunt\.com$/i,
    excludeSelectors: [
      'nav',
      'footer',
      '[role="navigation"]',
      '[role="banner"]',
      '[role="tablist"]',
      '[data-test*="vote"]',
      '[data-test*="upvote"]',
      '[data-test*="avatar"]',
      'time',
      'pre',
      'code',
    ],
  },

  // ===== Newsletter / AI 研究与投资博客 =====
  SUBSTACK_RULE,
  {
    name: 'OpenAI',
    hostPattern: /(^|\.)openai\.com$/i,
    excludeSelectors: [
      'header',
      'nav',
      'footer',
      '[role="navigation"]',
      '[role="tablist"]',
      'time',
      'pre',
      'code',
    ],
  },
  {
    name: 'Anthropic / Claude',
    hostPattern: /(^|\.)(anthropic\.com|claude\.com)$/i,
    excludeSelectors: [
      'header',
      'nav',
      'footer',
      '[role="navigation"]',
      '[role="tablist"]',
      'time',
      'pre',
      'code',
    ],
  },
  {
    name: 'Epoch AI / Oaktree / Mailchimp',
    hostPattern: /(^|\.)(epoch\.ai|oaktreecapital\.com|campaign-archive\.com)$/i,
    excludeSelectors: [
      'nav',
      'footer',
      '[role="navigation"]',
      '[role="tablist"]',
      'svg',
      'canvas',
      'pre',
      'code',
    ],
  },
  {
    name: 'Arena / LMArena',
    hostPattern: /(^|\.)(arena\.ai|lmarena\.ai)$/i,
    excludeSelectors: [
      'header',
      'nav',
      'footer',
      'aside',
      '[role="navigation"]',
      '[role="tablist"]',
      'table',
      'svg',
      'canvas',
      'pre',
      'code',
    ],
  },

  // ===== 学术论文 & AI 评测榜单 =====
  {
    name: 'arXiv HTML & Abstract',
    hostPattern: /(^|\.)arxiv\.org$/i,
    includeSelectors: [
      'h1.title',
      'h1.ltx_title',
      'h2.ltx_title',
      'h3.ltx_title',
      'h4.ltx_title',
      'blockquote.abstract',
      '.ltx_abstract p',
      '.ltx_p',
      '.ltx_caption',
      '.ltx_bibitem',
    ],
    excludeSelectors: [
      '.ltx_Math',
      '.ltx_equation',
      '.ltx_equationgroup',
      '.ltx_tabular',
      '.ltx_authors',
      '.ltx_bibliography',
      '.ltx_page_navbar',
      '.ltx_tag',
      '.ltx_cite',
      'nav',
      'header',
    ],
  },
  {
    name: 'OpenReview & Hugging Face',
    hostPattern: /(^|\.)(openreview\.net|huggingface\.co)$/i,
    excludeSelectors: [
      'header',
      'nav',
      'footer',
      '.author',
      '.meta-row',
      '.katex',
      'pre',
      'code',
    ],
  },
  {
    name: 'OpenRouter & Artificial Analysis',
    hostPattern: /(^|\.)(openrouter\.ai|artificialanalysis\.ai)$/i,
    excludeSelectors: [
      'header',
      'nav',
      'footer',
      'aside',
      'table',
      '[role="grid"]',
      '[role="tablist"]',
      '[role="combobox"]',
      'svg',
      'canvas',
      'pre',
      'code',
    ],
  },

  // ===== 邮件 =====
  {
    name: 'Gmail',
    hostPattern: /^mail\.google\.com$/i,
    includeSelectors: [
      'h2.hP',
      '.a3s.aiL p',
      '.a3s.aiL li',
      '.a3s.aiL blockquote',
      '.a3s.aiL td',
      '.a3s.aiL > div',
      '.bog',
    ],
    excludeSelectors: [
      '[role="navigation"]',
      '[role="banner"]',
      '[role="toolbar"]',
      '.gH',
      '.g3',
      '.gmail_signature',
      'pre',
      'code',
    ],
  },

  // ===== 开发者与百科 =====
  {
    name: 'GitHub',
    hostPattern: /(^|\.)github\.com$/i,
    rootSelectors: [
      '.markdown-body',
      '[data-testid="issue-title"]',
      '.js-issue-title',
      'bdi.markdown-title',
      '.BorderGrid-cell > p.f4',
      '[data-testid="repo-description"]',
    ],
    excludeSelectors: [
      'header',
      'nav',
      '.AppHeader',
      '.file-navigation',
      '.react-directory-row',
      'table[aria-labelledby="folders-and-files"]',
      '[data-testid="latest-commit"]',
      '.TimelineItem-badge',
      '.commit-tease',
      '.IssueLabel',
      '.Label',
      '.topic-tag',
      '.author',
      'relative-time',
      '.blob-code',
      'pre',
      'code',
    ],
  },
  {
    name: 'Stack Overflow / Exchange',
    hostPattern: /(^|\.)(stackoverflow\.com|stackexchange\.com|serverfault\.com|superuser\.com)$/i,
    includeSelectors: [
      '#question-header h1',
      '.s-prose p',
      '.s-prose li',
      '.s-prose blockquote',
      '.s-prose h2',
      '.s-prose h3',
      '.comment-copy',
    ],
    excludeSelectors: ['header', 'nav', '#left-sidebar', '#sidebar', 'pre', 'code'],
  },
  {
    name: 'Wikipedia',
    hostPattern: /(^|\.)wikipedia\.org$/i,
    includeSelectors: [
      '#firstHeading',
      '#mw-content-text p',
      '#mw-content-text h2',
      '#mw-content-text h3',
      '#mw-content-text h4',
      '#mw-content-text li',
      '#mw-content-text blockquote',
      '#mw-content-text figcaption',
    ],
    excludeSelectors: [
      '.infobox',
      '.navbox',
      '.reflist',
      '.references',
      '.mw-editsection',
      '.hatnote',
      '.mwe-math-element',
      'table',
    ],
  },
  {
    name: 'MDN & Medium & Dev.to',
    hostPattern: /(^|\.)(developer\.mozilla\.org|medium\.com|dev\.to)$/i,
    excludeSelectors: [
      'header',
      'nav',
      'footer',
      'aside',
      '.sidebar',
      '.toc',
      'pre',
      'code',
    ],
  },
  {
    name: 'YouTube (页面标题与评论)',
    hostPattern: /(^|\.)youtube\.com$/i,
    includeSelectors: [
      'h1.ytd-watch-metadata yt-formatted-string',
      '#description-inline-expander yt-formatted-string',
      '#content-text',
      '#video-title',
    ],
    excludeSelectors: ['#masthead', '#guide', '#author-text', '#published-time-text'],
  },
  {
    name: 'Netflix (剧集简介与详情)',
    hostPattern: /(^|\.)netflix\.com$/i,
    includeSelectors: [
      '.previewModal--detailsMetadata-left p',
      '.episodeSelector-item p',
      '.titleCard-synopsis',
      '[data-uia="preview-modal-synopsis"]',
      '[data-uia="episode-synopsis"]',
    ],
    excludeSelectors: [
      'header',
      'nav',
      '.watch-video',
      '.NFPlayer',
      '.player-timedtext',
      '[data-uia="watch-video"]',
      '[data-uia="player"]',
    ],
  },
];

export function matchSiteRule(hostname?: string, root?: ParentNode): SiteRule | null {
  const host =
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  if (host) {
    const byHost = SITE_RULES.find((rule) => rule.hostPattern.test(host));
    if (byHost) return byHost;
  }

  // 域名未直接命中时，按 DOM 特征自动识别 Substack 等独立域名站点
  const docRoot = root ?? (typeof document !== 'undefined' ? document : undefined);
  if (docRoot && SUBSTACK_RULE.detectDom?.(docRoot)) {
    return SUBSTACK_RULE;
  }

  return null;
}
