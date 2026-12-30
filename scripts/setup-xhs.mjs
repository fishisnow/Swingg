import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { runtimeDirectory } from "../src/project-paths.ts";

const version = "v2.8.1";
const assets = {
  "darwin-arm64": "b5a852ab801b4f2835cd515ed9f2efba42eb914c714ec9cc8f388a006ff60002",
  "linux-amd64": "b8a50a5c2d9ef7d3d5d6d8c51597fe956e3147f5b4d69f4095df0fcbd8592ef0",
};
const platform = process.platform + "-" + (process.arch === "x64" ? "amd64" : process.arch);
const digest = assets[platform];
if (!digest) throw new Error("此架构没有对应的 SwiftPost 小红书组件。可编译上游项目，并设置 SWIFTPOST_XHS_MCP_BIN。");

const binDirectory = path.join(runtimeDirectory, "bin");
const target = path.join(binDirectory, "xiaohongshu-mcp");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
await mkdir(binDirectory, { recursive: true });
const installed = await readFile(target).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (!installed || sha256(installed) !== digest) {
  const temp = await mkdtemp(path.join(binDirectory, ".xhs-"));
  try {
    const download = path.join(temp, "xiaohongshu-mcp");
    const url = `https://github.com/xpzouying/xiaohongshu-mcp/releases/download/${version}/xiaohongshu-mcp-${platform}`;
    execFileSync("curl", ["--fail", "--location", "--silent", "--show-error", "--max-time", "180", "--output", download, url], { stdio: "inherit" });
    if (sha256(await readFile(download)) !== digest) throw new Error("小红书组件 SHA-256 校验失败。");
    await chmod(download, 0o755);
    await rename(download, target);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
await chmod(target, 0o755);
console.log(`xiaohongshu-mcp ${version} 已就绪：${target}`);
