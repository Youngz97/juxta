# Privacy Policy / 隐私政策 — Juxta · 随心译

*Last updated: 2026-12-04*

---

## English

### 1. Summary

**Juxta** is an open-source, Bring-Your-Own-Key (BYOK) bilingual translation Chrome extension. **The project does not operate a backend server, require a Juxta account, sell user data, or collect analytics or browsing-history logs.** The extension processes the content you translate and, when an online engine is selected, sends that content directly to that translation provider. Content may include personal information or communications if they appear in the text being translated.

### 2. Data Stored Locally on Your Device

Settings, caches, and saved credentials are stored inside your browser. Online translation sends the necessary text and authentication information as described below:

- **Preferences & Profiles (`chrome.storage.local`, restricted to `TRUSTED_CONTEXTS`)**: Target language, display mode, theme, glossary entries, per-site rules, provider endpoints/model names (with API keys stripped), and local usage counters.
- **API Keys (`juxta-secrets-v1` IndexedDB in extension origin)**: Stored separately in the extension origin and logically bound to each endpoint's origin so webpage content scripts cannot read your API keys and changing an endpoint domain automatically invalidates the previous key. Keys are not synced to a Juxta server and are automatically stripped when exporting provider templates. When you make a provider request, the configured key or other authentication header is sent to that provider to authenticate the request.
- **Translation Caches (`juxta-translation-cache` IndexedDB & video subtitle cache)**: Stored locally to make revisiting pages or videos instantaneous. You can clear all caches at any time from the Options page.
- **Page context and local activity**: Juxta reads the current page URL/hostname and, when needed for translation context, its title. Saved site rules contain hostnames; subtitle caches contain video identifiers and cache-update timestamps. Keyboard shortcuts, text selection, pointer position, scrolling, and video playback state are processed locally to trigger and position translation features. Local usage counters record request/token totals, cache hits, and estimated API costs. These are not sent to a Juxta analytics service, and Juxta does not maintain a general chronological browsing-history log.

### 3. External Network Requests (Direct Client-to-Provider Only)

Juxta makes provider requests for translation and related explanations, or when you click **Test Connection / Fetch Models** in Options. Translation can start from a user action, from a saved **Always translate** site rule, or automatically for supported videos while bilingual subtitles are enabled. **Bilingual subtitles are enabled by default** and can be disabled in the extension settings or video controls. The default online translation engine is Microsoft Translator; you can choose a different engine in settings.

- **Your Configured LLM Provider / Gateway (BYOK)**: Text to translate (plus optional page title, brief preceding context, and glossary terms) is sent directly from the extension Service Worker to the exact endpoint you configured (e.g., OpenRouter, DeepSeek, OpenAI, Anthropic, Google Gemini, Azure OpenAI, local Ollama, or your organization's custom gateway). Their respective privacy policies govern how they process API requests.
- **Built-in Free Machine Translation (Optional, when no API key is configured or Free mode is selected)**:
  - **Microsoft Translator** (`edge.microsoft.com`), or
  - **Google Translate** (`translate.googleapis.com`, with fallback to `clients5.google.com` if rate-limited), or
  - **Chrome Built-in On-Device Translator API** (experimental): runs **100% locally** inside Chrome with zero network transmission for translation.
- **PDF Reader**: When you open a remote PDF URL in the Juxta PDF Viewer, the extension validates the URL against SSRF rules first and fetches it without cookies (`credentials: 'omit'`, `referrerPolicy: 'no-referrer'`), then re-validates the final `response.url` before reading any bytes; only if a direct, non-redirected same-origin request returns `401` or `403`, it retries once with your browser session cookies (`credentials: 'include'`, `redirect: 'error'`) so authenticated academic/intranet PDFs can load. Local PDFs opened via drag-and-drop or the file picker are parsed locally in memory; the PDF file itself is not uploaded. Extracted text is sent to your selected online translation provider when translated, just like webpage text.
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

### 8. Limited Use

Juxta uses the data it handles only to provide its disclosed translation and bilingual reading features. It does not sell that data or use it for advertising, creditworthiness, or lending decisions. Juxta's use and transfer of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

---

## 简体中文

### 1. 核心承诺

**Juxta · 随心译**是一款开源的 BYOK（自带 API Key）双语阅读浏览器扩展。**本项目不部署自建后端，不要求注册 Juxta 账号，不出售用户数据，也不收集统计埋点或浏览历史日志。** 扩展会处理待翻译内容；选择在线引擎时，内容会直接发送给相应翻译服务商。如果原文中包含个人信息或通信内容，这些内容也可能被一并处理。

### 2. 存储在本地浏览器中的数据

设置、缓存与保存的凭据存储在本机浏览器内。在线翻译会发送必要的文本和鉴权信息，具体见下文：

- **偏好设置与模型配置（`chrome.storage.local`，锁定 `TRUSTED_CONTEXTS`）**：目标语言、双语样式、术语表、站点规则、模型端点与模型名（不含明文 Key）、本地用量统计。
- **API Key（扩展源独立 IndexedDB `juxta-secrets-v1`）**：与普通网页脚本隔离，且每个密钥与保存时的接口域名（Origin）绑定；导出网关配置模板时自动脱敏，不导出 Key。密钥不会同步到 Juxta 服务器，但调用服务商接口时，会将相应密钥或自定义鉴权头发送给该服务商，用于请求鉴权。
- **译文缓存（`juxta-translation-cache` IndexedDB 与视频字幕缓存）**：仅用于二次打开页面/视频时瞬时呈现译文，可随时在设置页一键清空。
- **页面语境与本地交互**：读取当前网页 URL/域名，以及翻译语境需要的页面标题。网站规则保存域名，字幕缓存保存视频标识和缓存更新时间。快捷键、文本选择、指针位置、滚动和视频播放状态在本地用于触发和定位翻译功能；本地用量计数包含请求数、Token 数、缓存命中数及 API 费用估算。这些信息不会发送给 Juxta 统计服务，也不会形成通用的按时间排列的浏览历史日志。

### 3. 对外网络请求说明

Juxta 会为翻译和相关语境解释，以及设置页的「测试连接 / 拉取模型列表」发起服务商请求。翻译可能由手动操作触发，也可能由已保存的「总是翻译」网站规则触发；支持的视频在双语字幕开启时会自动翻译。**双语字幕默认开启**，可以在扩展设置或视频控件中关闭。默认在线翻译引擎为微软，您可以在设置中选择其他引擎。

- **您自行配置的 LLM 服务商 / 企业网关（BYOK）**：待翻译正文（以及可选页面标题、前文语境与术语表）由扩展后台直接发送到您填写的接口地址（如 OpenRouter、DeepSeek、OpenAI、Anthropic、Google Gemini、Azure OpenAI、本地 Ollama 或公司自建网关），数据处理受对应服务商或企业隐私条款约束。
- **内置免费机翻（可选，未填 Key 或手动切换免费模式时）**：
  - **微软免费机翻**（`edge.microsoft.com`）；
  - **谷歌免费机翻**（`translate.googleapis.com`，遇限流时兜底 `clients5.google.com`）；
  - **Chrome 内置离线翻译（实验性）**：完全在本地端侧运行，翻译过程**零出网**。
- **PDF 阅读器**：打开在线 PDF 链接时先做 SSRF 地址校验，再以无 Cookie 模式（`credentials: 'omit'`、`referrerPolicy: 'no-referrer'`）拉取，并在读取任何字节前复验最终落点 `response.url`；仅当未发生重定向且原站同源返回 `401`/`403`（如学术或内网登录后可见的论文）时，才携带浏览器登录态重试一次（`credentials: 'include'` 并设置 `redirect: 'error'`）。通过拖拽或文件选择打开的本地 PDF 在本机内存解析，不上传 PDF 文件本身；翻译时，提取出的文本与网页文本一样，会发送给所选在线翻译服务商。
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

### 7. 联系方式

如有隐私问题或安全报告，请通过项目 GitHub 仓库或 [SECURITY.md](./SECURITY.md) 中的方式联系。

### 8. 有限使用

Juxta 仅将所处理的数据用于已披露的翻译和双语阅读功能，不出售数据，不将其用于广告、信用评估或贷款决策。Juxta 对从 Google API 接收的信息的使用和转移将遵守 Chrome 应用商店用户数据政策，包括有限使用要求。
