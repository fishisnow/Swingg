# Swingg 项目规范

本文件记录 Swingg 的项目级开发规范，后续新增规范持续更新到此处。

## 代码变更

- 每次修改完代码后，自动执行 `npm run desktop:update`，无需另行询问。该命令会重新打包并安装本地 macOS 桌面端（`~/Applications/Swingg.app`），期间会退出并重新打开 Swingg。
