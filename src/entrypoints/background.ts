import { AbortedError, SafeUserError, sanitizeErrorForPage, throwIfAborted } from '@/lib/http';
import { t } from '@/lib/i18n';
import { fetchProviderModels, streamChatCompletion, testProviderConnection } from '@/lib/llm/client';
import {
  EXTENSION_PAGE_REQUESTS,
  OPTIONS_ONLY_REQUESTS,
  STREAM_PORT_NAME,
  isExtensionPageSender,
  isOptionsPageSender,
  type BackgroundRequest,
  type CachedVideoSubtitle,
  type PageSettingsPatch,
  type StreamPortEvent,
  type StreamPortRequest,
} from '@/lib/messaging';
import { chromeAiBatchTranslator, translateWithChromeAi } from '@/lib/free-engines/chrome-offline';
import { createFreeEngineClient } from '@/lib/free-engines/web-engines';
import { buildPdfViewerUrl, isPdfUrl } from '@/lib/pdf/url';
import {
  bindLegacySecrets,
  bindSecrets,
  hydrateProfileForRequest,
  hydrateSettings,
  loadSecrets,
  saveSecrets,
} from '@/lib/settings/secrets';
import {
  SETTINGS_STORAGE_KEY,
  getSettings,
  getSitePolicy,
  isSafeRecordKey,
  normalizeHostname,
  normalizeSettings,
  sanitizeSettingsForPage,
  saveSettings,
  stripSecretsFromSettings,
} from '@/lib/settings/storage';
import { segmentSubtitlesWithLlm } from '@/lib/subtitles/track-refiner';
import {
  BatchStreamParser,
  buildBatchTranslationMessages,
  getBatchPromptFingerprint,
} from '@/lib/translation/batch-protocol';
import { IndexedDbCacheBackend, TieredTranslationCache } from '@/lib/translation/cache';
import {
  createTranslationRouter,
  getEngineLabel,
  resolveEngine,
  resolveLlmProfile,
} from '@/lib/translation/engine';
import { buildTextActionMessages } from '@/lib/translation/text-action-prompt';
import { PrioritySemaphore, type BatchTranslator } from '@/lib/translation/service';
import { createGlobalUsageStore } from '@/lib/translation/usage';
import {
  DISPLAY_MODES,
  TARGET_LANGUAGE_IDS,
  TEXT_ACTION_MODES,
  TRANSLATION_SCENES,
  type BatchItemInput,
  type DisplayMode,
  type GlossaryEntry,
  type ProviderProfile,
  type TargetLanguage,
  type TextActionMode,
  type TranslationScene,
  type UserSettings,
} from '@/types';

const VIDEO_SUBTITLE_CACHE_KEY = 'juxta_video_subtitle_cache_v1';
const MAX_CACHED_VIDEOS = 6;
const MAX_VIDEO_CACHE_BYTES = 1_200_000;
const MAX_PORT_CONCURRENT = 16;
const MAX_BATCH_ITEMS = 60;
const MAX_ITEM_CHARS = 10_000;
const MAX_BATCH_CHARS = 45_000;
const MAX_SEGMENT_CHARS = 16_000;
const MAX_MISSING_RETRIES = 3;

function safePostMessage(port: chrome.runtime.Port, event: StreamPortEvent): void {
  try {
    port.postMessage(event);
  } catch {
    // port already closed
  }
}

function extractSenderHostname(url: string | undefined): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return normalizeHostname(parsed.hostname);
  } catch {
    return '';
  }
}

function isSubtitleVideoSender(url: string | undefined): boolean {
  const host = extractSenderHostname(url);
  return (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com') ||
    host === 'netflix.com' ||
    host.endsWith('.netflix.com')
  );
}

/**
 * Load settings and attach origin-bound secrets.
 * If a trusted context (such as benchmark automation on `options.html`) wrote inline `apiKey`
 * into `chrome.storage.local`, immediately bind it to `endpointOrigin(baseUrl)` and scrub storage.
 */
async function loadSettingsWithSecrets(): Promise<UserSettings> {
  const [rawResult, loadedSecrets] = await Promise.all([
    chrome.storage.local.get(SETTINGS_STORAGE_KEY),
    loadSecrets(),
  ]);
  const settings = normalizeSettings(rawResult[SETTINGS_STORAGE_KEY] as Partial<UserSettings>);
  let secrets = loadedSecrets;

  const legacyBound = bindLegacySecrets(settings.profiles, secrets);
  if (legacyBound) {
    secrets = legacyBound;
    await saveSecrets(secrets);
  }

  const { redacted, hadInlineSecrets } = stripSecretsFromSettings(settings);
  if (hadInlineSecrets) {
    secrets = bindSecrets(settings.profiles, secrets);
    await saveSecrets(secrets);
    await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: redacted }).catch(() => {});
    return hydrateSettings(redacted, secrets);
  }

  return hydrateSettings(settings, secrets);
}

async function saveFullSettingsFromOptions(incoming: UserSettings): Promise<void> {
  const normalized = normalizeSettings(incoming);
  const existing = await loadSecrets();
  const nextSecrets = bindSecrets(normalized.profiles, existing);
  await saveSecrets(nextSecrets);
  await saveSettings(normalized);
}

async function applyPageSettingsPatch(
  patch: PageSettingsPatch,
  senderUrl: string | undefined,
): Promise<void> {
  const current = await getSettings();
  let next: UserSettings = { ...current };

  if (patch.displayMode && (DISPLAY_MODES as readonly string[]).includes(patch.displayMode)) {
    next = { ...next, displayMode: patch.displayMode as DisplayMode };
  }

  if (patch.subtitle && typeof patch.subtitle === 'object') {
    next = {
      ...next,
      subtitle: {
        ...next.subtitle,
        ...(typeof patch.subtitle.enabled === 'boolean' ? { enabled: patch.subtitle.enabled } : {}),
        ...(typeof patch.subtitle.bilingual === 'boolean'
          ? { bilingual: patch.subtitle.bilingual }
          : {}),
        ...(typeof patch.subtitle.positionX === 'number'
          ? { positionX: patch.subtitle.positionX }
          : {}),
        ...(typeof patch.subtitle.positionY === 'number'
          ? { positionY: patch.subtitle.positionY }
          : {}),
      },
    };
  }

  if (patch.hideFloatingButtonHere) {
    const host = extractSenderHostname(senderUrl);
    if (host && isSafeRecordKey(host) && !next.hiddenFloatingDomains.includes(host)) {
      next = {
        ...next,
        hiddenFloatingDomains: [...next.hiddenFloatingDomains, host],
      };
    }
  }

  await saveSettings(next);
}

async function readVideoSubtitleCache(key: string): Promise<CachedVideoSubtitle | null> {
  if (!key || key.length > 240 || !isSafeRecordKey(key)) return null;
  try {
    const res = await chrome.storage.local.get(VIDEO_SUBTITLE_CACHE_KEY);
    const map = res[VIDEO_SUBTITLE_CACHE_KEY] as Record<string, CachedVideoSubtitle> | undefined;
    if (!map || typeof map !== 'object' || !Object.hasOwn(map, key)) return null;
    return map[key] ?? null;
  } catch {
    return null;
  }
}

async function writeVideoSubtitleCache(key: string, entry: CachedVideoSubtitle): Promise<void> {
  if (!key || key.length > 240 || !isSafeRecordKey(key)) return;
  if (!entry || typeof entry.videoId !== 'string' || !Array.isArray(entry.cues)) return;
  const sanitizedEntry: CachedVideoSubtitle = {
    videoId: entry.videoId.slice(0, 32),
    updatedAt: Date.now(),
    cues: entry.cues.slice(0, 4000).map((c) => ({
      startMs: Number(c.startMs) || 0,
      endMs: Number(c.endMs) || 0,
      text: String(c.text ?? '').slice(0, 1000),
      ...(typeof c.translated === 'string' && c.translated
        ? { translated: c.translated.slice(0, 1500) }
        : {}),
    })),
  };

  try {
    const res = await chrome.storage.local.get(VIDEO_SUBTITLE_CACHE_KEY);
    const rawMap = res[VIDEO_SUBTITLE_CACHE_KEY] as Record<string, CachedVideoSubtitle> | undefined;
    const entries: Array<[string, CachedVideoSubtitle]> = [];
    if (rawMap && typeof rawMap === 'object') {
      for (const [k, v] of Object.entries(rawMap)) {
        if (Object.hasOwn(rawMap, k) && isSafeRecordKey(k) && k !== key && v && Array.isArray(v.cues)) {
          entries.push([k, v]);
        }
      }
    }
    entries.push([key, sanitizedEntry]);
    entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));

    let kept = entries.slice(0, MAX_CACHED_VIDEOS);
    while (kept.length > 1 && JSON.stringify(Object.fromEntries(kept)).length > MAX_VIDEO_CACHE_BYTES) {
      kept = kept.slice(0, -1);
    }
    if (JSON.stringify(Object.fromEntries(kept)).length <= MAX_VIDEO_CACHE_BYTES) {
      await chrome.storage.local.set({ [VIDEO_SUBTITLE_CACHE_KEY]: Object.fromEntries(kept) });
    }
  } catch {
    // ignore storage quota errors
  }
}

const runBatchTranslation: BatchTranslator = async ({
  items,
  targetLang,
  context,
  scene,
  glossary,
  profile,
  signal,
  onUpdate,
  onUsage,
}) => {
  const translateOnce = async (batch: BatchItemInput[]) => {
    const parser = new BatchStreamParser(batch.map((item) => item.id));
    await streamChatCompletion({
      profile,
      messages: buildBatchTranslationMessages(batch, targetLang, context, scene, glossary),
      signal,
      onUsage: (u) => onUsage?.({ ...u, requests: 1 }),
      onDelta(delta) {
        for (const update of parser.push(delta)) onUpdate(update);
      },
    });
    for (const update of parser.flush()) onUpdate(update);
    return parser.getMissingIds();
  };

  const missingIds = await translateOnce(items);
  if (missingIds.length === 0 || items.length <= 1) return;

  const itemMap = new Map(items.map((item) => [item.id, item]));
  for (const id of missingIds.slice(0, MAX_MISSING_RETRIES)) {
    throwIfAborted(signal);
    const single = itemMap.get(id);
    if (single) await translateOnce([single]);
  }
};

const freeEngines = createFreeEngineClient();
const globalUsageStore = createGlobalUsageStore();
const auxiliaryLlmSemaphore = new PrioritySemaphore(4);

const translationRouter = createTranslationRouter({
  cache: new TieredTranslationCache(
    typeof indexedDB === 'undefined' ? null : new IndexedDbCacheBackend(),
  ),
  llm: {
    translateBatch: runBatchTranslation,
    scopeFor: (
      profile: ProviderProfile,
      targetLang: TargetLanguage,
      scene?: TranslationScene,
      glossary?: GlossaryEntry[],
    ) =>
      [
        getBatchPromptFingerprint(targetLang, scene, glossary),
        profile.apiFormat ?? 'openai',
        profile.baseUrl.trim().replace(/\/+$/, ''),
        profile.model.trim(),
        targetLang,
      ].join('|'),
  },
  freeEngines: {
    microsoft: freeEngines.createBatchTranslator('microsoft'),
    google: freeEngines.createBatchTranslator('google'),
    chrome: chromeAiBatchTranslator,
  },
  maxConcurrent: 8,
  freeMaxConcurrent: { google: 2, chrome: 2 },
});

function validateTargetLang(raw: unknown): TargetLanguage {
  return typeof raw === 'string' && (TARGET_LANGUAGE_IDS as readonly string[]).includes(raw)
    ? (raw as TargetLanguage)
    : 'zh-CN';
}

function clampPriority(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(20, Math.max(0, Math.round(raw)))
    : 5;
}

export default defineBackground(() => {
  // Lock `chrome.storage.local` to trusted extension contexts so webpage content scripts cannot
  // inspect customHeaders/gateways or tamper with active profiles and sitePolicies.
  chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
  void loadSettingsWithSecrets().catch(() => {});

  // Broadcast sanitized settings to open tabs whenever trusted contexts update storage.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
    loadSettingsWithSecrets()
      .then((full) => {
        const sanitized = sanitizeSettingsForPage(full);
        return chrome.tabs.query({}).then((tabs) => {
          for (const tab of tabs) {
            if (tab.id) {
              chrome.tabs
                .sendMessage(tab.id, { type: 'SETTINGS_CHANGED', settings: sanitized })
                .catch(() => {});
            }
          }
        });
      })
      .catch(() => {});
  });

  const lastOpenOptionsByTab = new Map<number, number>();

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== STREAM_PORT_NAME) return;
    if (port.sender?.id !== chrome.runtime.id) {
      port.disconnect();
      return;
    }

    const activeControllers = new Map<string, AbortController>();

    const runPortTask = (
      requestId: string,
      errorEventType: 'BATCH_ERROR' | 'SEGMENT_ERROR' | 'TEXT_ERROR',
      task: (signal: AbortSignal) => Promise<void>,
    ) => {
      if (typeof requestId !== 'string' || !requestId || requestId.length > 120) return;

      const prev = activeControllers.get(requestId);
      if (prev) {
        prev.abort(new AbortedError(t('error.superseded')));
        activeControllers.delete(requestId);
      }

      if (activeControllers.size >= MAX_PORT_CONCURRENT) {
        safePostMessage(port, {
          type: errorEventType,
          requestId,
          error: t('error.page.busy'),
        });
        return;
      }

      const controller = new AbortController();
      activeControllers.set(requestId, controller);

      (async () => {
        try {
          await task(controller.signal);
        } catch (err) {
          if (!controller.signal.aborted) {
            safePostMessage(port, {
              type: errorEventType,
              requestId,
              error: sanitizeErrorForPage(err),
            });
          }
        } finally {
          if (activeControllers.get(requestId) === controller) {
            activeControllers.delete(requestId);
          }
        }
      })();
    };

    port.onDisconnect.addListener(() => {
      for (const controller of activeControllers.values()) {
        controller.abort(new AbortedError(t('error.disconnected')));
      }
      activeControllers.clear();
    });

    port.onMessage.addListener((rawMessage: unknown) => {
      const msg = rawMessage as StreamPortRequest;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'CANCEL_BATCH') {
        const controller = activeControllers.get(msg.requestId);
        if (controller) {
          controller.abort(new AbortedError(t('error.cancelled')));
          activeControllers.delete(msg.requestId);
        }
        return;
      }

      const senderHost = port.sender?.tab ? extractSenderHostname(port.sender.url) : '';

      if (msg.type === 'TRANSLATE_BATCH') {
        runPortTask(msg.requestId, 'BATCH_ERROR', async (signal) => {
          if (!Array.isArray(msg.items) || msg.items.length === 0) {
            safePostMessage(port, { type: 'BATCH_DONE', requestId: msg.requestId });
            return;
          }
          if (msg.items.length > MAX_BATCH_ITEMS) {
            throw new SafeUserError(t('error.page.tooLarge'));
          }
          let totalChars = 0;
          const validItems: BatchItemInput[] = [];
          for (const item of msg.items) {
            if (
              !item ||
              typeof item.id !== 'number' ||
              !Number.isFinite(item.id) ||
              typeof item.text !== 'string'
            ) {
              continue;
            }
            if (item.text.length > MAX_ITEM_CHARS) {
              throw new SafeUserError(t('error.page.tooLarge'));
            }
            totalChars += item.text.length;
            if (totalChars > MAX_BATCH_CHARS) {
              throw new SafeUserError(t('error.page.tooLarge'));
            }
            validItems.push({ id: item.id, text: item.text });
          }

          const settings = await loadSettingsWithSecrets();
          if (senderHost && getSitePolicy(settings, senderHost) === 'never') {
            throw new SafeUserError(t('error.cancelled'));
          }

          const engine = resolveEngine(settings);
          const scene: TranslationScene =
            typeof msg.scene === 'string' &&
            (TRANSLATION_SCENES as readonly string[]).includes(msg.scene)
              ? msg.scene
              : 'webpage';

          const result = await translationRouter.translate(engine, {
            items: validItems,
            targetLang: validateTargetLang(msg.targetLang),
            signal,
            priority: clampPriority(msg.priority),
            bypassCache: msg.bypassCache === true,
            context: msg.context,
            scene,
            glossary: settings.glossary,
            onUpdate(update) {
              safePostMessage(port, {
                type: 'ITEM_UPDATE',
                requestId: msg.requestId,
                id: update.id,
                text: update.text,
                done: update.done,
              });
            },
          });

          if (!signal.aborted) {
            const usage = {
              ...result.usage,
              engineLabel: getEngineLabel(engine),
              isFreeEngine: engine.kind === 'free',
            };
            globalUsageStore.record(usage);
            safePostMessage(port, {
              type: 'BATCH_DONE',
              requestId: msg.requestId,
              usage,
              engineLabel: usage.engineLabel,
            });
          }
        });
        return;
      }

      if (msg.type === 'SEGMENT_SUBTITLES_LLM') {
        runPortTask(msg.requestId, 'SEGMENT_ERROR', async (signal) => {
          if (port.sender?.tab && !isSubtitleVideoSender(port.sender.url)) {
            throw new SafeUserError(t('error.unauthorized'));
          }
          if (typeof msg.text !== 'string' || !msg.text.trim()) {
            safePostMessage(port, {
              type: 'SEGMENT_DONE',
              requestId: msg.requestId,
              sentences: [],
            });
            return;
          }
          if (msg.text.length > MAX_SEGMENT_CHARS) {
            throw new SafeUserError(t('error.page.tooLarge'));
          }

          const settings = await loadSettingsWithSecrets();
          if (senderHost && getSitePolicy(settings, senderHost) === 'never') {
            throw new SafeUserError(t('error.cancelled'));
          }
          const engine = resolveEngine(settings);
          if (engine.kind !== 'llm') {
            throw new SafeUserError('NO_LLM_KEY');
          }

          const release = await auxiliaryLlmSemaphore.acquire(5, signal);
          try {
            const { sentences, usage } = await segmentSubtitlesWithLlm({
              text: msg.text,
              profile: engine.profile,
              videoTitle: msg.videoTitle,
              signal,
            });
            const annotatedUsage = {
              ...usage,
              engineLabel: getEngineLabel(engine),
              isFreeEngine: false,
            };
            globalUsageStore.record(annotatedUsage);
            if (!signal.aborted) {
              safePostMessage(port, {
                type: 'SEGMENT_DONE',
                requestId: msg.requestId,
                sentences,
                usage: annotatedUsage,
              });
            }
          } finally {
            release();
          }
        });
        return;
      }

      if (msg.type === 'STREAM_TEXT_ACTION') {
        runPortTask(msg.requestId, 'TEXT_ERROR', async (signal) => {
          if (typeof msg.text !== 'string' || !msg.text.trim()) {
            safePostMessage(port, { type: 'TEXT_DONE', requestId: msg.requestId });
            return;
          }
          if (msg.text.length > MAX_ITEM_CHARS) {
            throw new SafeUserError(t('error.page.tooLarge'));
          }
          const mode: TextActionMode =
            typeof msg.mode === 'string' &&
            (TEXT_ACTION_MODES as readonly string[]).includes(msg.mode)
              ? msg.mode
              : 'translate';
          const targetLang = validateTargetLang(msg.targetLang);

          const settings = await loadSettingsWithSecrets();
          if (senderHost && getSitePolicy(settings, senderHost) === 'never') {
            throw new SafeUserError(t('error.cancelled'));
          }
          const engine = resolveEngine(settings);

          if (mode === 'translate' && engine.kind === 'free') {
            const [translated] =
              engine.engine === 'chrome'
                ? await translateWithChromeAi([msg.text], targetLang, signal)
                : await freeEngines.translateTexts(engine.engine, [msg.text], targetLang, signal);
            if (translated) {
              safePostMessage(port, {
                type: 'TEXT_DELTA',
                requestId: msg.requestId,
                delta: translated,
              });
            }
            if (!signal.aborted) {
              safePostMessage(port, {
                type: 'TEXT_DONE',
                requestId: msg.requestId,
                engineLabel: getEngineLabel(engine),
              });
            }
            return;
          }

          const llmProfile = engine.kind === 'llm' ? engine.profile : resolveLlmProfile(settings);
          if (!llmProfile) {
            throw new SafeUserError(t('error.noLlm'));
          }

          const release = await auxiliaryLlmSemaphore.acquire(2, signal);
          try {
            const messages = buildTextActionMessages({
              mode,
              text: msg.text,
              context: msg.context,
              pageTitle: msg.pageTitle,
              targetLang,
              glossary: settings.glossary,
            });
            const llmLabel = `${llmProfile.name} · ${llmProfile.model}`;

            await streamChatCompletion({
              profile: llmProfile,
              messages,
              temperature: mode === 'explain' ? 0.3 : 0.2,
              signal,
              onUsage(u) {
                globalUsageStore.record({
                  ...u,
                  requests: 1,
                  engineLabel: llmLabel,
                  isFreeEngine: false,
                });
              },
              onDelta(delta) {
                safePostMessage(port, {
                  type: 'TEXT_DELTA',
                  requestId: msg.requestId,
                  delta,
                });
              },
            });

            if (!signal.aborted) {
              safePostMessage(port, {
                type: 'TEXT_DONE',
                requestId: msg.requestId,
                engineLabel: llmLabel,
              });
            }
          } finally {
            release();
          }
        });
      }
    });
  });

  chrome.runtime.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
    const msg = rawMessage as BackgroundRequest;
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'OPEN_OPTIONS') {
      if (sender.id !== chrome.runtime.id) return false;
      const tabId = sender.tab?.id ?? 0;
      const now = Date.now();
      if (tabId && now - (lastOpenOptionsByTab.get(tabId) ?? 0) < 2000) {
        sendResponse({ ok: false });
        return false;
      }
      if (tabId) lastOpenOptionsByTab.set(tabId, now);
      chrome.runtime.openOptionsPage();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'GET_SETTINGS') {
      if (sender.id !== chrome.runtime.id) return false;
      loadSettingsWithSecrets()
        .then((full) => sendResponse(sanitizeSettingsForPage(full)))
        .catch(() => getSettings().then((s) => sendResponse(sanitizeSettingsForPage(s))));
      return true;
    }

    if (msg.type === 'PATCH_SETTINGS') {
      if (sender.id !== chrome.runtime.id) return false;
      applyPageSettingsPatch(msg.patch ?? {}, sender.url)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (msg.type === 'VIDEO_CACHE_GET') {
      if (sender.id !== chrome.runtime.id || (sender.tab && !isSubtitleVideoSender(sender.url))) {
        sendResponse(null);
        return false;
      }
      readVideoSubtitleCache(msg.key)
        .then((entry) => sendResponse(entry))
        .catch(() => sendResponse(null));
      return true;
    }

    if (msg.type === 'VIDEO_CACHE_PUT') {
      if (sender.id !== chrome.runtime.id || (sender.tab && !isSubtitleVideoSender(sender.url))) {
        sendResponse({ ok: false });
        return false;
      }
      writeVideoSubtitleCache(msg.key, msg.entry)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (OPTIONS_ONLY_REQUESTS.has(msg.type) && !isOptionsPageSender(sender)) {
      sendResponse({ ok: false, error: t('error.unauthorized') });
      return false;
    }

    if (EXTENSION_PAGE_REQUESTS.has(msg.type) && !isExtensionPageSender(sender)) {
      sendResponse({ ok: false, error: t('error.unauthorized') });
      return false;
    }

    if (msg.type === 'GET_GLOBAL_USAGE') {
      globalUsageStore.get().then((usage) => sendResponse(usage));
      return true;
    }

    if (msg.type === 'RESET_GLOBAL_USAGE') {
      globalUsageStore.reset().then((usage) => sendResponse(usage));
      return true;
    }

    if (msg.type === 'CLEAR_TRANSLATION_CACHE') {
      Promise.all([
        translationRouter.clearCache(),
        chrome.storage.local.remove(VIDEO_SUBTITLE_CACHE_KEY).catch(() => {}),
      ])
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (msg.type === 'LOAD_FULL_SETTINGS') {
      loadSettingsWithSecrets()
        .then((full) => sendResponse(full))
        .catch(() => getSettings().then((s) => sendResponse(s)));
      return true;
    }

    if (msg.type === 'SAVE_FULL_SETTINGS') {
      saveFullSettingsFromOptions(msg.settings)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (msg.type === 'TEST_CONNECTION') {
      loadSecrets()
        .then((secrets) => testProviderConnection(hydrateProfileForRequest(msg.profile, secrets)))
        .then((result) => sendResponse(result))
        .catch((err) =>
          sendResponse({
            ok: false,
            latencyMs: 0,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    if (msg.type === 'FETCH_MODELS') {
      loadSecrets()
        .then((secrets) => fetchProviderModels(hydrateProfileForRequest(msg.profile, secrets)))
        .then((result) => sendResponse(result))
        .catch((err) =>
          sendResponse({
            ok: false,
            models: [],
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    return false;
  });

  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-translate') return;
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) return;

    const tabUrl = activeTab.url || activeTab.pendingUrl;
    if (isPdfUrl(tabUrl)) {
      chrome.tabs.create({ url: buildPdfViewerUrl(tabUrl) });
      return;
    }

    chrome.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_TRANSLATE' }).catch(() => {});
  });
});
