# Third-Party Notices

SwiftPost incorporates and adapts selected social-media skills, profile templates,
and deterministic Python automation scripts from **Easel**, licensed under the
Apache License, Version 2.0.

- Source project: Easel (Apache License 2.0)
- Adapted components:
  - Six-dimensional account profile structure (`identity.md`, `style.md`, `audience.md`, `platforms.md`, `preferences.md`, `memory.md`)
  - Platform skills and quality-gate checklists (`skills/x-post`, `skills/wechat-article`, `skills/xhs-note`, `skills/quality-gate`)
  - Deterministic Python scripts in `scripts/social/` (`weixin_mp.py`, `xhs_publish.py`, `wechat_html.py`, `render_card.py`, `wordcount.py`, `login_qr.py`, `login_state.py`, `login_transport.py`, `content_guard.py`, `x_stats.py`, and WeChat HTML theme JSON files)

All adapted scripts have been decoupled from Easel's OpenClaw gateway and
parametrized to use SwiftPost's workspace isolation (`SWIFTPOST_WORKSPACE`).
  - RSS/Atom parser, topic evaluation, planning, writing, adaptation, review and retrospective skills copied from Easel skills/builtin. See design/Easel-LICENSE.

SwiftPost's optional Xiaohongshu connector runs the upstream
[xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) executable,
licensed under [Apache License 2.0](https://github.com/xpzouying/xiaohongshu-mcp/blob/v2.8.1/LICENSE).
The setup script downloads and verifies the upstream release asset.

SwiftPost's optional Phoenix tracing integration uses the OpenTelemetry
JavaScript SDK and OTLP protobuf exporter (`@opentelemetry/api`,
`@opentelemetry/exporter-trace-otlp-proto`, `@opentelemetry/resources`,
`@opentelemetry/sdk-trace-node`), licensed under the Apache License, Version 2.0.
The optional Tavily web search connection calls the Tavily Search API; no Tavily
code is bundled with SwiftPost.

SwiftPost's chat Markdown preview vendors `marked` v18.0.11
(`web/vendor/marked.esm.js`), licensed under the MIT License.
See `web/vendor/marked.LICENSE.txt` for details.

SwiftPost's `web_fetch` tool adapts the HTTP(S) fetch policy, output format and
HTML-to-Markdown conversion approach from DeepSeek Harness
(`@deepseek-ai/dsh-web-fetch-http` and `@deepseek-ai/dsh-tool-web`),
licensed under the MIT License. See `design/DeepSeek-Harness-LICENSE` for details.
