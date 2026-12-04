<div align="center">

<img src="./public/icon/128.png" alt="Juxta Icon" width="72" height="72" />

# Juxta · 随心译

**Open-source BYOK bilingual translator & reader Chrome extension for Web Pages, YouTube & Netflix Subtitles, and PDFs.**

[English](./README.md) · [简体中文](./README.zh-CN.md) · [Privacy Policy](./PRIVACY.md) · [Security](./SECURITY.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Chrome Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](#build--install-locally)
[![Zero Telemetry](https://img.shields.io/badge/Privacy-Zero%20Telemetry-16a34a)](#privacy--security)
[![BYOK + Free Translation](https://img.shields.io/badge/Engines-Free%20Translate%20%2B%20BYOK%20LLMs-6366f1)](#universal-byok--custom-enterprise-gateways)

*No account. No subscription. No paywall. Zero telemetry.*
Works out of the box with free machine translation, and unlocks full LLM capabilities with **OpenRouter, DeepSeek, OpenAI, Anthropic Claude, Google Gemini, local Ollama, Azure OpenAI, or any custom enterprise API gateway**.

<br />

<img src="./docs/assets/demo-webpage.gif" alt="Juxta webpage bilingual streaming translation, inline code preservation, and selection AI explain demo" width="880" />

<sub>One-click bilingual streaming · Inline <code>code</code> &amp; code blocks preserved · Instant Bilingual/Replace toggle · Contextual AI explain</sub>

</div>

---

## Key Features

### 1. Webpage Bilingual Reading & Everyday Tools
- **Smart main-content extraction**: Translates body copy while skipping navigation bars, buttons, code blocks, editable fields, and framework-managed DOM traps.
- **Viewport-first streaming**: Prioritizes what you see right now, splitting long paragraphs into parallel sentence chunks and preserving inline `<code>`, `<kbd>`, math formulas, and clickable links.
- **Context & Glossary aware**: Sends page title, preceding context, and your custom glossary for consistent technical terminology.
- **Instant repeat visits**: Persistent IndexedDB cache renders previously translated pages in `< 100 ms`.
- **Everyday reading trio**: Highlight any text for instant translation & contextual AI explanation; hold `Alt` (macOS `⌥`) and hover to toggle a single paragraph; press Space 3 times inside any input field to translate your draft in place (with one-click undo).
- **Per-site policies**: One-click **Always translate** / **Never translate** per domain, plus **Bilingual** / **Replace** display modes.

---

### 2. YouTube & Netflix Bilingual Subtitles

<p align="center">
  <img src="./docs/assets/demo-subtitles.gif" alt="Juxta YouTube and Netflix bilingual subtitles and searchable transcript sidebar demo" width="880" />
</p>

- **Zero extra subtitle requests**: Passively reads caption payloads already loaded by YouTube (`json3` / `srv3`) and Netflix (`NFLX-TT` TTML/DFXP & WebVTT, with 96-byte header filtering so 4K video/audio chunks and Widevine EME are untouched).
- **Smart sentence segmentation**: Rule-based reassembly plus windowed LLM sentence boundary refinement on YouTube ASR captions when using an LLM key; tick-accurate (`ttp:tickRate`) synchronization and furigana stripping on Netflix.
- **Native human captions**: Automatically uses official human target-language tracks when available without burning tokens.
- **Playhead-centered scheduling**: Current cue translates first; bounded prefetch window (24 cues ahead) prevents burning tokens on long videos/movies; instant rescheduling on seek.
- **Full playback support**: Works on YouTube watch pages, Shorts, `youtube-nocookie.com`, opt-in `/embed/*` iframes, and Netflix `/watch/*` (with safe Cadmium `seek(ms)` transcript navigation, binge episode transitions, and `.player-timedtext` fallback), plus a searchable sidebar & SRT export.

---

### 3. In-Place Bilingual PDF Viewer

<p align="center">
  <img src="./docs/assets/demo-pdf.gif" alt="Juxta in-place bilingual PDF reader preserving figures and math formulas demo" width="880" />
</p>

- **Pixel-synced side-by-side, translation-only & reflow views**: Preserves figures, charts, tables, and display math equations untouched while overlaying fitted translations in place.
- **Cross-page sentence stitching**: Automatically merges sentences split across page boundaries (including hyphenated words and multi-page chains).
- **One-click export**: Export bilingual or translation-only Markdown, or print directly to PDF.
- **Memory-safe & authenticated**: Bidirectional offscreen Canvas recycling for 100+ page papers, uncredentialed fetch by default with automatic same-origin cookie retry on 401/403 academic/intranet PDFs, and local drag-and-drop.

---

## Universal BYOK & Custom Enterprise Gateways

<p align="center">
  <img src="./docs/assets/demo-byok.gif" alt="Juxta free machine translation, Ollama local zero-key setup, and custom enterprise API gateway options demo" width="880" />
</p>

Juxta supports built-in free translation engines out of the box plus every major LLM protocol and self-hosted/enterprise gateway directly from **Options** (and lets you switch freely between free translation and LLM profiles from the Popup or PDF toolbar at any time):

| Provider / Protocol | API Format | Key Required | Notes |
|---|---|---|---|
| **OpenRouter** | `openai` | Yes | Built-in `HTTP-Referer` & `X-Title`, one-click model fetcher (400+ models) |
| **DeepSeek / OpenAI / Compatible** | `openai` | Yes | Supports reasoning models, custom pricing, Azure `?api-version=...` |
| **Anthropic Claude** | `anthropic` | Yes | Native `/v1/messages` + `x-api-key` + `anthropic-version` SSE streaming |
| **Google Gemini** | `gemini` | Yes | Native `streamGenerateContent?alt=sse` + `x-goog-api-key` |
| **Ollama / LM Studio** | `openai` | **No** | Local models with `authMode: "none"` (no dummy key needed) |
| **Custom Enterprise Gateway** | Any | Flexible | Custom auth header (`x-api-key`, `api-key`, etc.), custom headers, `extraBody`, `exactEndpoint` |
| **Built-in Free Translation** | — | **No** | Microsoft Translator (default), Google Translate, or Chrome Built-in Offline Translator (strictly offline) |

### Sharing Enterprise Gateway Templates (Zero Secrets)

Teams can export a sanitized JSON template from **Options → Advanced** (`apiKey` and credential-bearing custom headers are always stripped) or share an `options.html#import=<base64url>` onboarding link so colleagues only paste their own token:

```json
{
  "schema": "juxta-provider-v1",
  "profiles": [
    {
      "name": "Acme Corp LLM Gateway",
      "apiFormat": "openai",
      "baseUrl": "https://llm.acme.example/v1/chat/completions",
      "exactEndpoint": true,
      "model": "gpt-4o-mini",
      "authMode": "custom-header",
      "authHeaderName": "X-Gateway-Token",
      "customHeaders": {
        "X-Tenant": "engineering"
      },
      "extraBody": {
        "reasoning_effort": "low"
      }
    }
  ]
}
```

---

## Privacy & Security

- **Zero backend, zero telemetry**: Requests go directly from your browser to the provider you configured.
- **Origin-bound isolated key vault**: `chrome.storage.local` is locked to `TRUSTED_CONTEXTS`, and API keys live in extension-origin IndexedDB (`juxta-secrets-v1`) bound to their endpoint origin—never exposed to webpage content scripts or sent to a changed domain.
- **Minimal permissions**: `storage`, `activeTab`, `offscreen`, and `http(s)://*/*` only.

See [PRIVACY.md](./PRIVACY.md) and [SECURITY.md](./SECURITY.md) for full details.

---

## Install the Prebuilt Chrome Package

Download **juxta-0.1.0-chrome.zip** from the [v0.1.0 release](https://github.com/duanqy1995/juxta/releases/tag/v0.1.0), unzip it, then open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**. Select the folder containing `manifest.json`. No Node.js or build step is required.

This early version is not yet listed in the Chrome Web Store and requires manual updates. The release includes installation instructions and a SHA-256 checksum. [中文安装说明](./docs/INSTALL.zh-CN.md).

## Build & Install Locally

```bash
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `dist/juxta`.
4. Start translating immediately with free translation engines, or open **Options** to add your OpenRouter / DeepSeek / OpenAI / Claude / Gemini / Ollama / custom gateway key.

## Development Commands

```bash
npm run dev        # WXT dev server with hot reload (dist/juxta-dev)
npm run typecheck  # TypeScript type checking
npm test           # Run Vitest unit tests
npm run build      # Production Chrome build (dist/juxta)
npm run zip        # Package Chrome Web Store .zip archive
```

## Benchmarks & Contributing

- Running webpage / YouTube benchmarks: [bench/README.md](./bench/README.md)
- Contribution workflow & PR checklist: [CONTRIBUTING.md](./CONTRIBUTING.md)

## License

[MIT](./LICENSE)
