import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { release, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resourceRoot } from "../project-paths.js";

type Article = { id: string; title: string; summary: string };
export type FeedTranslation = { title?: string; summary?: string };
type Batch = { items: Record<string, FeedTranslation>; error?: string };

export const supportsFeedTranslation = process.platform === "darwin" && Number.parseInt(release(), 10) >= 25;

let helper: Promise<string> | undefined;
async function buildHelper(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "swiftpost-translation-"));
  const executable = path.join(directory, "translate-feed");
  try {
    await promisify(execFile)("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-O",
      "-module-cache-path", directory, path.join(resourceRoot, "scripts", "translate-feed.swift"), "-o", executable,
    ], { timeout: 90000 });
    process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
    return executable;
  } catch {
    await rm(directory, { recursive: true, force: true });
    throw Error("无法启动 Apple 翻译。请使用新版 SwiftPost 桌面应用，或为开发模式安装支持 macOS 26 的 Swift 工具链。");
  }
}

export async function translateFeed(articles: Article[]): Promise<Batch> {
  if (!supportsFeedTranslation) throw Error("Apple 自动翻译需要 macOS 26 或更新版本。");
  const executable = process.env.SWIFTPOST_FEED_TRANSLATOR || await (helper ??= buildHelper().catch((error) => {
    helper = undefined;
    throw error;
  }));
  return new Promise((resolve, reject) => {
    const process = execFile(executable, { timeout: 90000, maxBuffer: 1_000_000 }, (error, stdout) => {
      if (!error) {
        try {
          resolve(JSON.parse(stdout) as Batch);
          return;
        } catch { /* A failed helper may not return JSON. */ }
      }
      reject(Error("Apple 翻译暂时不可用，请稍后刷新此来源。"));
    });
    process.stdin?.on("error", () => {});
    process.stdin?.end(JSON.stringify(articles));
  });
}
