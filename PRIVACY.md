# Privacy Policy / 隐私政策 — Juxta · 随心译

*Last updated: 2026-12-03*

---

## English

### 1. Summary

**Juxta** is an open-source, Bring-Your-Own-Key (BYOK) bilingual translation Chrome extension. **We do not operate any backend server, we do not require an account, and we do not collect, track, sell, or share any personal data or browsing history.**

### 2. Data Stored Locally on Your Device

All settings, caches, and credentials stay strictly inside your browser:

- **Preferences & Profiles (`chrome.storage.local`, restricted to `TRUSTED_CONTEXTS`)**: Target language, display mode, theme, glossary entries, per-site rules, provider endpoints/model names (with API keys stripped), and local usage counters.
- **API Keys (`juxta-secrets-v1` IndexedDB in extension origin)**: Stored separately in the extension origin and logically bound to each endpoint's origin so webpage content scripts cannot read your API keys and changing an endpoint domain automatically invalidates the previous key. API keys are never synced to third-party servers and are automatically stripped when exporting provider templates.
- **Translation Caches (`juxta-translation-cache` IndexedDB & video subtitle cache)**: Stored locally to make revisiting pages or videos instantaneous. You can clear all caches at any time from the Options page.

### 3. External Network Requests (Direct Client-to-Provider Only)

Juxta **only** sends text when you actively trigger translation (webpage translation, selection/hover/input translation, YouTube & Netflix bilingual subtitles, or PDF reader translation) or click **Test Connection / Fetch Models** in Options:

- **Your Configured LLM Provider / Gateway (BYOK)**: Text to translate (plus optional page title, brief preceding context, and glossary terms) is sent directly from the extension Service Worker to the exact endpoint you configured (e.g., OpenRouter, DeepSeek, OpenAI, Anthropic, Google Gemini, Azure OpenAI, local Ollama, or your organization's custom gateway). Their respective privacy policies govern how they process API requests.
- **Built-in Free Machine Translation (Optional, when no API key is configured or Free mode is selected)**:
  - **Microsoft Translator** (`edge.microsoft.com`), or
  - **Google Translate** (`translate.googleapis.com`, with fallback to `clients5.google.com` if rate-limited), or
  - **Chrome Built-in On-Device Translator API** (experimental): runs **100% locally** inside Chrome with zero network transmission for translation.
- **PDF Reader**: When you open a remote PDF URL in the Juxta PDF Viewer, the extension validates the URL against SSRF rules first and fetches it without cookies (`credentials: 'omit'`, `referrerPolicy: 'no-referrer'`), then re-validates the final `response.url` before reading any bytes; only if a direct, non-redirected same-origin request returns `401` or `403`, it retries once with your browser session cookies (`credentials: 'include'`, `redirect: 'error'`) so authenticated academic/intranet PDFs can load. Local PDFs opened via drag-and-drop or the file picker are parsed 100% locally in memory and never uploaded.
- **Video Subtitles (YouTube & Netflix)**: Juxta passively reads caption payloads already loaded by the player (zero extra subtitle requests) and translates them using your selected engine.

### 4. Permissions Explanation

- `storage`: Persist your local settings, glossary, site policies, and usage counters.
- `activeTab`: Identify the active tab's URL/state when you open the extension popup or open a PDF tab in the Juxta PDF viewer.
- `offscreen`: Run Chrome's built-in on-device Translator API in an isolated offscreen document when you choose the offline engine.
- `host_permissions` (`http://*/*`, `https://*/*`): Required to render bilingual translations on any webpage you visit, support arbitrary user-configured LLM endpoints/gateways (BYOK), and load user-selected remote PDFs in the built-in PDF viewer.

### 5. Analytics, Telemetry & Third-Party Ads

**None.** Juxta contains zero analytics SDKs, zero crash-reporting beacons, zero advertising scripts, and zero remote code loading.

### 6. Data Deletion & User Control

You have full control over your local data:
- Delete individual API keys or provider profiles in **Options**.
- Clear all translation caches and reset usage counters in **Options**.
- Uninstalling the extension removes all extension-local storage and IndexedDB databases immediately.

### 7. Contact

For privacy questions or security reports, please open an issue on the project's GitHub repository or follow [SECURITY.md](./SECURITY.md).

---

## 简体中文

### 1. 核心承诺

**Juxta · 随心译**是一款开源的 BYOK（自带 API Key）双语阅读浏览器扩展。**本项目不部署任何自建后端服务器，不要求注册登录，也不收集、追踪、出售或向任何第三方上报您的个人数据或浏览记录。**

### 2. 存储在本地浏览器中的数据

所有设置、缓存与密钥均仅保存在您本机浏览器内：

- **偏好设置与模型配置（`chrome.storage.local`，锁定 `TRUSTED_CONTEXTS`）**：目标语言、双语样式、术语表、站点规则、模型端点与模型名（不含明文 Key）、本地用量统计。
- **API Key（扩展源独立 IndexedDB `juxta-secrets-v1`）**：与普通网页脚本完全物理隔离，且每个密钥与保存时的接口域名（Origin）强绑定；导出网关配置模板时自动脱敏，永不导出 Key。
- **译文缓存（`juxta-translation-cache` IndexedDB 与视频字幕缓存）**：仅用于二次打开页面/视频时瞬时呈现译文，可随时在设置页一键清空。

### 3. 对外网络请求说明（仅在用户主动触发时直连）

Juxta **仅在**您触发翻译（整页翻译、划词/悬停/输入框翻译、YouTube 与 Netflix 双语字幕、PDF 翻译）或在设置页点击「测试连接 / 拉取模型列表」时发起网络请求：

- **您自行配置的 LLM 服务商 / 企业网关（BYOK）**：待翻译正文（以及可选页面标题、前文语境与术语表）由扩展后台直接发送到您填写的接口地址（如 OpenRouter、DeepSeek、OpenAI、Anthropic、Google Gemini、Azure OpenAI、本地 Ollama 或公司自建网关），数据处理受对应服务商或企业隐私条款约束。
- **内置免费机翻（可选，未填 Key 或手动切换免费模式时）**：
  - **微软免费机翻**（`edge.microsoft.com`）；
  - **谷歌免费机翻**（`translate.googleapis.com`，遇限流时兜底 `clients5.google.com`）；
  - **Chrome 内置离线翻译（实验性）**：完全在本地端侧运行，翻译过程**零出网**。
- **PDF 阅读器**：打开在线 PDF 链接时先做 SSRF 地址校验，再以无 Cookie 模式（`credentials: 'omit'`、`referrerPolicy: 'no-referrer'`）拉取，并在读取任何字节前复验最终落点 `response.url`；仅当未发生重定向且原站同源返回 `401`/`403`（如学术或内网登录后可见的论文）时，才携带浏览器登录态重试一次（`credentials: 'include'` 并设置 `redirect: 'error'`）。通过拖拽或文件选择打开的本地 PDF 纯在本地内存解析，不上传任何服务器。
- **视频双语字幕（YouTube 与 Netflix）**：直接只读复用播放器自身已加载的字幕数据（零额外字幕请求），仅将文本送往您选定的翻译引擎。

### 4. 权限用途说明

- `storage`：保存本地偏好设置、术语表、按站点规则和用量记录。
- `activeTab`：打开弹窗或点击在双语 PDF 阅读器中打开当前标签时，获取当前标签页状态。
- `offscreen`：启用 Chrome 内置离线翻译时，在独立 offscreen 文档中调用浏览器端侧 Translator API。
- `host_permissions`（`http://*/*`、`https://*/*`）：用于在任意网页上渲染双语译文、允许直连用户自行配置的任意 LLM/企业网关地址，以及在双语 PDF 阅读器中加载用户指定的在线 PDF。

### 5. 埋点、遥测与广告

**完全没有。** 扩展不包含任何统计埋点、错误上报服务、广告脚本或远程动态代码加载。

### 6. 数据清理与控制权

- 您可随时在「设置」页删除任意 API Key、清空全部译文缓存或重置用量统计。
- 卸载本扩展会立即清除浏览器内所有扩展本地数据与 IndexedDB 数据库。
