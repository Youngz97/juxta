# Juxta 随心译：免构建安装

当前版本是早期预览版 v0.1.0，尚未上架 Chrome Web Store。此安装方式不需要 Node.js 或 npm，但需要手动开启开发者模式；更新也需要手动操作。

## 安装步骤

1. 打开 [GitHub Releases](https://github.com/duanqy1995/juxta/releases/latest)，在 Assets 中下载 `juxta-0.1.0-chrome.zip`。不要选择 GitHub 自动生成的 `Source code` 压缩包。
2. 将 ZIP 解压到一个长期保留的位置，例如 `Documents/Juxta`。不要删除或移动此目录，否则扩展将无法正常加载。
3. 在电脑 Chrome 地址栏打开 `chrome://extensions`，开启右上角「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择解压后直接包含 `manifest.json` 的目录。
5. 在 Chrome 扩展菜单中找到 Juxta，按需固定到工具栏。

## 第一次使用

- 网页：打开一篇外语文章，刷新页面，点击 Juxta 的翻译按钮；macOS 可用 `Option + S`，其他系统可用 `Alt + S`。
- 默认内置免费机翻，无需注册 Juxta 账号或填写 API Key。第三方服务的可用性受网络和服务方限制。
- 模型：可在设置中添加自己的 LLM API Key 或本地 Ollama 接口；外部 API 可能按用量收费。本地服务需要自行安装和启动。
- PDF：在 Juxta 的 PDF 阅读入口选择文件。扫描件、复杂排版及特殊网站的效果可能不同，请按实际体验反馈。
- 字幕：在支持的视频页面开启播放器字幕。扩展依赖网站提供的字幕内容，不能凭空生成缺失的音轨转写。

## 数据与权限

Juxta 无自建翻译后端、无遥测。使用在线翻译时，待翻译文本和相关上下文会直接发送给你选择的翻译或模型服务商；本地 PDF 解析不代表在线翻译时文本也留在本地。API Key 仅应填入扩展设置，不要发到评论、截图或 Issue 中。

扩展为在网页上翻译而请求 HTTP/HTTPS 站点访问权限。请阅读仓库中的 [隐私政策](https://github.com/duanqy1995/juxta/blob/main/PRIVACY.md) 和 [安全说明](https://github.com/duanqy1995/juxta/blob/main/SECURITY.md)，并按自己的需要设置站点访问。

## 更新、卸载和反馈

更新：下载新版 ZIP，解压并替换原安装目录中的内容，然后在 `chrome://extensions` 点击 Juxta 卡片的刷新按钮。请保留原目录路径；不要通过删除扩展来更新，以免丢失设置。

卸载：在扩展管理页点击「移除」。卸载会清除扩展的本地数据，请先备份需要保留的配置。

反馈：前往 [GitHub Issues](https://github.com/duanqy1995/juxta/issues)，说明浏览器版本、网页/PDF/字幕场景、所用翻译服务及复现步骤。提交材料前移除 API Key、私人文件和敏感文本。
