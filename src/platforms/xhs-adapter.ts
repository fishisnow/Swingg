import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AppConfig } from "../config.js";
import { outputsDirectory, projectRoot } from "../project-paths.js";
import type { DraftRecord, PersonaRecord, SwinggDatabase } from "../storage/database.js";
import { runPythonScript } from "./python-runner.js";
import { getXhsService, requestXhs, xhsCookiesPath, XhsMcpResponseError } from "./xhs-mcp.js";

interface LoginProgress {
  state: "idle" | "starting" | "qr_ready" | "verifying" | "success" | "expired" | "error";
  message: string;
  qrUrl?: string;
}

const logins = new Map<string, LoginProgress>();
const publishing = new Set<string>();

function loginInProgress(progress?: LoginProgress): boolean {
  return progress?.state === "starting" || progress?.state === "qr_ready" || progress?.state === "verifying";
}

function setLoginState(progress: LoginProgress, state: LoginProgress["state"], message: string) {
  progress.state = state;
  progress.message = message;
  if (state !== "qr_ready") delete progress.qrUrl;
}

export function getXhsLoginStatus(persona: PersonaRecord): LoginProgress {
  return logins.get(persona.id) ?? { state: "idle", message: "尚未开始扫码登录。" };
}

export function startXhsLogin(config: AppConfig, database: SwinggDatabase, persona: PersonaRecord): void {
  if (publishing.has(persona.id)) throw new Error("小红书正在提交稿件，完成后可检查连接。");
  if (loginInProgress(logins.get(persona.id))) return;
  const progress: LoginProgress = { state: "starting", message: "正在启动小红书 MCP。首次连接需要下载浏览器，请稍候…" };
  logins.set(persona.id, progress);
  void connectXhs(config, database, persona, progress).catch((error) => {
    const message = error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")
      ? "小红书 MCP 未响应，请检查网络后重试。"
      : error instanceof Error ? error.message : "小红书连接失败，请重试。";
    setLoginState(progress, "error", message);
  });
}

async function cookieRevision(filename: string): Promise<string> {
  const info = await stat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  return info ? [info.ino, info.mtimeMs, info.size].join(":") : "";
}

async function connectXhs(
  config: AppConfig,
  database: SwinggDatabase,
  persona: PersonaRecord,
  progress: LoginProgress,
): Promise<void> {
  const service = await getXhsService(config, persona.id);
  const cookies = xhsCookiesPath(persona.id);
  const previous = await cookieRevision(cookies);
  const result = await requestXhs(service, "/login/qrcode");
  if (logins.get(persona.id) !== progress) return;
  if (result.is_logged_in === false) {
    const binding = database.getPlatformBinding(persona.id, "xiaohongshu");
    if (binding?.authStatus === "connected") {
      database.upsertPlatformBinding({ personaId: persona.id, platform: "xiaohongshu", authStatus: "expired" });
    }
    if (typeof result.img !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(result.img)) {
      throw new Error("小红书 MCP 未返回有效的登录二维码。");
    }
    // v2.8.1 sends a Go duration (4m0s). The API docs also allow a string in seconds.
    const timeout = /^(?:(\d+)m)?(\d+)s?$/.exec(String(result.timeout));
    const seconds = timeout ? Number(timeout[1] ?? 0) * 60 + Number(timeout[2]) : 240;
    const deadline = Date.now() + seconds * 1_000;
    setLoginState(progress, "qr_ready", "请用小红书 App 扫码并确认。");
    progress.qrUrl = result.img;
    // The upstream status endpoint opens a browser. Wait for its login worker to save cookies first.
    while (await cookieRevision(cookies) === previous) {
      if (Date.now() >= deadline) {
        setLoginState(progress, "expired", "二维码已过期，请重新获取。");
        return;
      }
      if (logins.get(persona.id) !== progress || service.child.killed || service.child.exitCode !== null || service.child.signalCode !== null) {
        throw new Error("小红书 MCP 已停止，请重新连接。");
      }
      await delay(1_000, undefined, { ref: false });
    }
  } else if (result.is_logged_in !== true) {
    throw new Error("小红书 MCP 未返回登录状态。");
  }

  setLoginState(progress, "verifying", "正在核验小红书账号…");
  const account = await requestXhs(service, "/login/status");
  if (account.is_logged_in !== true) throw new Error("小红书未确认登录，请重新扫码。");
  if (logins.get(persona.id) !== progress || !database.getPersona(persona.id)) return;
  const binding = database.getPlatformBinding(persona.id, "xiaohongshu");
  const continuingSession = result.is_logged_in && binding?.authStatus === "connected";
  database.upsertPlatformBinding({
    personaId: persona.id,
    platform: "xiaohongshu",
    mode: "xhs_mcp",
    handle: "",
    displayName: typeof account.username === "string" ? account.username : continuingSession ? binding.displayName : "",
    authStatus: "connected",
    config: { xhsUserId: typeof account.user_id === "string" ? account.user_id : continuingSession ? binding.config.xhsUserId ?? null : null },
    lastVerifiedAt: new Date().toISOString(),
    lastError: null,
  });
  setLoginState(progress, "success", "小红书 MCP 已连接。");
}

export function clearXhsLogin(personaId: string): void {
  logins.delete(personaId);
}

export class XhsUncertainWrite extends Error {}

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
  const files = await renderCardImages(config, { htmlPath, dir, selector, prefix });
  const imagePaths = files.map(name => path.join(dir, name));
  const relativeUrls = files.map(
    name => `/api/outputs/${encodeURIComponent(options.projectSlug)}/cards/${encodeURIComponent(name)}`,
  );
  return { htmlPath, imagePaths, relativeUrls };
}

export async function renderCreationXhsCards(
  config: AppConfig,
  options: { html: string; projectSlug: string },
): Promise<string[]> {
  const sourceDir = await mkdtemp(path.join(tmpdir(), "swingg-cards-"));
  const projectDir = path.join(outputsDirectory, options.projectSlug);
  const dir = path.join(projectDir, "cards");
  try {
    // Keep model-authored HTML outside the directory served by the local app.
    const htmlPath = path.join(sourceDir, "cards.html");
    await writeFile(htmlPath, options.html, "utf8");
    const files = await renderCardImages(config, { htmlPath, dir, selector: ".card", prefix: "card", isolated: true });
    return files.map(name => path.join(dir, name));
  } catch (error) {
    await rm(projectDir, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(sourceDir, { recursive: true, force: true });
  }
}

async function renderCardImages(
  config: AppConfig,
  { htmlPath, dir, selector, prefix, isolated }: {
    htmlPath: string; dir: string; selector: string; prefix: string; isolated?: boolean;
  },
): Promise<string[]> {
  const run = await runPythonScript(
    config,
    "render_card.py",
    [
      "--html", htmlPath,
      "--out-dir", dir,
      "--all", selector,
      "--prefix", prefix,
      "--width", "1080",
      "--height", "1440",
      "--scale", "2",
      ...(isolated ? ["--isolated"] : []),
    ],
    { timeoutMs: 90_000 },
  );
  if (run.exitCode !== 0) {
    throw new Error(`小红书卡片渲染失败：${run.stderr.trim() || run.stdout.trim() || "请检查浏览器环境或简化版式。"}`);
  }
  return (await readdir(dir))
    .filter(name => name.startsWith(`${prefix}_`) && name.endsWith(".png"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export async function publishXhsDraft(
  config: AppConfig,
  database: SwinggDatabase,
  persona: PersonaRecord,
  draft: DraftRecord,
): Promise<{ url: string; receipt: Record<string, unknown> }> {
  const binding = database.getPlatformBinding(persona.id, "xiaohongshu");
  if (binding?.mode !== "xhs_mcp" || binding.authStatus !== "connected") {
    throw new Error("请先在「平台账号」完成小红书 MCP 扫码连接。");
  }
  if (publishing.has(persona.id) || loginInProgress(logins.get(persona.id))) {
    throw new Error("此小红书账号正在连接或提交稿件，请稍后重试。");
  }

  publishing.add(persona.id);
  try {
    if (!draft.body.trim()) throw new Error("小红书 MCP 图文发布需要正文。");
    const images = draft.mediaPaths.map((file) => path.resolve(projectRoot, file));
    if (!images.length || !(await Promise.all(images.map(async (file) => {
      const info = await stat(file).catch(() => null);
      return info?.isFile();
    }))).every(Boolean)) {
      throw new Error("小红书配图缺失或不可访问，请检查稿件里的本地图片。");
    }
    const service = await getXhsService(config, persona.id);
    let account: Record<string, unknown>;
    try {
      account = await requestXhs(service, "/login/status");
    } catch {
      throw new Error("无法核验小红书登录状态。请到「平台账号」检查连接。");
    }
    if (account.is_logged_in === true && binding.config.xhsUserId && !account.user_id) {
      throw new Error("小红书暂未返回账号标识，请到「平台账号」检查连接。");
    }
    if (account.is_logged_in !== true || (binding.config.xhsUserId && account.user_id !== binding.config.xhsUserId)) {
      database.upsertPlatformBinding({ personaId: persona.id, platform: "xiaohongshu", authStatus: "expired" });
      throw new Error("小红书登录已失效或账号核验未通过，请到「平台账号」重新连接。");
    }

    let receipt: Record<string, unknown>;
    try {
      receipt = await requestXhs(service, "/publish", {
        body: { title: draft.title, content: draft.body, images, tags: draft.tags },
        timeoutMs: 5 * 60_000,
      });
      if (receipt.status !== "发布完成") throw new Error("小红书 MCP 未确认发布。");
    } catch (error) {
      if (error instanceof XhsMcpResponseError && error.status >= 400 && error.status < 500) throw error;
      throw new XhsUncertainWrite("小红书发布结果待核对。请先在创作中心查看笔记，避免重复发布。");
    }
    return {
      url: "https://creator.xiaohongshu.com/new/note-manager",
      receipt: { ...receipt, mode: "xhs_mcp" },
    };
  } finally {
    publishing.delete(persona.id);
  }
}
