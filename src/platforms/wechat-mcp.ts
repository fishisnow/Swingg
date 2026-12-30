import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDirectory, outputsDirectory, resourceRoot } from "../project-paths.js";
import { withMcpSession, type McpSession } from "../mcp/client.js";
import type { DraftRecord, McpServerRecord } from "../storage/database.js";

type WechatCredentials = { appId: string; appSecret: string };
const credentialsRoot = path.join(dataDirectory, "wechat-mcp");

function accountDirectory(personaId: string) {
  if (!/^[a-f0-9-]{36}$/i.test(personaId)) throw new Error("公众号账号组无效。");
  return path.join(credentialsRoot, personaId);
}

async function readCredentials(personaId: string): Promise<WechatCredentials | null> {
  try {
    return JSON.parse(await readFile(path.join(accountDirectory(personaId), "credentials.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("无法读取公众号凭据，请重新设置。");
  }
}

export async function wechatAccountStatus(personaId: string) {
  const credentials = await readCredentials(personaId);
  return { configured: !!credentials, appId: credentials?.appId ?? "" };
}

async function withWechatCredentials<T>(
  personaId: string, credentials: WechatCredentials, work: (session: McpSession) => Promise<T>,
) {
  const dir = accountDirectory(personaId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const server: McpServerRecord = {
    id: personaId, name: "微信公众号 MCP", transport: "stdio", endpoint: "",
    command: process.execPath,
    args: [path.join(resourceRoot, "node_modules/wechat-official-account-mcp/dist/src/cli.js"), "mcp"],
    env: {
      WECHAT_APP_ID: credentials.appId,
      WECHAT_APP_SECRET: credentials.appSecret,
      DB_PATH: path.join(dir, credentials.appId + ".db"),
      LOG_LEVEL: "ERROR",
    },
    enabled: true, readOnly: false, bearerToken: null, authQueryParam: null,
    description: "", system: true, tools: [], lastError: null, createdAt: "", updatedAt: "",
  };
  return withMcpSession(server, work, false);
}

export async function configureWechatMcp(personaId: string, appId: string, appSecret: string) {
  if (!/^wx[a-f0-9]{16}$/i.test(appId)) throw new Error("请输入有效的公众号 AppID。");
  const previous = await readCredentials(personaId);
  const secret = appSecret || (previous?.appId === appId ? previous.appSecret : "");
  if (!/^[a-f0-9]{32}$/i.test(secret)) throw new Error("请输入有效的公众号 AppSecret。");
  const credentials = { appId, appSecret: secret };
  await withWechatCredentials(personaId, credentials, async (session) => {
    const response = await wechatCall(session, "wechat_content_read", { action: "count" });
    if (typeof response.totalCount !== "number") throw new Error("公众号未返回草稿数量，连接尚未验证。");
  });
  const file = path.join(accountDirectory(personaId), "credentials.json");
  const temp = file + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(credentials), { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
  return { configured: true, appId };
}

async function withWechatAccount<T>(
  personaId: string, work: (session: McpSession, appId: string) => Promise<T>,
) {
  const credentials = await readCredentials(personaId);
  if (!credentials) throw new Error("请在「平台账号 → 公众号」设置 AppID 和 AppSecret。");
  return withWechatCredentials(personaId, credentials, (session) => work(session, credentials.appId));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resultPayload(result: Awaited<ReturnType<McpSession["callTool"]>>) {
  const structured = asRecord(result.structuredContent);
  const text = result.content.map(asRecord).find((part) => part.type === "text")?.text;
  let payload = structured;
  if (!Object.keys(structured).length && typeof text === "string") {
    try {
      payload = asRecord(JSON.parse(text));
    } catch {
      payload = {};
    }
  }
  const code = Number(payload.errcode ?? asRecord(payload.error).errcode ??
    (typeof text === "string" ? text.match(/(?:errcode[=: ]+|\()(\d{5})\b/i)?.[1] : undefined));
  if (code === 40164 || /40164/.test(typeof text === "string" ? text : "")) {
    throw new WechatRejected("请将这台 Mac 的出口 IP 加入公众号的 IP 白名单。");
  }
  if ([40001, 40013, 40125].includes(code)) throw new WechatRejected("微信拒绝了凭据。请核对 AppID 和 AppSecret。");
  if ([48001, 50001].includes(code)) throw new WechatRejected("该公众号没有此接口权限，请在微信公众平台核对。");
  if (Number.isFinite(code) && code !== 0) throw new WechatRejected(`微信接口返回错误 ${code}。`);
  if (result.isError || payload.error) throw new Error("公众号 MCP 请求未成功，请核对接口权限或网络。");
  return asRecord(payload.data ?? payload);
}

export async function readWechatMcpLibrary(
  session: McpSession,
  kind: "drafts" | "published",
  offset: number,
) {
  const action = kind === "drafts" ? "draft_list" : "publish_list";
  const payload = await wechatCall(session, "wechat_content_read", { action, offset, count: 10 });
  if (!Array.isArray(payload.items)) throw new Error("公众号 MCP 未返回列表，请核对服务版本和账号权限。");
  const items = payload.items.map((value) => {
    const item = asRecord(value);
    const url = typeof item.url === "string" ? item.url : "";
    return {
      id: String(item.mediaId ?? item.articleId ?? ""),
      title: String(item.title ?? "").trim() || "无标题",
      updatedAt:
        typeof (item.updateTime ?? item.updatedAt) === "string"
          ? String(item.updateTime ?? item.updatedAt)
          : "",
      url: /^https:\/\/mp\.weixin\.qq\.com\//.test(url) ? url : "",
    };
  });
  return {
    items,
    hasMore: items.length > 0 && payload.truncated === true,
    nextOffset: offset + items.length,
  };
}

export function listWechatMcpContent(personaId: string, kind: "drafts" | "published", offset: number) {
  return withWechatAccount(personaId, (session) => readWechatMcpLibrary(session, kind, offset));
}

class WechatRejected extends Error {}
export class WechatUncertainWrite extends Error {}

async function wechatCall(session: McpSession, tool: string, args: Record<string, unknown>) {
  return resultPayload(await session.callTool(tool, args));
}

async function wechatWrite(session: McpSession, args: Record<string, unknown>, idKey: string) {
  try {
    const result = await wechatCall(session, "wechat_content_write", args);
    const id = result[idKey];
    if ((typeof id === "string" || typeof id === "number") && String(id).trim()) return String(id);
    throw new Error("缺少公众号回执。");
  } catch (error) {
    if (error instanceof WechatRejected) throw error;
    throw new WechatUncertainWrite("公众号未返回可核对的回执。请先到公众号后台核对结果，避免重复提交。");
  }
}

async function hostBodyImages(session: McpSession, content: string) {
  const replacements = new Map<string, string>();
  for (const [, src] of content.matchAll(/<img\s[^>]*?\bsrc="([^"]+)"/gi)) {
    if (!src || replacements.has(src)) continue;
    if (/^https:\/\/mmbiz\.qpic\.cn\//i.test(src)) continue;
    const asset = /^\/api\/outputs\/(.+)$/.exec(src)?.[1];
    const filePath = asset
      ? path.resolve(outputsDirectory, decodeURIComponent(asset))
      : path.isAbsolute(src) && path.normalize(src).startsWith(outputsDirectory + path.sep) ? src : "";
    const file = filePath ? await realpath(filePath).catch(() => "") : "";
    const root = file ? await realpath(outputsDirectory) : "";
    const info = file && file.startsWith(root + path.sep) ? await stat(file).catch(() => null) : null;
    if (!info?.isFile() || !/\.(png|jpe?g)$/i.test(file) || info.size > 1024 * 1024) {
      throw new Error("正文图片须为工作区 outputs 内 1 MB 以内的 JPG 或 PNG，或已上传到微信的图片。");
    }
    const result = await wechatCall(session, "wechat_media_write", {
      action: "upload_img", fileName: path.basename(file), fileData: (await readFile(file)).toString("base64"),
    });
    if (typeof result.url !== "string" || !/^https?:\/\/mmbiz\.qpic\.cn\//i.test(result.url)) {
      throw new Error("微信未返回可用于正文的图片地址。");
    }
    replacements.set(src, result.url.replace(/^http:/, "https:").replaceAll("&", "&amp;"));
  }
  return content.replace(/(<img\s[^>]*?\bsrc=")([^"]+)(")/gi,
    (_tag, start: string, src: string, end: string) => start + (replacements.get(src) ?? src) + end);
}

export async function writeWechatMcpDraft(
  session: McpSession, article: { title: string; digest: string; content: string }, coverPath: string,
) {
  if (!article.title.trim() || article.title.length > 32) throw new Error("公众号 MCP 要求标题为 1–32 字。");
  if (!article.content.trim() || article.content.length >= 20000) throw new Error("公众号排版后的 HTML 必须少于 20,000 字符。");
  const info = await stat(coverPath).catch(() => null);
  if (!info?.isFile() || !/\.(png|jpe?g)$/i.test(coverPath) || info.size > 10 * 1024 * 1024) {
    throw new Error("请选择 10 MB 以内的 JPG 或 PNG 封面。");
  }
  const content = await hostBodyImages(session, article.content);
  if (content.length >= 20000) throw new Error("公众号排版后的 HTML 必须少于 20,000 字符。");
  const cover = await wechatCall(session, "wechat_media_write", {
    action: "add", type: "image", fileName: path.basename(coverPath),
    fileData: (await readFile(coverPath)).toString("base64"),
  });
  if (typeof cover.mediaId !== "string" || !cover.mediaId) throw new Error("公众号没有返回封面素材 ID。");
  const mediaId = await wechatWrite(session, {
    action: "add", articles: [{ articleType: "news", ...article, content, thumbMediaId: cover.mediaId }],
  }, "mediaId");
  // A creation receipt is already enough to prevent another write if the verification read fails.
  const verified = await wechatCall(session, "wechat_content_read", { action: "draft_get", mediaId })
    .then((result) => result.mediaId === mediaId && Array.isArray(result.articles) && result.articles.length > 0)
    .catch(() => false);
  return { mediaId, verified };
}

export function sendWechatMcpDraft(draft: DraftRecord, content: string, cover: string) {
  return withWechatAccount(draft.personaId, async (session, appId) => ({
    ...await writeWechatMcpDraft(session, { title: draft.title.trim(), digest: draft.summary.trim(), content }, cover),
    appId,
  }));
}

export function submitWechatMcpDraft(personaId: string, expectedAppId: string, mediaId: string) {
  return withWechatAccount(personaId, async (session, appId) => {
    if (appId !== expectedAppId) throw new Error("请先切回创建这份草稿的公众号。");
    return wechatWrite(session, { action: "submit", mediaId }, "publishId");
  });
}

export function readWechatPublication(personaId: string, expectedAppId: string, publishId: string) {
  return withWechatAccount(personaId, async (session, appId) => {
    if (appId !== expectedAppId) throw new Error("请先切回提交发布的公众号。");
    const result = await wechatCall(session, "wechat_content_read", { action: "publish_get", publishId });
    const url = Array.isArray(result.articles) ? result.articles.map(asRecord)
      .map((article) => article.articleUrl)
      .find((link): link is string => typeof link === "string" && /^https:\/\/mp\.weixin\.qq\.com\//.test(link)) : undefined;
    return { status: typeof result.publishStatus === "number" ? result.publishStatus : null,
      text: result.publishStatusText, url };
  });
}
