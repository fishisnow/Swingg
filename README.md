<img src="design/Swingg.png" alt="Swingg 双翼图标" width="80" height="80">

# Swingg

面向中文创作者的 macOS 社媒工作台。从 RSS 订阅里找线索，为 X、微信公众号和小红书分别起草内容，再在稿件库审阅和提交。

项目主页在 [`site/index.html`](site/index.html)。本地服务启动后也可打开 [http://127.0.0.1:4320/site/](http://127.0.0.1:4320/site/)。

## 功能

- **选题工作台** · 打开即显示近三天的 RSS / Atom 订阅流。可以按 AI、技术、创业或自定义主题筛选，也能按订阅来源筛选；支持在近三天订阅线索中按关键词实时搜索。内置「海外」主题跟随订阅的国内／海外标签。
- **双语阅读** · 按订阅开启 Apple 本机翻译，列表在原文上方显示简体中文。标题和摘要的译文会缓存，供下次阅读。
- **AI 精选** · 手动生成，或为各主题独立开启每日精选。模型最多给出三个方向，附上读者价值和待核实问题。订阅浏览与常规排序可直接使用。
- **跨平台创作** · 从线索进入交互式创作 Agent 会话：先与用户确认方向，再加载所选平台技能起草（小红书会加载 `xhs-note-creator` / `xhs-note` 并用 `render_creation_cards` 生成图卡）。候选稿经 `propose_platform_draft` 质检后在对话里预览，点击确认才写入稿件库。稿件库里的任意可编辑稿件也可通过「与 Agent 修改」打开创作对话。也可以自由创作或手写稿件；向平台提交须经人工确认。
- **联网搜索与追踪** · 可在「设置 → 工具连接」批量配置多个 Tavily API Key，供创作 Agent 的 `tavily_search` 自动轮换和故障切换。创作 Agent 还内置 `web_fetch`，可按链接读取 HTTP(S) 网页原文并转换为 Markdown，返回内容标记为外部不可信资料。也可连接 Phoenix，通过 OTLP/HTTP protobuf 记录对话、选题与创作会话的 Agent / LLM / 工具 Span。
- **账号组** · 分别管理平台连接、写作风格、目标读者和创作历史。

## 快速开始

桌面应用需要 macOS 14+、Node.js 22.19+ 和可用的 Xcode Swift 工具链。社媒脚本需要 Python 3，初始化脚本可通过 `uv` 创建 Python 3.12 环境，也可使用系统的 `python3`。

在项目目录执行：

```bash
npm ci
npm run setup:social
npm run desktop:update
```

更新命令会把桌面应用安装到 `~/Applications/Swingg.app` 并打开。最新构建包保存在 `release/macos.noindex/Swingg.app`。如需更新后暂时保持应用关闭，运行 `npm run desktop:update -- --no-open`。桌面应用会从当前项目目录启动工作台服务。

开发时可以运行 `npm run dev`，再打开 [本地工作台](http://127.0.0.1:4320)。

## 工作台设置

| 用途 | 入口 |
| --- | --- |
| 添加 RSS、设置国内或海外标签 | 选题工作台 → 管理订阅 |
| 每日自动精选 | 选题工作台 → 管理主题 → 编辑主题。全部线索的开关在「全部选题设置」 |
| 开启双语阅读 | 选题工作台 → 管理订阅 → 编辑订阅 → 自动翻译成简体中文 |
| 登录或配置写作模型 | 设置 → 模型。默认可登录 Cursor，也可参考 [.env.example](.env.example) 配置 OpenAI 兼容网关。模型列表会读取 Cursor 订阅或 OpenAI 兼容网关的 `/models`，可勾选多个模型并指定当前使用的一个；自由创作输入框的模型标签可快速切换 |
| 配置思考深度 | 设置 → 模型 → 配置 → 思考深度；档位会按当前模型能力自动适配（例如 DeepSeek v4.1 提供低／高／最高），自由创作输入框的模型标签会显示当前档位 |
| 配置 Tavily 联网搜索 | 设置 → 工具连接 → Tavily 联网搜索。批量粘贴多个 Key 后可保存并测试搜索 |
| 连接 Phoenix 追踪 | 设置 → 工具连接 → Phoenix 追踪。填写地址、Collector 端点、项目名、API Key，选择是否启用和采集对话内容后可测试连接。Swingg 菜单中的 Swingg Trace（⌘T）可直接打开追踪界面 |
| 连接发布账号 | 平台账号。各平台需要完成对应授权，公众号开发凭据和出口 IP 白名单可在微信公众平台配置 |

每日精选在本地服务运行时，于本机时间上午 8 点后处理有候选线索的主题。Apple 翻译需要 macOS 26+。首次使用时，可在「系统设置 → 通用 → 语言与地区 → 翻译语言」下载简体中文及所需原文语言。

## 创作 Agent 与工具连接

从选题工作台的线索点击「用这条线索」或选用 AI 精选方向，会打开一个交互式创作会话。新选题的第一轮只确认读者、角度和平台形态，不能生成候选稿；之后 Agent 可查询平台技能、使用 Tavily 核实公开信息，并通过 `propose_platform_draft` 提交所选平台的完整候选稿。修订已有稿件时会直接按指令生成候选稿，不再先确认方向。小红书会话的 `render_creation_cards` 可将自包含 HTML 里的 1–9 张 `.card` 渲染为 PNG，并随候选稿预览。图卡可使用内联 CSS、SVG、表格、代码块和内嵌图片。每张为 1080×1440 的 3:4 版式，渲染发现溢出时会提示修改具体页。候选稿和质检结果只在对话中预览，只有点击「确认保存到稿件库」后才入库；修订已有稿件不会覆盖原稿，直到你确认。

「设置 → 工具连接」中的 Tavily 支持多 Key 批量配置，`tavily_search` 遇到 401（无效）、429（限流，遵守 Retry-After）或 432/433（月度额度）时会在内部自动切换下一个 Key。创作 Agent 的 `web_fetch` 工具用于读取已知链接的原文（仅 HTTP/HTTPS，不支持需要登录、依赖 JavaScript 渲染的页面或 PDF），返回内容会标记为外部不可信资料，引用时需附原文 URL。Phoenix 追踪可选启用，默认只记录阶段、用量和工具名；开启内容采集后才会记录脱敏后的输入输出。以上配置也可通过 `.env` 的 `TAVILY_API_KEY` / `TAVILY_API_KEYS`、`PI_THINKING_LEVEL` 和 `PHOENIX_*`、`TRACING_ENABLED`、`TRACE_CONTENT_ENABLED` 提供初始值。

## 小红书 MCP 连接

Apple Silicon Mac 在项目目录运行一次 `npm run setup:xhs`，即可安装并校验上游 v2.8.1。打开 Swingg 的「平台账号 → 小红书 → 扫码连接」，用小红书 App 扫码并在手机上确认。已授权的账号可以在同一页点击「检查连接」。组件首次启动会下载上游浏览器。也可在 `.env` 用 `SWIFTPOST_XHS_MCP_BIN` 指向自行编译的兼容版本。原有 Playwright 连接需要重新扫码。详见 [上游发布说明](https://github.com/xpzouying/xiaohongshu-mcp/releases/tag/v2.8.1)。

| 能力 | 上游工作方式 | Swingg 接入 |
| --- | --- | --- |
| 扫码登录 | 无头浏览器打开小红书网页。取码后浏览器在后台等待扫码，成功后保存 Cookie | 每个账号组使用独立的本地进程与 Cookie 路径，账号页展示二维码和进度 |
| 登录状态 | 浏览器读取登录状态，并尝试返回昵称和用户 ID | 扫码后核验并保存账号信息，提交前再次核验 |
| 图文发布 | 创作服务上传图片并填入标题、正文、标签。上游返回发布状态 | 稿件经过质检和人工确认后才提交，回执入口指向创作中心 |
| 其他上游能力 | 视频发布、信息流、搜索、笔记详情、用户资料、评论与回复、点赞收藏、通知 | 本次平台账号接入覆盖登录、验证和图文发布 |

Swingg 调用上游的本机 REST 接口。上游同时提供 MCP 接口，两者共用浏览器和业务逻辑。扫码和发布使用对应账号组的 `data/runtime/xiaohongshu/<账号组 ID>/cookies.json`。二维码保留在服务内存中，发布时传递本机图片绝对路径。上游图文回执提供状态，创作中心可用于核对具体笔记。相关源码可从 [接口路由](https://github.com/xpzouying/xiaohongshu-mcp/blob/v2.8.1/routes.go)、[登录与发布服务](https://github.com/xpzouying/xiaohongshu-mcp/blob/v2.8.1/service.go) 和 [Cookie 存储](https://github.com/xpzouying/xiaohongshu-mcp/blob/v2.8.1/cookies/cookies.go) 开始阅读。

## 开发与本地数据

| 目录 | 内容 |
| --- | --- |
| [`src/`](src/) | TypeScript 服务、选题与创作逻辑、SQLite 和平台适配 |
| [`web/`](web/) | 工作台界面 |
| [`site/`](site/) | 项目主页 |
| [`desktop/`](desktop/) | Swift 桌面窗口、打包和本地更新 |
| [`scripts/`](scripts/) | RSS 抓取、本机翻译和社媒脚本 |
| [`skills/`](skills/) | 选题、写作及平台质检技能 |
| [`tests/`](tests/) | 逻辑和本地 HTTP 测试 |

```bash
npm run typecheck
npm test
```

数据库、浏览器会话、账号画像和导出文件存放在本地的 `data/`、`accounts/`、`outputs/`，模型密钥等配置可写入本地 `.env`。这些路径已加入 Git 忽略规则。使用 AI 精选或创作时，选中的线索和创作上下文会发送给配置的写作模型。Apple 翻译在本机运行。

使用 Tavily 时，搜索关键词会发送给 Tavily API；启用 Phoenix 追踪且开启内容采集时，Agent 运行内容会发送到配置的 Phoenix Collector。

界面按 [design/DESIGN.md](design/DESIGN.md) 的石墨灰度系统实现：侧栏退后，主区阅读写稿，右侧审阅后确认。`⌘K` 打开命令面板。第三方组件的来源和许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
