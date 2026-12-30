import { mkdir, unlink, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { AppConfig } from "../config.js";
import { browserProfilesDirectory, loginOutputDirectory, outputsDirectory } from "../project-paths.js";
import type { DraftRecord, PersonaRecord, SwiftPostDatabase } from "../storage/database.js";
import { checkSocialPythonEnvironment, parseLastJsonObject, runPythonScript, spawnPythonBackground } from "./python-runner.js";

const activeXhsLogins = new Map<string, ChildProcess>();

function loginFiles(personaSlug: string) {
  return {
    qrPath: path.join(loginOutputDirectory, `xhs-${personaSlug}.png`),
    statusPath: path.join(loginOutputDirectory, `xhs-${personaSlug}.json`),
    profileBase: path.join(browserProfilesDirectory, personaSlug),
  };
}

export async function startXhsLogin(config: AppConfig, persona: PersonaRecord): Promise<{ started: boolean; qrRelativeUrl: string }> {
  const runtime = await checkSocialPythonEnvironment(config);
  if (!runtime.playwrightInstalled) throw new Error(runtime.detail);
  await mkdir(loginOutputDirectory, { recursive: true });
  const files = loginFiles(persona.slug);
  if (activeXhsLogins.has(persona.slug)) {
    return { started: true, qrRelativeUrl: `/api/outputs/_login/${path.basename(files.qrPath)}` };
  }
  await unlink(files.qrPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await writeFile(
    files.statusPath,
    JSON.stringify({ state: "starting", message: "正在启动小红书扫码登录…", updated_at: Date.now() }),
    "utf8",
  );
  const child = spawnPythonBackground(config, "xhs_publish.py", [
    "login",
    "--headed",
    "--profile-base",
    files.profileBase,
    "--qr-out",
    files.qrPath,
    "--status-file",
    files.statusPath,
    "--timeout",
    "180",
  ]);
  activeXhsLogins.set(persona.slug, child);
  child.stdout?.resume();
  child.stderr?.resume();
  child.once("error", () => { /* close handles launch errors and nonzero exits. */ });
  child.once("close", async () => {
    if (activeXhsLogins.get(persona.slug) !== child) return;
    try {
      const status = JSON.parse(await readFile(files.statusPath, "utf8"));
      if (!["success", "error", "timeout", "expired"].includes(status.state)) {
        await writeFile(files.statusPath, JSON.stringify({
          state: "error",
          message: "登录窗口已关闭或浏览器未能启动。请重新连接。",
        }));
      }
    } catch (error) {
      console.warn("无法更新登录状态", (error as Error).name);
    } finally {
      activeXhsLogins.delete(persona.slug);
    }
  });
  return {
    started: true,
    qrRelativeUrl: `/api/outputs/_login/${path.basename(files.qrPath)}`,
  };
}

export async function getXhsLoginStatus(
  database: SwiftPostDatabase,
  persona: PersonaRecord,
): Promise<{ state: string; message: string; hasQr: boolean; qrUrl: string }> {
  const files = loginFiles(persona.slug);
  let state = "idle";
  let message = "尚未开始扫码登录";
  if (existsSync(files.statusPath)) {
    try {
      const parsed = JSON.parse(await readFile(files.statusPath, "utf8")) as Record<string, unknown>;
      state = String(parsed.state ?? "idle");
      message = String(parsed.message ?? "");
      if (state === "success") {
        database.upsertPlatformBinding({
          personaId: persona.id,
          platform: "xiaohongshu",
          mode: "browser_session",
          displayName: String(parsed.nickname ?? ""),
          authStatus: "connected",
          lastVerifiedAt: new Date().toISOString(),
          lastError: null,
        });
      }
    } catch {
      state = "starting";
    }
  }
  return {
    state,
    message,
    hasQr: ["qr_ready", "window_login", "scanned"].includes(state) && existsSync(files.qrPath),
    qrUrl: `/api/outputs/_login/${path.basename(files.qrPath)}?t=${Date.now()}`,
  };
}

export async function renderXhsCards(
  config: AppConfig,
  options: {
    html: string;
    projectSlug: string;
    selector?: string;
    prefix?: string;
  },
): Promise<{ htmlPath: string; imagePaths: string[]; relativeUrls: string[] }> {
  const dir = path.join(outputsDirectory, options.projectSlug, "cards");
  await mkdir(dir, { recursive: true });
  const htmlPath = path.join(dir, "cards.html");
  await writeFile(htmlPath, options.html, "utf8");

  const selector = options.selector?.trim() || ".card";
  const prefix = options.prefix?.trim() || "card";
  const run = await runPythonScript(
    config,
    "render_card.py",
    [
      "--html",
      htmlPath,
      "--out-dir",
      dir,
      "--all",
      selector,
      "--prefix",
      prefix,
      "--width",
      "1080",
      "--height",
      "1440",
      "--scale",
      "2",
    ],
    { timeoutMs: 90_000 },
  );
  if (run.exitCode !== 0) {
    throw new Error(`小红书卡片渲染失败：${run.stderr.trim() || run.stdout.trim()}`);
  }
  const files = (await readdir(dir))
    .filter((name) => name.startsWith(`${prefix}_`) && name.endsWith(".png"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const imagePaths = files.map((name) => path.join(dir, name));
  const relativeUrls = files.map(
    (name) => `/api/outputs/${encodeURIComponent(options.projectSlug)}/cards/${encodeURIComponent(name)}`,
  );
  return { htmlPath, imagePaths, relativeUrls };
}

export async function publishXhsDraft(
  config: AppConfig,
  persona: PersonaRecord,
  draft: DraftRecord,
): Promise<{ url: string; receipt: Record<string, unknown> }> {
  const files = loginFiles(persona.slug);
  const existingImages = draft.mediaPaths.filter((p) => existsSync(p));
  if (existingImages.length === 0) {
    throw new Error("小红书图文发布至少需要 1 张有效的本地图片文件。");
  }
  const args = [
    "publish",
    "--profile-base",
    files.profileBase,
    "--title",
    draft.title,
    "--content",
    draft.body,
    "--images",
    existingImages.join(","),
    "--exec",
  ];
  if (draft.tags.length > 0) {
    args.push("--tags", draft.tags.join(","));
  }
  const run = await runPythonScript(config, "xhs_publish.py", args, { timeoutMs: 180_000 });
  const parsed = parseLastJsonObject<Record<string, unknown>>(run.stdout);
  if (run.exitCode !== 0) {
    throw new Error(String(parsed?.error || run.stderr.trim() || run.stdout.trim() || "小红书发布失败。"));
  }
  return {
    url: String(parsed?.url || "https://creator.xiaohongshu.com/new/note-manager"),
    receipt: { mode: "xhs_playwright", ...(parsed ?? { stdout: run.stdout.slice(-1500) }) },
  };
}
