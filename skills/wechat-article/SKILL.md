---
name: wechat-article
description: 微信公众号深度文章写作、行内排版语法、15 套防丢样式主题转换与草稿箱投递规范。
---

# 微信公众号创作与排版规范

## 1. 规格与证据等级

| 维度 | 规格 | 证据等级 | 说明 |
|---|---|---|---|
| 标题 | ≤ 64 字符（建议 14–28 字，移动端折叠前露出核心钩子） | 【官方+经验】 | 避免空泛宏大标题 |
| 摘要 | ≤ 120 字符 | 【官方】 | 留空时会截取正文开头，建议手动写钩子句 |
| 封面图 | 900×383（2.35:1）推荐比例，发布草稿箱必须有封面 | 【官方】 | 无封面时需提示用户补充或生成 |
| 正文长度 | 1000–3000 字 | 【经验】 | 一次只讲透一个核心观点，3–5 个小节 |
| 投递边界 | 只推送到公众号「草稿箱」，不自动群发 | 【官方+安全】 | 群发需在微信公众平台后台由管理员最终确认 |

## 2. 排版增强语法（供 `render_wechat_html` 转换为内联 CSS）

公众号编辑器不支持 `<style>` 与外部 CSS，SwiftPost 内置 `render_wechat_html` 会将 Markdown 转为防丢样式的内联 HTML，并支持以下行内高亮标记（每 500 字建议混用 3–5 处，避免整篇只有单一黑粗体）：

- `**核心结论**`：主题主强调（深色 + 荧光下划线）
- `==高亮重点==`：黄色荧光高亮
- `++冷色提示++`：蓝色背景高亮
- `&&正向结论&&`：绿色背景高亮
- `!!警示数字!!`：红色加粗强调
- `@@专有名词@@`：蓝色强调

可用主题（`theme` 参数）：`refined-blue`（默认，科技/商业通用）、`elegant-ink`、`minimal-bw`、`warm-editorial`、`business-navy`、`magazine-grid`、`sage-premium`、`academic-paper`、`news-bold`、`mint-fresh`、`sunset-coral`、`warm-orange`、`ink-wash`、`minimal-mono`、`girly-pink`。

## 3. 工作流

1. 读当前账号六维画像
2. 撰写结构化 Markdown 长文（带清晰 H2/H3 小节、案例/数据与结尾互动）
3. 调用 `render_wechat_html` 生成内联样式 HTML 预览文件到 `outputs/<项目>/`
4. 调用 `check_content_quality`（`platform: "wechat_oa"`）检查字数、摘要、AI 味与合规
5. 调用 `create_or_update_draft` 保存草稿，等待用户在工作台预览排版并推送到公众号草稿箱
