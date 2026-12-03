// 启动加载了指定扩展的 Chrome for Testing，并通过 CDP 连接。
// 直接 spawn 浏览器（而不是 playwright.launch），避免 --enable-automation / navigator.webdriver
// 被 YouTube 等站点识别为机器人。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForDevtools(port, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch {
      // 尚未就绪
    }
    await sleep(200);
  }
  throw new Error(`Chrome DevTools 端口 ${port} 未就绪`);
}

/**
 * @param {{ extensionDir: string, proxy?: string, headless?: boolean, port?: number }} opts
 */
export async function launchWithExtension(opts) {
  const port = opts.port ?? 9400 + Math.floor(Math.random() * 400);
  const profileDir = mkdtempSync(path.join(tmpdir(), 'juxta-bench-'));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    `--disable-extensions-except=${opts.extensionDir}`,
    `--load-extension=${opts.extensionDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--lang=zh-CN',
    '--accept-lang=zh-CN,zh,en',
    '--window-size=1440,900',
    '--autoplay-policy=no-user-gesture-required',
    `--user-agent=${DEFAULT_UA}`,
    '--disable-blink-features=AutomationControlled',
  ];
  if (opts.headless !== false) args.push('--headless=new');
  if (opts.proxy) {
    args.push(`--proxy-server=${opts.proxy}`);
    args.push('--proxy-bypass-list=localhost;127.0.0.1');
  }
  args.push('about:blank');

  const child = spawn(chromium.executablePath(), args, { stdio: 'ignore' });
  await waitForDevtools(port);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];

  // 等扩展 service worker 起来，拿到扩展 ID
  let extensionId = null;
  for (let i = 0; i < 50 && !extensionId; i++) {
    for (const worker of context.serviceWorkers()) {
      const url = worker.url();
      if (url.startsWith('chrome-extension://')) {
        const id = url.split('/')[2];
        if (await isTargetExtension(context, id, opts.extensionDir)) extensionId = id;
      }
    }
    if (!extensionId) await sleep(200);
  }

  const close = async () => {
    try {
      await browser.close();
    } catch {
      // ignore
    }
    child.kill('SIGTERM');
    await sleep(500);
    // 临时 profile 里可能存有 API Key，结束后立即删除
    rmSync(profileDir, { recursive: true, force: true });
  };

  return { browser, context, extensionId, close };
}

const manifestCache = new Map();
async function isTargetExtension(context, id, extensionDir) {
  if (manifestCache.has(id)) return manifestCache.get(id);
  const { readFileSync } = await import('node:fs');
  const expected = JSON.parse(readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8')).name;
  const page = await context.newPage();
  let ok = false;
  try {
    const res = await page.goto(`chrome-extension://${id}/manifest.json`);
    const manifest = JSON.parse(await res.text());
    ok = manifest.name === expected;
  } catch {
    ok = false;
  }
  await page.close();
  manifestCache.set(id, ok);
  return ok;
}

/** 关掉扩展安装后自动打开的引导页等无关标签 */
export async function closeExtraPages(context) {
  for (const page of context.pages()) {
    if (!page.url().startsWith('about:blank')) await page.close().catch(() => {});
  }
}
