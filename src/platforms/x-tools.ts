import type { McpSession, McpToolDescriptor } from "../mcp/client.js";
import type { DraftRecord } from "../storage/database.js";
import { splitXThread } from "../social/quality-gate.js";

export const identityNames = [
  "get_me",
  "get_user_me",
  "users_me",
  "get_users_me",
  "get_authenticated_user",
  "get_current_user",
  "findMyUser",
  "user_me",
  "whoami",
];
export const postNames = [
  "create_tweet",
  "tweet_create",
  "create_post",
  "post_create",
  "post_tweet",
  "createTweet",
  "createPost",
  "publish_post",
];
export type Payload = Record<string, unknown>;

export function object(value: unknown): Payload {
  if (typeof value === "string") {
    try {
      return object(JSON.parse(value));
    } catch {
      return {};
    }
  }
  if (Array.isArray(value)) return object(value[0]);
  return value && typeof value === "object" ? (value as Payload) : {};
}

export function unpack(value: unknown): Payload {
  const data = object(value);
  if (data.isError || data.error) throw new Error("X 工具返回错误，请检查授权与工具权限。");
  if (data.structuredContent) return unpack(data.structuredContent);
  if (data.content && typeof data.content !== "string") return unpack(data.content);
  if (data.type === "text") return unpack(data.text);
  return object(data.data ?? data.result ?? data);
}

export function extractId(data: Payload) {
  const id = data.id ?? data.tweet_id ?? data.post_id;
  if (typeof id !== "string" || !/^\d{1,22}$/.test(id)) throw new Error("未收到可核对的帖子 ID。");
  return id;
}

export function accountName(value: unknown) {
  const username = String(value ?? "").replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(username)) throw new Error("请先填写目标 X 用户名。");
  return username.toLowerCase();
}

export function postTexts(draft: DraftRecord) {
  if (draft.mediaPaths.length) throw new Error("当前 X 发布工具只支持文字，请先移除附件。");
  if (!["post", "thread"].includes(draft.contentType))
    throw new Error("请选择短帖或串文。长文请保存为草稿。");
  const texts = draft.contentType === "thread" ? splitXThread(draft.body) : [draft.body.trim()];
  if (!texts.length || texts.some((text) => !text)) throw new Error("请输入帖子内容。");
  return texts;
}

export class UncertainWrite extends Error {
  constructor(
    public readonly ids: string[],
    detail: string,
  ) {
    super(`请先在 X 核对发布结果，避免重复发送。${detail}${ids.length ? " 已回执 " + ids.join("、") : ""}`);
  }
}

export function postTool(tools: McpToolDescriptor[], thread: boolean) {
  for (const tool of tools) {
    if (!postNames.includes(tool.name)) continue;
    const props = object(tool.inputSchema.properties);
    const field = ["text", "content"].find((key) => key in props);
    if (!field) continue;
    const required = tool.inputSchema.required;
    if (Array.isArray(required) && required.some((k) => k !== field)) continue;
    const reply = ["in_reply_to_tweet_id", "reply_to", "reply_to_id", "reply"].find((key) => key in props);
    if (thread && !reply) continue;
    return { name: tool.name, field, reply };
  }
  return undefined;
}

export async function identity(session: McpSession, tools: McpToolDescriptor[]) {
  const tool = tools.find((t) => identityNames.includes(t.name));
  if (!tool) throw new Error("官方 MCP 未提供可识别的当前用户工具。");
  const props = object(tool.inputSchema.properties);
  const args = "user.fields" in props ? { "user.fields": "public_metrics" } : {};
  const data = unpack(await session.callTool(tool.name, args));
  return {
    username: accountName(data.username),
    name: String(data.name ?? ""),
    metrics: object(data.public_metrics),
  };
}

export async function submitPosts(
  session: McpSession,
  tool: NonNullable<ReturnType<typeof postTool>>,
  texts: string[],
) {
  const ids: string[] = [];
  for (const text of texts) {
    const args: Payload = { [tool.field]: text };
    const previous = ids.at(-1);
    if (previous && tool.reply)
      args[tool.reply] = tool.reply === "reply" ? { in_reply_to_tweet_id: previous } : previous;
    try {
      const data = unpack(await session.callTool(tool.name, args));
      const id = extractId(data);
      if (ids.includes(id)) throw new Error("重复回执");
      ids.push(id);
    } catch {
      throw new UncertainWrite(ids, "官方 MCP 写入后未收到完整回执。");
    }
  }
  return ids;
}
