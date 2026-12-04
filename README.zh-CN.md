<div align="center">

<img src="./public/icon/128.png" alt="Juxta 图标" width="72" height="72" />

# Juxta · 随心译

**开源的 BYOK（自带 API Key）网页 / YouTube 与 Netflix 双语字幕 / 原位双语 PDF 浏览器扩展。**

[English](./README.md) · [简体中文](./README.zh-CN.md) · [隐私政策](./PRIVACY.md) · [安全说明](./SECURITY.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Chrome Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](#本地构建与安装到-chrome)
[![零遥测](https://img.shields.io/badge/%E9%9A%90%E7%A7%81-%E9%9B%B6%E8%B4%A6%E5%8F%B7%E9%9B%B6%E9%81%A5%E6%B5%8B-16a34a)](#隐私与安全)
[![免费机翻 + 全能 BYOK](https://img.shields.io/badge/%E5%BC%95%E6%93%8E-%E5%85%8D%E8%B4%B9%E6%9C%BA%E7%BF%BB%20%2B%20BYOK%20%E5%A4%A7%E6%A8%A1%E5%9E%8B-6366f1)](#全能-byok-与企业自定义-api-网关)

**没有账号、没有额度、没有付费墙、零遥测上报。**
不填 API Key 即可开箱使用免费机器翻译（默认微软）；填入自己的 Key 后，支持 **OpenRouter、DeepSeek、OpenAI、Anthropic Claude、Google Gemini、本地 Ollama 免 Key、Azure OpenAI 以及任意公司自定义 API 网关**，所有大模型能力全部开放。

<br />

<img src="./docs/assets/demo-webpage.gif" alt="Juxta 随心译网页双语流式对照、行内代码保留与划词 AI 语境解释演示" width="880" />

<sub>一键网页流式双语对照 · 完整保留行内 <code>code</code> 与代码块 · 双语/纯译秒切 · 划词 AI 语境解释</sub>

</div>

---

## 核心能力

### 1. 网页双语对照与日常阅读三件套
- **精准正文提取**：只翻正文，跳过导航栏、按钮、代码块、富文本编辑器与 React/Vue 托管容器陷阱。
- **视口优先流式翻译**：优先翻译当前屏幕，长段落按句并行翻译，完整保留行内 `<code>`、`<kbd>`、数学公式与可点击链接。
- **上下文与术语表**：翻译时自动携带页面标题、前文语境与自定义术语表，保证专业术语前后一致。
- **本地持久缓存**：译文缓存在本地 IndexedDB，二次打开同一页面 `< 100 ms` 瞬时呈现。
- **日常阅读三件套**：选中任意文字立即划词翻译并支持结合语境的 AI 深度解释；按住 `Alt`（macOS `⌥`）悬停在段落上单段切换译文；在任意输入框内连按三下空格原位翻译草稿（支持一键撤回）。
- **按站点策略**：支持单站一键「总是翻译 / 永不翻译」，自由切换「双语对照 / 译文替换」模式。

---

### 2. YouTube & Netflix 双语字幕

<p align="center">
  <img src="./docs/assets/demo-subtitles.gif" alt="Juxta 随心译 YouTube 与 Netflix 双语字幕及可搜索双语侧栏演示" width="880" />
</p>

- **零额外字幕请求**：直接只读复用播放器自身加载的字幕载荷（YouTube `json3`/`srv3`、Netflix `NFLX-TT` TTML/DFXP 与 WebVTT；首包 96 字节探针瞬时放行音视频分片，零干扰 Widevine DRM 播放）。
- **智能按句重组与帧级对齐**：YouTube 自动字幕支持规则重组 + 大模型窗口化断句；Netflix 原生支持 `ttp:tickRate` 高精度时间轴、日剧/番剧 `tts:ruby` 振假名剥离与同时刻对白合并。
- **原生人工字幕优先**：视频自带目标语言官方人工字幕时直接显示，零 Token 消耗。
- **播放头中心调度**：当前句最先翻译，后台预取限流（前 24 句窗口）避免长视频/电影烧光额度，拖动进度条瞬间重排。
- **全形态兼容**：支持 YouTube 常规播放页、Shorts、`youtube-nocookie.com`、按需开启的第三方 `/embed/*` iframe，以及 Netflix `/watch/*`（通过 Cadmium `seek(ms)` 安全点击跳转不触发播放器报错、连续追剧自动切集、`.player-timedtext` 实时兜底），配备可搜索双语侧栏与 SRT 导出。

---

### 3. 原位双语 PDF 阅读器

<p align="center">
  <img src="./docs/assets/demo-pdf.gif" alt="Juxta 随心译原位双语 PDF 阅读器保留图表与数学公式并支持双页/纯译/单栏切换演示" width="880" />
</p>

- **像素级同步双页 / 纯译文页 / 单栏精读**：高清原版底图原样保留图表、表格与数学公式，正文段落原位自适应中文覆盖。
- **跨页句子自动衔接**：跨页断词与跨多页长句自动合并翻译，导出不再被页边界截断。
- **一键导出**：支持双语 / 纯译文 Markdown 导出，以及按当前视图打印 / 另存为 PDF。
- **低内存与登录态支持**：百页论文离屏 Canvas 自动回收显存；远程 PDF 默认无 Cookie 拉取，仅在未重定向同源 401/403 时携带登录态重试一次以兼容学术/内网论文，本地 PDF 拖入即读且纯本地解析。

---

## 全能 BYOK 与企业自定义 API 网关

<p align="center">
  <img src="./docs/assets/demo-byok.gif" alt="Juxta 随心译免费机翻、本地 Ollama 免 Key 与企业自定义 API 网关配置演示" width="880" />
</p>

开箱内置免费机器翻译，并在扩展「设置」页中原生兼容几乎所有主流大模型协议与公司内部网关（在弹窗与 PDF 工具栏中也随时支持在免费机翻与大模型之间一键切换）：

| 服务商 / 协议 | 协议格式 | 是否需要 Key | 说明 |
|---|---|---|---|
| **OpenRouter** | `openai` | 是 | 自动附带 `HTTP-Referer` / `X-Title`，支持一键拉取 400+ 模型列表 |
| **DeepSeek / OpenAI / 兼容接口** | `openai` | 是 | 支持推理模型、自定义单价、Azure `?api-version=...` |
| **Anthropic Claude** | `anthropic` | 是 | 原生 `/v1/messages` + `x-api-key` + `anthropic-version` 流式解析 |
| **Google Gemini** | `gemini` | 是 | 原生 `streamGenerateContent?alt=sse` + `x-goog-api-key` |
| **Ollama / LM Studio** | `openai` | **否** | 选择「免鉴权」即可直接连接本地模型 |
| **公司自定义网关** | 任意 | 灵活 | 支持自定义鉴权头、附加 Headers、`extraBody`、原样端点（`exactEndpoint`） |
| **内置免费机翻** | — | **否** | 微软免费机翻（默认）、谷歌免费机翻、Chrome 内置离线翻译（严格不出网） |

### 团队分享脱敏网关模板（零密钥）

团队管理员可在「设置 → 高级配置」中导出脱敏 JSON 模板（**强制剥离 `apiKey` 与敏感自定义鉴权头**），或通过 `options.html#import=<base64url>` 快捷导入链接分享，同事一键导入后只需填入个人 Token 即可使用：

```json
{
  "schema": "juxta-provider-v1",
  "profiles": [
    {
      "name": "公司自建 LLM 网关",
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

## 隐私与安全

- **零自建后端、零埋点**：所有翻译请求直接从浏览器发往你配置的接口地址。
- **域名绑定与密钥物理隔离**：`chrome.storage.local` 锁定为 `TRUSTED_CONTEXTS`，API Key 存储在扩展源独立 IndexedDB（`juxta-secrets-v1`）并与接口域名强绑定——普通网页脚本无法读取，修改接口域名会自动清空原密钥防止误发。
- **最小权限原则**：仅申请 `storage`、`activeTab`、`offscreen` 与 `http(s)://*/*`，无 `tabs` / `cookies` 等多余权限。

详见 [PRIVACY.md](./PRIVACY.md) 与 [SECURITY.md](./SECURITY.md)。

---

## 下载即用：免构建安装

从 [v0.1.0 发布页](https://github.com/duanqy1995/juxta/releases/tag/v0.1.0) 下载 **juxta-0.1.0-chrome.zip** 并解压，在 `chrome://extensions` 开启「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。无需安装 Node.js 或执行构建命令。

当前为早期版本，尚未上架 Chrome Web Store，需要手动更新。详见[安装、首次使用与更新说明](./docs/INSTALL.zh-CN.md)。发布页同时提供 SHA-256 校验文件。

## 本地构建与安装到 Chrome

```bash
npm install
npm run build
```

1. 在 Chrome 中访问 `chrome://extensions`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择 `dist/juxta` 目录
4. 安装即可用免费机翻；如需大模型翻译，点击图标进入「设置」，填入你的 OpenRouter / DeepSeek / OpenAI / Claude / Gemini / Ollama 或企业网关配置并点击「测试连接」。

## 开发与测试命令

```bash
npm run dev        # 本地开发热更新（输出到 dist/juxta-dev）
npm run typecheck  # TypeScript 类型检查
npm test           # 运行全部单元测试
npm run build      # 生产构建（输出到 dist/juxta）
npm run zip        # 打包 Chrome Web Store 上传压缩包
```

## 基准测试与贡献指南

- 网页与 YouTube 自动化跑分说明：[bench/README.md](./bench/README.md)
- 贡献指南与 PR 检查清单：[CONTRIBUTING.md](./CONTRIBUTING.md)

## 开源协议

[MIT](./LICENSE)
