import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cursorSession, cursorStatus, cursorXTools } from "./cursor-x.js";
import { accountName, postTexts } from "./x-tools.js";
import type { DraftRecord, PersonaRecord, SwiftPostDatabase } from "../storage/database.js";

const execute = promisify(execFile);

export async function xStatus(database: SwiftPostDatabase, persona: PersonaRecord) {
  const cli = await cursorStatus();
  return { cli, cliX: await cursorXTools(cli), handle: database.getPlatformBinding(persona.id, "x")?.handle || "" };
}

export function grokPromptURL(prompt: string) {
  if (!prompt.trim() || prompt.length > 1000) throw new Error("Grok Bot 最多预填 1,000 字，请复制后粘贴完整指令。");
  const url = new URL("grokbot://app/v1/prompt");
  url.searchParams.set("text", prompt);
  return url.href;
}

export async function openGrokBot(prompt: string) {
  if (process.platform !== "darwin") throw new Error("请在 Mac 上打开 Grok Bot，或复制指令后粘贴。");
  const url = grokPromptURL(prompt);
  try {
    await execute("/usr/bin/open", ["-b", "com.anysphere.sand", url], { timeout: 8000 });
  } catch {
    throw new Error("打开 Grok Bot 失败。请确认已安装并登录，或复制完整指令。");
  }
}

export async function publishXDraft(
  database: SwiftPostDatabase, persona: PersonaRecord, draft: DraftRecord, route: string, expectedHandle: string,
) {
  if (route !== "cursor_cli") throw new Error("自动发布仅支持已连接 X 发帖工具的 Cursor CLI。");
  const handle = accountName(database.getPlatformBinding(persona.id, "x")?.handle);
  if (accountName(expectedHandle) !== handle) throw new Error("目标账号已变化，请重新确认。");
  const texts = postTexts(draft);
  const status = await xStatus(database, persona);
  if (!status.cliX.ready) throw new Error(status.cliX.note);
  if (texts.length > 1 && !status.cliX.thread) throw new Error("Cursor CLI 的串文回复工具尚未验证。");
  const ids = await cursorSession({ handle, texts });
  return { url: `https://x.com/${handle}/status/${ids[0]}`, receipt: { mode: route, handle, ids } };
}
