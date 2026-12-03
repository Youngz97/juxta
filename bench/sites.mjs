// Webpage translation benchmark suite (11 sites across docs, code hosts, papers, and forums).
// noise：页面上「不应被翻译」的区域（站点外壳、文件列表、元数据等），这些区域里出现译文即计为误翻。
// scrollTo：触发翻译前先滚动到的正文位置（首屏没有正文的页面）。
export const WEB_SITES = [
  {
    id: 'wikipedia',
    url: 'https://en.wikipedia.org/wiki/Large_language_model',
    noise: ['#vector-appearance', '.vector-menu', '.mw-portlet', '#p-lang-btn', '.vector-page-toolbar'],
  },
  {
    id: 'react-docs',
    url: 'https://react.dev/learn/thinking-in-react',
    noise: ['nav', 'header'],
  },
  {
    id: 'github-repo',
    url: 'https://github.com/ollama/ollama',
    // 仓库首页首屏是文件列表（不该翻译），滚到 README 再测
    scrollTo: 'article.markdown-body',
    noise: [
      'header',
      '[aria-label="Repository files"]',
      'table[aria-labelledby="folders-and-files"]',
      '[data-testid="latest-commit"]',
      '#repository-details-container',
      '.BorderGrid-row:not(:first-child)',
      '.topic-tag',
      '.UnderlineNav',
    ],
  },
  {
    id: 'github-issue',
    url: 'https://github.com/facebook/react/issues/11347',
    noise: ['header', '[data-testid="issue-metadata-sticky"]', '[data-testid="sidebar-section"]', 'relative-time'],
  },
  {
    id: 'mdn',
    url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Closures',
    noise: ['header', 'nav', 'footer', 'aside.sidebar', '.sidebar'],
  },
  {
    id: 'python-docs',
    url: 'https://docs.python.org/3/tutorial/classes.html',
    noise: ['.related', '.sphinxsidebar', '.footer'],
  },
  {
    id: 'essay',
    url: 'https://paulgraham.com/greatwork.html',
    noise: [],
  },
  {
    id: 'arxiv-abs',
    url: 'https://arxiv.org/abs/1706.03762',
    noise: ['#header', '.extra-services', '.full-text', '.submission-history', 'footer'],
  },
  {
    id: 'hn-item',
    url: 'https://news.ycombinator.com/item?id=42575537',
    noise: ['.pagetop', '.subtext', '.comhead', '.reply', '.navs'],
  },
  {
    id: 'ts-handbook',
    url: 'https://www.typescriptlang.org/docs/handbook/2/everyday-types.html',
    noise: ['header', 'footer', 'nav', '#sidebar', '.handbook-sidebar', '#handbook-on-this-page-section'],
  },
  {
    id: 'go-doc',
    url: 'https://go.dev/doc/effective_go',
    noise: ['header', 'footer', '.Header', '.Footer', 'nav'],
  },
];
