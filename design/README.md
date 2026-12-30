# SwiftPost · Mac 社媒工作台

工作台用同一份账号组组织选题、稿件、平台连接和写作偏好。主界面按 [DESIGN.md](DESIGN.md) 的石墨灰度系统实现，直接加载 [variables.css](variables.css)。[tokens.json](tokens.json) 和 [theme.css](theme.css) 可用于核对设计值。应用使用原创[飞燕图标](SwiftPost.png)；界面里只用同一套线标。

## 平台浏览

在「平台账号」点击「打开网页」。SwiftPost 用独立的 WebKit 窗口打开平台网站。每个账号组和平台分别保存本地网站登录，首次使用在该窗口登录。工作台、网页登录和自动发布授权各自独立。

## X 发布

在稿件库确认目标账号和正文后，可把指令预填到桌面 Grok Bot，在 Bot 内确认发送。已配置发帖工具的 Cursor CLI 可提交并返回帖子回执。SwiftPost 直接使用宿主已有的连接。

## 公众号

通过「平台账号」可打开公众平台、扫码连接或管理内容。现有的确认操作将文章送入公众号草稿箱，正式发布在公众平台完成。

「内容管理」可选用兼容的微信公众平台 MCP，列出当前账号组关联服务的远端草稿和已发布文章。在「设置 → 工具连接」添加配置完成的服务，再到「内容管理」选择并验证。项目服务端需要对应的公众号 AppID、AppSecret 和出口 IP 白名单。每个公众号应在工作台中选择对应的服务。[公众号 MCP 项目](https://github.com/xwang152-jack/wechat-official-account-mcp)
