#!/usr/bin/env node
// YouTube 双语字幕跑分：node bench/youtube.mjs [--video=ID] [--start=600]
// 环境变量同 bench/web.mjs：JUXTA_API_KEY / JUXTA_BASE_URL / JUXTA_MODEL / JUXTA_ENGINE / JUXTA_PROXY / JUXTA_EXTENSION_DIR
//
// 指标：
// - 首条双语字幕：视频开始播放 → 字幕层出现中文译文
// - 拖动后恢复：跳到新位置 → 显示该位置的新译文
// - timedtext 请求数：页面发出的 /api/timedtext 请求总数（含播放器自身请求）；带 tlang（YouTube 自动翻译轨）的请求必须为 0
// - 碎片率：观察期内出现的原文字幕里，≤2 个词的条目占比
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeExtraPages, launchWithExtension, sleep } from './lib/browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION_DIR = process.env.JUXTA_EXTENSION_DIR || path.join(ROOT, 'dist/juxta');
const SETTINGS_KEY = 'juxta_settings_v1';
const TARGETS = { firstMs: 1500, seekMs: 1000, tlangRequests: 0, fragmentRate: 0.03 };

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);
// 默认：Karpathy「Deep Dive into LLMs」，只有无标点的 ASR 自动字幕，最考验断句
const VIDEOS =
  typeof args.video === 'string'
    ? args.video.split(',')
    : ['LCEmiRjPEtQ', 'zjkBMFhNj_g', '7xTGNNLPyMI', 'iG9CE55wbtY'];
const OBSERVE_SECONDS = Number(args.observe ?? 40);
const START = Number(args.start ?? 600);

// 读取字幕层文字：Juxta 字幕层在 #juxta-yt-overlay-root 的 Shadow DOM 里
function readOverlay() {
  const host = document.querySelector('#juxta-yt-overlay-root');
  const root = host?.shadowRoot;
  const video = document.querySelector('video');
  if (!root) return { t: video?.currentTime ?? 0, orig: '', trans: '' };
  const texts = [...root.querySelectorAll('*')]
    .filter((e) => e.children.length === 0 && e.tagName !== 'STYLE' && e.tagName !== 'BUTTON')
    .map((e) => (e.textContent || '').trim())
    .filter(Boolean);
  const trans = texts.filter((t) => /[一-鿿]/.test(t) && !/随心译|翻译中|字幕/.test(t)).join(' ');
  const orig = texts.filter((t) => !/[一-鿿]/.test(t)).join(' ');
  return { t: video?.currentTime ?? 0, orig, trans };
}

async function main() {
  const realKey = process.env.JUXTA_API_KEY?.trim();
  const freeEngine = process.env.JUXTA_ENGINE?.trim();
  const profile = {
    id: 'bench',
    name: 'bench',
    baseUrl: process.env.JUXTA_BASE_URL || 'https://api.deepseek.com/v1',
    apiKey: realKey || '',
    model: process.env.JUXTA_MODEL || 'deepseek-chat',
  };
  const modelLabel = realKey ? `${profile.model}@${profile.baseUrl}` : `free:${freeEngine || 'microsoft'}`;
  console.log(`引擎：${modelLabel}`);

  const { context, extensionId, close } = await launchWithExtension({
    extensionDir: EXTENSION_DIR,
    proxy: process.env.JUXTA_PROXY,
  });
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
            ...(freeEngine ? { freeEngine } : {}),
          },
        });
        await chrome.runtime.sendMessage({ type: 'CLEAR_TRANSLATION_CACHE' });
      },
      { key: SETTINGS_KEY, profile, freeEngine },
    );

    for (const videoId of VIDEOS) {
      process.stdout.write(`- ${videoId} … `);
      try {
        const r = await benchVideo(context, videoId);
        results.push(r);
        console.log(
          `首条 ${fmt(r.firstMs)} · 拖动 ${fmt(r.seekMs)} · timedtext ${r.timedtextRequests} 次（tlang ${r.tlangRequests}） · 碎片 ${(r.fragmentRate * 100).toFixed(1)}%（${r.cuesSeen} 条）` +
            (r.misalignedRate === null ? '' : ` · 错位 ${(r.misalignedRate * 100).toFixed(1)}%（评审 ${r.pairsJudged} 条）`),
        );
      } catch (err) {
        results.push({ videoId, error: String(err?.message || err) });
        console.log(`出错：${err?.message || err}`);
      }
    }
  } finally {
    await close();
  }

  const outDir = path.join(ROOT, 'bench/results');
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `youtube-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(outFile, JSON.stringify({ model: modelLabel, targets: TARGETS, results }, null, 2));
  console.log(`\n明细：${path.relative(ROOT, outFile)}`);
}

async function benchVideo(context, videoId) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests = [];
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/api/timedtext')) requests.push(url);
  });

  try {
    await page.goto(`https://www.youtube.com/watch?v=${videoId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (page.url().includes('google.com/sorry')) throw new Error('YouTube 人机验证（IP 被限流）');
    await page.waitForSelector('video', { timeout: 30_000 });
    await sleep(4000);
    await skipAds(page);

    // 首条双语字幕：从跳到起始位置开始，直到字幕层显示「新原文 + 译文」
    const initial = await page.evaluate(readOverlay);
    const t0 = Date.now();
    await page.evaluate((start) => {
      const v = document.querySelector('video');
      v.muted = true;
      v.currentTime = start;
      v.play();
    }, START);
    const first = await waitForTranslation(page, initial, 20_000);
    const firstMs = first ? Date.now() - t0 : null;

    // 观察 25 秒：收集原文字幕，算碎片率
    const seen = new Map();
    const lines = [];
    for (let i = 0; i < OBSERVE_SECONDS * 2; i++) {
      const s = await page.evaluate(readOverlay);
      if (s.orig) {
        // 记录每条原文最终显示的译文（流式过程中的半截译文不算）
        if (!seen.has(s.orig)) lines.push(`[${s.t.toFixed(1)}] ${s.orig.slice(0, 160)}`);
        if (s.trans) seen.set(s.orig, s.trans);
        else if (!seen.has(s.orig)) seen.set(s.orig, '');
      }
      await sleep(500);
    }
    const cues = [...seen.keys()];
    const fragments = cues.filter((c) => c.split(/\s+/).filter(Boolean).length <= 2);

    // 拖动后恢复：跳到 1/2 位置
    const before = await page.evaluate(readOverlay);
    const seekT0 = Date.now();
    await page.evaluate(() => {
      const v = document.querySelector('video');
      v.currentTime = Math.max(60, Math.floor((v.duration || 3600) / 2));
    });
    const seek = await waitForTranslation(page, before, 20_000);
    const seekMs = seek ? Date.now() - seekT0 : null;

    if (args.shots) {
      mkdirSync(path.join(ROOT, 'bench/results/shots'), { recursive: true });
      await page.screenshot({ path: path.join(ROOT, `bench/results/shots/yt-${videoId}.png`) });
    }
    const pairs = [...seen.entries()].filter(([o, t]) => o && t).map(([orig, trans]) => ({ orig, trans }));
    const misaligned = await judgeAlignment(pairs);
    return {
      videoId,
      misalignedRate: misaligned === null ? null : pairs.length ? misaligned.length / pairs.length : 0,
      misaligned: misaligned ?? [],
      pairsJudged: misaligned === null ? 0 : pairs.length,
      firstMs,
      seekMs,
      timedtextRequests: requests.length,
      tlangRequests: requests.filter((u) => /[?&]tlang=/.test(u)).length,
      cuesSeen: cues.length,
      fragmentRate: cues.length ? fragments.length / cues.length : 0,
      fragments: fragments.slice(0, 10),
      sample: [...seen.entries()].slice(0, 24).map(([o, t]) => `${o.slice(0, 160)} ⏎ ${t.slice(0, 100)}`),
    };
  } finally {
    await page.close();
  }
}

/** 等字幕层切到新的一条（原文变了）并且这条已经有译文 */
async function waitForTranslation(page, previous, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await page.evaluate(readOverlay);
    if (s.orig && s.orig !== previous.orig && s.trans && s.trans !== previous.trans) return s;
    await sleep(100);
  }
  return null;
}

async function skipAds(page) {
  for (let i = 0; i < 60; i++) {
    const ad = await page.evaluate(() => Boolean(document.querySelector('.ad-showing, .ad-interrupting')));
    if (!ad) return;
    await page.evaluate(() => {
      document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button')?.click();
      const v = document.querySelector('video');
      if (v && Number.isFinite(v.duration)) v.currentTime = v.duration - 0.1;
    });
    await sleep(1000);
  }
}

/**
 * 错位评审：用独立提示词让模型逐条判断「译文是否对应这一条原文」（而不是上一条/下一条的内容）。
 * 需要 JUXTA_JUDGE_KEY 或 JUXTA_API_KEY；没有则跳过（返回 null）。
 */
async function judgeAlignment(pairs) {
  const key = process.env.JUXTA_JUDGE_KEY || process.env.JUXTA_API_KEY;
  if (!key || pairs.length === 0 || args['no-judge']) return null;
  const baseUrl = (process.env.JUXTA_JUDGE_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const list = pairs.map((p, i) => `${i + 1}. SRC: ${p.orig}\n   ZH: ${p.trans}`).join('\n');
  const body = {
    model: process.env.JUXTA_JUDGE_MODEL || 'deepseek-chat',
    temperature: 0,
    messages: [
      {
        role: 'system',
        content:
          'You check bilingual subtitle alignment. For each numbered pair, decide whether ZH is a translation of SRC itself. ' +
          'Mark it misaligned only if ZH mainly contains content from a different line, or misses most of SRC, or adds a different sentence. ' +
          'Minor wording or quality issues are NOT misalignment. Reply with JSON only: {"misaligned":[numbers]}',
      },
      { role: 'user', content: list },
    ],
  };
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    const text = json.choices?.[0]?.message?.content ?? '';
    const parsed = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim());
    return (parsed.misaligned ?? []).map((n) => pairs[n - 1]).filter(Boolean);
  } catch (err) {
    console.warn('错位评审失败：', err?.message || err);
    return null;
  }
}

const fmt = (ms) => (ms === null || ms === undefined ? '超时' : `${ms}ms`);

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
