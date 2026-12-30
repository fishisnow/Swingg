<img src="design/SwiftPost.png" alt="SwiftPost 飞燕图标" width="80" height="80">

# SwiftPost

面向中文创作者的 macOS 社媒工作台。从 RSS 订阅里找线索，为 X、微信公众号和小红书分别起草内容，再在稿件库审阅和提交。

项目主页在 [`site/index.html`](site/index.html)。本地服务启动后也可打开 [http://127.0.0.1:4320/site/](http://127.0.0.1:4320/site/)。

## 功能

- **选题工作台** · 打开即显示近三天的 RSS / Atom 订阅流。可以按 AI、技术、创业或自定义主题筛选，也能按订阅来源筛选。内置「海外」主题跟随订阅的国内／海外标签。
- **双语阅读** · 按订阅开启 Apple 本机翻译，列表在原文上方显示简体中文。标题和摘要的译文会缓存，供下次阅读。
- **AI 精选** · 手动生成，或为各主题独立开启每日精选。模型最多给出三个方向，附上读者价值和待核实问题。订阅浏览与常规排序可直接使用。
- **跨平台创作** · 选中线索后生成各平台草稿，也可以自由创作或手写稿件。稿件支持质检、公众号 HTML 预览和小红书图卡。向平台提交须经人工确认。
- **账号组** · 分别管理平台连接、写作风格、目标读者和创作历史。

## 快速开始

桌面应用需要 macOS 14+、Node.js 22.19+ 和可用的 Xcode Swift 工具链。社媒脚本需要 Python 3，初始化脚本可通过 `uv` 创建 Python 3.12 环境，也可使用系统的 `python3`。

在项目目录执行：

```bash
npm ci
npm run setup:social
npm run desktop:update
```

更新命令会把桌面应用安装到 `~/Applications/SwiftPost.app` 并打开。最新构建包保存在 `release/macos.noindex/SwiftPost.app`。如需更新后暂时保持应用关闭，运行 `npm run desktop:update -- --no-open`。桌面应用会从当前项目目录启动工作台服务。

开发时可以运行 `npm run dev`，再打开 [本地工作台](http://127.0.0.1:4320)。

## 工作台设置

| 用途 | 入口 |
| --- | --- |
| 添加 RSS、设置国内或海外标签 | 选题工作台 → 管理订阅 |
| 每日自动精选 | 选题工作台 → 管理主题 → 编辑主题。全部线索的开关在「全部选题设置」 |
| 开启双语阅读 | 选题工作台 → 管理订阅 → 编辑订阅 → 自动翻译成简体中文 |
| 登录或配置写作模型 | 设置 → 模型。默认可登录 Cursor，也可参考 [.env.example](.env.example) 配置 OpenAI 兼容网关 |
| 连接发布账号 | 平台账号。各平台需要完成对应授权，公众号开发凭据和出口 IP 白名单可在微信公众平台配置 |

每日精选在本地服务运行时，于本机时间上午 8 点后处理有候选线索的主题。Apple 翻译需要 macOS 26+。首次使用时，可在「系统设置 → 通用 → 语言与地区 → 翻译语言」下载简体中文及所需原文语言。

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

界面按 [design/DESIGN.md](design/DESIGN.md) 的石墨灰度系统实现：侧栏退后，主区阅读写稿，右侧审阅后确认。`⌘K` 打开命令面板。第三方组件的来源和许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
