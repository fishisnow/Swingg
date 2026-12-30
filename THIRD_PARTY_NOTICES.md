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
