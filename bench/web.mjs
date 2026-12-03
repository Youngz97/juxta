#!/usr/bin/env node
// 网页翻译跑分：npm run bench:web [-- --only=wikipedia,github-repo] [--no-reload] [--shots]
//
// 模型配置（环境变量，均可选）：
//   JUXTA_BASE_URL / JUXTA_API_KEY / JUXTA_MODEL  —— 真实模型；未提供 Key 时使用本地 mock（只测管线速度）
//   JUXTA_PROXY                                   —— 可选 HTTP 代理，如 http://127.0.0.1:7890
// 结果写入 bench/results/web-<时间>.json，并打印目标指标对照表。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeExtraPages, launchWithExtension, sleep } from './lib/browser.mjs';
import { startMockLlm } from './lib/mock-llm.mjs';
import { WEB_SITES } from './sites.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION_DIR = process.env.JUXTA_EXTENSION_DIR || path.join(ROOT, 'dist/juxta');
const SETTINGS_KEY = 'juxta_settings_v1';

const TARGETS = {
  firstMs: 500,
  viewportMs: 1500,
  reloadViewportMs: 100,
  noiseRate: 0.05,
  failRate: 0.005,
};

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);
const only = typeof args.only === 'string' ? new Set(args.only.split(',')) : null;
const sites = WEB_SITES.filter((s) => !only || only.has(s.id));

async function main() {
  const realKey = process.env.JUXTA_API_KEY?.trim();
  // JUXTA_ENGINE=microsoft|google：不配 Key，测免费机翻路径
  const freeEngine = process.env.JUXTA_ENGINE?.trim();
  const mock = realKey || freeEngine ? null : await startMockLlm();
  const profile = realKey
    ? {
        id: 'bench',
        name: 'bench',
        baseUrl: process.env.JUXTA_BASE_URL || 'https://api.deepseek.com/v1',
        apiKey: realKey,
        model: process.env.JUXTA_MODEL || 'deepseek-chat',
      }
    : freeEngine
      ? { id: 'bench', name: 'bench-no-key', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' }
      : { id: 'bench', name: 'bench-mock', baseUrl: mock.baseUrl, apiKey: 'mock', model: 'mock' };
  const modelLabel = realKey
    ? `${profile.model}@${profile.baseUrl}`
    : freeEngine
      ? `free:${freeEngine}`
      : 'mock';

  console.log(`模型：${realKey ? `${profile.model} @ ${profile.baseUrl}` : freeEngine ? `免费机翻（${freeEngine}，无 Key）` : `本地 mock（${mock.baseUrl}，只代表管线速度）`}`);

  const { context, extensionId, close } = await launchWithExtension({
    extensionDir: EXTENSION_DIR,
    proxy: process.env.JUXTA_PROXY,
  });
  if (!extensionId) throw new Error('未找到扩展 service worker，请先 npm run build');

  const results = [];
  try {
    await sleep(1500);
    await closeExtraPages(context);
    const controller = await context.newPage();
    await controller.goto(`chrome-extension://${extensionId}/options.html`);
    await controller.evaluate(
      async ({ key, profile, freeEngine }) => {
        await chrome.storage.local.set({
          [key]: {
            activeProfileId: profile.id,
            profiles: [profile],
            targetLang: 'zh-CN',
            displayMode: 'bilingual',
            theme: 'clean',
            floatingButtonMode: 'always',
            ...(freeEngine ? { freeEngine } : {}),
          },
        });
        await chrome.runtime.sendMessage({ type: 'CLEAR_TRANSLATION_CACHE' });
      },
      { key: SETTINGS_KEY, profile, freeEngine },
    );

    for (const site of sites) {
      process.stdout.write(`- ${site.id} … `);
      try {
        const r = await benchSite(context, controller, site, { reload: args['no-reload'] !== true });
        results.push(r);
        console.log(
          `首段 ${fmt(r.firstMs)} · 视口完成 ${fmt(r.viewportMs)} · 误翻 ${pct(r.noiseRate)} · 失败 ${r.failed}/${r.total}` +
            (r.reloadViewportMs !== undefined ? ` · 二次打开 ${fmt(r.reloadViewportMs)}` : ''),
        );
      } catch (err) {
        results.push({ id: site.id, url: site.url, error: String(err?.message || err) });
        console.log(`出错：${err?.message || err}`);
      }
    }
  } finally {
    await close();
    await mock?.close();
  }

  const summary = summarize(results);
  const outDir = path.join(ROOT, 'bench/results');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(outDir, `web-${stamp}.json`);
  writeFileSync(
    outFile,
    JSON.stringify(
      { model: modelLabel, targets: TARGETS, summary, results },
      null,
      2,
    ),
  );
  printSummary(summary);
  console.log(`\n明细：${path.relative(ROOT, outFile)}`);
}

async function benchSite(context, controller, site, { reload }) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  try {
    const scrollToContent = async () => {
      if (!site.scrollTo) return;
      await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'start' }), site.scrollTo);
      await sleep(300);
    };
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await sleep(3000);
    await scrollToContent();

    const first = await triggerAndMeasure(page, controller);
    const quality = await page.evaluate(collectQuality, site.noise);
    if (args.shots) {
      mkdirSync(path.join(ROOT, 'bench/results/shots'), { recursive: true });
      await page.screenshot({ path: path.join(ROOT, `bench/results/shots/${site.id}.png`) });
    }

    const result = { id: site.id, url: site.url, ...first, ...quality };

    if (reload) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45_000 });
      await sleep(3000);
      await scrollToContent();
      const second = await triggerAndMeasure(page, controller, 8_000);
      result.reloadFirstMs = second.firstMs;
      result.reloadViewportMs = second.viewportMs;
    }
    return result;
  } finally {
    await page.close();
  }
}

/** 通过扩展页面向目标标签发 TOGGLE_TRANSLATE，不依赖悬浮按钮 */
async function triggerAndMeasure(page, controller, timeoutMs = 25_000) {
  const url = page.url();
  const t0 = Date.now();
  await controller.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url === targetUrl) ?? tabs.find((t) => t.url?.startsWith(targetUrl.split('#')[0]));
    if (!tab?.id) throw new Error('找不到目标标签页');
    await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_TRANSLATE' });
  }, url);

  let firstMs = null;
  let viewportMs = null;
  let streak = 0;
  let candidate = null;
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const s = await page.evaluate(() => {
      const all = [...document.querySelectorAll('.jx-trans')];
      const inVp = (el) => {
        const host = el.parentElement ?? el;
        const b = host.getBoundingClientRect();
        return b.bottom > 0 && b.top < innerHeight && b.width > 0;
      };
      const shown = all.filter((e) => e.classList.contains('jx-trans-streaming') || e.classList.contains('jx-trans-done'));
      const vp = all.filter(inVp);
      const settled = (e) => e.classList.contains('jx-trans-done') || e.classList.contains('jx-trans-error');
      return { total: all.length, shown: shown.length, vp: vp.length, vpSettled: vp.filter(settled).length };
    });
    const now = Date.now() - t0;
    last = s;
    if (firstMs === null && s.shown > 0) firstMs = now;
    if (s.vp > 0 && s.vpSettled === s.vp) {
      if (streak === 0) candidate = now;
      streak++;
      if (streak >= 3) {
        viewportMs = candidate;
        break;
      }
    } else {
      streak = 0;
    }
    await sleep(50);
  }
  return { firstMs, viewportMs, lastPoll: last };
}

/** 在页面内运行：统计失败段落与误翻（命中 noise 选择器或通用噪声规则的译文） */
function collectQuality(noiseSelectors) {
  const trans = [...document.querySelectorAll('.jx-trans')];
  const done = trans.filter((e) => e.classList.contains('jx-trans-done'));
  const failed = trans.filter((e) => e.classList.contains('jx-trans-error'));

  const GENERIC_SHELL = 'nav, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [role="menu"], [role="tablist"], button, [role="button"]';
  const NOISE_TEXT = [
    /^[\w.-]+\.[a-z0-9]{1,6}$/i, // 文件名
    /^(\.[\w-]+|[a-z0-9]+[_-][\w-]*|[\w.-]+\/)$/, // 点文件、snake/kebab 标识符、目录名（不含普通单词标题）
    /^[0-9a-f]{7,40}$/i, // 提交哈希
    /^\d+(\.\d+)?\s*[kKmM万]?$/, // 计数
    /^(\d+\s+)?(seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago$/i,
    /^(last|this)\s+(week|month|year)$/i,
    /^v?\d+\.\d+(\.\d+)?$/, // 版本号
  ];

  const noise = [];
  for (const t of done) {
    const host = t.parentElement;
    if (!host) continue;
    const clone = host.cloneNode(true);
    clone.querySelectorAll('.jx-trans').forEach((n) => n.remove());
    const source = (clone.textContent || '').replace(/\s+/g, ' ').trim();

    let reason = null;
    const matched = noiseSelectors.find((sel) => {
      try {
        return host.closest(sel);
      } catch {
        return false;
      }
    });
    if (matched) reason = `selector:${matched}`;
    else if (host.closest(GENERIC_SHELL) && !host.closest('article, main [role="main"]')) reason = 'shell';
    else if (NOISE_TEXT.some((re) => re.test(source))) reason = 'pattern';

    if (reason) noise.push({ reason, source: source.slice(0, 80) });
  }

  return {
    total: trans.length,
    done: done.length,
    failed: failed.length,
    failRate: trans.length ? failed.length / trans.length : 0,
    noise: noise.length,
    noiseRate: done.length ? noise.length / done.length : 0,
    noiseSamples: noise.slice(0, 15),
  };
}

function median(values) {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

function summarize(results) {
  const ok = results.filter((r) => !r.error);
  const sum = (k) => ok.reduce((n, r) => n + (r[k] || 0), 0);
  return {
    sites: results.length,
    errors: results.length - ok.length,
    firstMsMedian: median(ok.map((r) => r.firstMs)),
    viewportMsMedian: median(ok.map((r) => r.viewportMs)),
    viewportTimeouts: ok.filter((r) => r.viewportMs === null).length,
    reloadViewportMsMedian: median(ok.map((r) => r.reloadViewportMs)),
    noiseRate: sum('done') ? sum('noise') / sum('done') : 0,
    failRate: sum('total') ? sum('failed') / sum('total') : 0,
  };
}

function printSummary(s) {
  const row = (name, value, target, pass) =>
    console.log(`| ${name} | ${value} | ${target} | ${pass === null ? '—' : pass ? '✅' : '❌'} |`);
  console.log('\n| 指标 | 实测 | 目标 | 达标 |\n|---|---|---|---|');
  row('首段译文（中位数）', fmt(s.firstMsMedian), `≤ ${TARGETS.firstMs}ms`, s.firstMsMedian === null ? null : s.firstMsMedian <= TARGETS.firstMs);
  row('视口完成（中位数）', fmt(s.viewportMsMedian), `≤ ${TARGETS.viewportMs}ms`, s.viewportMsMedian === null ? null : s.viewportMsMedian <= TARGETS.viewportMs);
  row('二次打开视口完成（中位数）', fmt(s.reloadViewportMsMedian), `≤ ${TARGETS.reloadViewportMs}ms`, s.reloadViewportMsMedian === null ? null : s.reloadViewportMsMedian <= TARGETS.reloadViewportMs);
  row('误翻率', pct(s.noiseRate), `≤ ${pct(TARGETS.noiseRate)}`, s.noiseRate <= TARGETS.noiseRate);
  row('失败率', pct(s.failRate), `≤ ${pct(TARGETS.failRate)}`, s.failRate <= TARGETS.failRate);
  console.log(`\n站点 ${s.sites} 个，出错 ${s.errors} 个，视口超时 ${s.viewportTimeouts} 个`);
}

const fmt = (ms) => (ms === null || ms === undefined ? '超时' : `${ms}ms`);
const pct = (x) => `${(x * 100).toFixed(1)}%`;

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
