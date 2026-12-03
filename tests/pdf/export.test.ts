import { describe, expect, it } from 'vitest';
import {
  collectPdfParagraphs,
  exportPdfToMarkdown,
  getPdfExportFileName,
  type PdfExportItem,
  type PdfExportPage,
} from '@/lib/pdf/export';

function item(
  text: string,
  translated: string,
  extra: Partial<PdfExportItem> & { isHeading?: boolean } = {},
): PdfExportItem {
  const { isHeading = false, ...rest } = extra;
  return {
    block: { text, isHeading },
    sourceText: text,
    translated,
    status: 'done',
    ...rest,
  };
}

const pages: PdfExportPage[] = [
  // 故意打乱页序，导出时应按页码排序
  {
    pageNumber: 2,
    items: [
      item('Figure 2: Overview.', '图 2：概览。'),
      item('tion across pages. Results follow.', '在页面之间进行交互。结果如下。', {
        sourceText: 'The model optimizes long-horizon interaction across pages. Results follow.',
        carriedIn: 'The model optimizes long-horizon interac-',
      }),
    ],
  },
  {
    pageNumber: 1,
    items: [
      item('1. Introduction', '1. 引言', { isHeading: true }),
      item('Attention is all you need.', '注意力就是你所需要的一切。'),
      item(
        'We study agents. The model optimizes long-horizon interac-',
        '我们研究智能体。',
        {
          sourceText: 'We study agents.',
          carriedOut: 'The model optimizes long-horizon interac-',
        },
      ),
      item('1Footnote text here.', '1脚注。'),
    ],
  },
];

describe('collectPdfParagraphs', () => {
  it('merges a paragraph that continues across a page break into one paragraph', () => {
    const paras = collectPdfParagraphs(pages, 'zh-CN');
    expect(paras.map((p) => p.pageNumber)).toEqual([1, 1, 1, 1, 2]);
    const merged = paras[2];
    expect(merged.original).toBe(
      'We study agents. The model optimizes long-horizon interaction across pages. Results follow.',
    );
    // 中文译文直接拼接，不加空格
    expect(merged.translated).toBe('我们研究智能体。在页面之间进行交互。结果如下。');
    // 承接段已并入上一页的段落，不再单独出现
    expect(paras.some((p) => p.original.startsWith('tion across'))).toBe(false);
    expect(paras[4].original).toBe('Figure 2: Overview.');
  });

  it('keeps the full original when the next page has not been translated yet', () => {
    const paras = collectPdfParagraphs([pages[1]], 'zh-CN');
    expect(paras[2].original).toBe('We study agents. The model optimizes long-horizon interac-');
    expect(paras[2].translated).toBe('我们研究智能体。');
  });

  it('handles a tail block that was carried entirely to the next page', () => {
    const paras = collectPdfParagraphs(
      [
        {
          pageNumber: 1,
          items: [
            item('measuring the change on the', '', {
              sourceText: '',
              carriedOut: 'measuring the change on the',
            }),
          ],
        },
        {
          pageNumber: 2,
          items: [
            item('development set.', '在开发集上测量变化。', {
              sourceText: 'measuring the change on the development set.',
              carriedIn: 'measuring the change on the',
            }),
          ],
        },
      ],
      'en',
    );
    expect(paras).toHaveLength(1);
    expect(paras[0]).toMatchObject({
      pageNumber: 1,
      original: 'measuring the change on the development set.',
      translated: '在开发集上测量变化。',
    });
  });

  it('follows 3-page continuation chains without losing intermediate carriedOut text', () => {
    const threePages: PdfExportPage[] = [
      {
        pageNumber: 1,
        items: [
          item('First sentence. Continuing across', '第一句。', {
            sourceText: 'First sentence.',
            carriedOut: 'Continuing across',
          }),
        ],
      },
      {
        pageNumber: 2,
        items: [
          item('page two cleanly. And still going into', '顺利跨过第二页。', {
            sourceText: 'Continuing across page two cleanly.',
            carriedIn: 'Continuing across',
            carriedOut: 'And still going into',
          }),
        ],
      },
      {
        pageNumber: 3,
        items: [
          item('page three at last.', '最终到达第三页。', {
            sourceText: 'And still going into page three at last.',
            carriedIn: 'And still going into',
          }),
        ],
      },
    ];

    const full = collectPdfParagraphs(threePages, 'zh-CN');
    expect(full).toHaveLength(1);
    expect(full[0]).toMatchObject({
      pageNumber: 1,
      original:
        'First sentence. Continuing across page two cleanly. And still going into page three at last.',
      translated: '第一句。顺利跨过第二页。最终到达第三页。',
    });

    // 若第 3 页尚未翻译，第 2 页末尾的 carriedOut 也不得丢失
    const partial = collectPdfParagraphs(threePages.slice(0, 2), 'zh-CN');
    expect(partial).toHaveLength(1);
    expect(partial[0].original).toBe(
      'First sentence. Continuing across page two cleanly. And still going into',
    );
  });
});

describe('exportPdfToMarkdown', () => {
  it('exports bilingual Markdown with headings, quoted translations and page markers', () => {
    const md = exportPdfToMarkdown(pages, {
      title: 'Attention.pdf',
      mode: 'bilingual',
      targetLang: 'zh-CN',
      sourceUrl: 'https://arxiv.org/pdf/1706.03762',
      engineLabel: '免费机器翻译（微软）',
    });
    expect(md.startsWith('# Attention\n')).toBe(true);
    expect(md).toContain('> 原文：https://arxiv.org/pdf/1706.03762');
    expect(md).toContain('> 译文：免费机器翻译（微软）');
    expect(md).toContain('<!-- 第 1 页 -->');
    expect(md).toContain('<!-- 第 2 页 -->');
    expect(md).toContain('## 1. Introduction — 1. 引言');
    expect(md).toContain('Attention is all you need.\n\n> 注意力就是你所需要的一切。');
    expect(md).toContain(
      'We study agents. The model optimizes long-horizon interaction across pages. Results follow.\n\n> 我们研究智能体。在页面之间进行交互。结果如下。',
    );
    expect(md.endsWith('\n')).toBe(true);
  });

  it('exports translation-only Markdown and falls back to the original when untranslated', () => {
    const md = exportPdfToMarkdown(
      [
        ...pages,
        { pageNumber: 3, items: [item('Untranslated paragraph.', '', { status: 'error' })] },
      ],
      { title: 'Attention.pdf', mode: 'translated', targetLang: 'zh-CN' },
    );
    expect(md).toContain('## 1. 引言');
    expect(md).toContain('注意力就是你所需要的一切。');
    expect(md).not.toContain('Attention is all you need.');
    expect(md).toContain('Untranslated paragraph.');
  });

  it('escapes paragraphs that would otherwise render as Markdown lists or headings', () => {
    const md = exportPdfToMarkdown(
      [{ pageNumber: 1, items: [item('3. Experiments are described below.', '3. 实验如下。')] }],
      { title: 'x', mode: 'bilingual', targetLang: 'zh-CN' },
    );
    expect(md).toContain('3\\. Experiments are described below.');
  });

  it('neutralizes raw HTML tags, obfuscated javascript: links, reference defs, and newline-injected sourceUrl in exported Markdown', () => {
    const md = exportPdfToMarkdown(
      [
        {
          pageNumber: 1,
          items: [
            item(
              'Math x < 5 stays safe. Payload <script>alert(1)</script> <select autofocus onfocus=alert(1)> <div onmouseover=alert(1)>x</div> <math><maction>y</maction></math> <a href="javascript:alert(3)">x</a> <javascript:alert(4)> and [bad](<javascript:alert(2)> "title") [ent](j&#97;vascript:alert(5)) [tab](java\tscript:alert(6)) [esc](javascript\\:alert(10))',
              '译文 <img src=x onerror=alert(1)> <details open ontoggle=alert(1)> 与 [链接](data:text/html,evil)',
            ),
            item('[1]: javascript:alert(7)', '> [2]: <javascript:alert(8)> "ref"'),
          ],
        },
      ],
      {
        title: 'Evil <iframe src="x">',
        mode: 'bilingual',
        targetLang: 'zh-CN',
        sourceUrl: 'https://example.com/a.pdf\n<script>alert(9)</script>',
      },
    );
    expect(md).toContain('Math x < 5 stays safe.');
    expect(md).not.toContain('<script>');
    expect(md).not.toContain('<select ');
    expect(md).not.toContain('<div ');
    expect(md).not.toContain('<math>');
    expect(md).not.toContain('<a ');
    expect(md).not.toContain('<details ');
    expect(md).not.toContain('<img ');
    expect(md).not.toContain('<iframe');
    expect(md).not.toContain('<javascript:');
    expect(md).toContain('[bad](#)');
    expect(md).toContain('[ent](#)');
    expect(md).toContain('[tab](#)');
    expect(md).toContain('[esc](#)');
    expect(md).toContain('[1]: #');
    expect(md).toContain('> [2]: #');
    expect(md).not.toContain('](javascript:');
    expect(md).not.toContain('](<javascript:');
    expect(md).not.toContain('data:text/html');
    expect(md).not.toContain('example.com/a.pdf');
  });
});

describe('getPdfExportFileName', () => {
  it('strips .pdf and unsafe characters', () => {
    expect(getPdfExportFileName('a/b:c?.pdf', 'bilingual')).toBe('a b c.双语.md');
    expect(getPdfExportFileName('', 'translated')).toBe('juxta-pdf.译文.md');
  });
});
