# UncleChao Translate（超叔翻译）

使用自己配置的 OpenAI 兼容模型服务，在 Chrome 上翻译选中文字和整页正文。整页译文显示在对应原文旁，支持双语、仅原文和仅译文。

## 使用

1. 打开扩展的「设置」，选择模型服务，填写模型和该服务所需的 API Key。
2. 确认设置页列出的接收地址与数据用途，勾选同意，点击「保存更改」，并授权该模型域名。
3. 在要翻译的网页上，打开扩展弹窗，点击「翻译此页」，或使用快捷键 `Alt+T`。整页模式会按滚动和动态内容增量翻译，点击「停止整页翻译」可关闭。
4. 默认逐站启用划词：在弹窗点击「在此网站启用划词」，在授权页确认。也可以在设置的「阅读偏好」中选择「在所有网站启用」，向 Chrome 一次性授权；已打开的网页可能需要刷新。选中文字后点击页面上的「翻译」按钮。逐站模式可在弹窗停用本站；所有网站模式可在设置中切回逐站启用。

首版需要 Chrome 111 或更新版本，支持网页顶层正文。Chrome 内置页面、Chrome 商店、文件 URL 和 iframe 内部的正文不在处理范围内。

## 模型服务

内置小米 MiMo、智谱、DeepSeek、OpenAI、Kimi 和本机 Ollama，也可以填写自定义的 OpenAI 兼容 HTTPS 地址。HTTP 仅支持回环地址的 Ollama 11434 端口，且不发送 Key。更换服务地址后，需要重新确认数据用途。扩展不自带云端 API Key，调用费用由用户关联的模型服务决定。

[隐私政策](public/privacy.html)可以直接部署为 Chrome Web Store 后台使用的公开 HTTPS 页面。扩展设置里包含同一份政策。

## 开发与打包

```bash
pnpm install
pnpm compile
pnpm dev
pnpm zip
```

在 `chrome://extensions` 开启开发者模式，加载 `.output/chrome-mv3` 验证生产构建。用于上架的 ZIP 在 `.output/`，其根目录包含 `manifest.json`。
