import { Newsroom } from "./social/newsroom.js";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cursorCommand } from "./agent/cursor-provider.js";
import type { CursorCommand } from "./agent/cursor-protocol.js";
import { resolveModelCapabilities } from "./agent/create-social-agent.js";
import { listProviderModels } from "./agent/model-catalog.js";
import { promptChat, restoreChatCompaction } from "./chat/compaction.js";
import { ChatSessionError, PersistentChatSessions, userMessageImages, visibleChatMessages } from "./chat/persistent-sessions.js";
import { createSwinggChatAgent } from "./chat/swingg-chat-agent.js";
import { isThinkingLevel, loadConfig, thinkingLevels, writingTurnTimeoutMs, type AppConfig } from "./config.js";
import { configurePhoenix, probePhoenix, publicPhoenixSettings, traceAgentRun } from "./integrations/phoenix.js";
import { tavilySearch } from "./integrations/tavily.js";
import { beginCreationTurn, rewindCreation, cancelCreationTurn, creationPreviews, finishCreationTurn, isEditableDraft, saveCreation } from "./social/creation.js";
import { refreshMcpServerTools } from "./mcp/agent-tools.js";
import { approveAndPublishDraft } from "./platforms/publisher.js";
import {
  configureWechatMcp, listWechatMcpContent, readWechatPublication, submitWechatMcpDraft,
  wechatAccountStatus, WechatUncertainWrite,
} from "./platforms/wechat-mcp.js";
import { checkSocialPythonEnvironment } from "./platforms/python-runner.js";
import { renderWechatHtml } from "./platforms/wechat-adapter.js";
import { openGrokBot, xStatus } from "./platforms/x-adapter.js";
import { clearXhsLogin, getXhsLoginStatus, renderXhsCards, startXhsLogin } from "./platforms/xhs-adapter.js";
import { stopXhsService, stopXhsServices } from "./platforms/xhs-mcp.js";
import {
  outputsDirectory,
  projectEnvPath,
  projectRoot,
  siteDirectory,
  socialScriptsDirectory,
  webDirectory,
} from "./project-paths.js";
import {
  ensurePersonaProfileFiles,
  ensureStarterPersona,
  PROFILE_DIMENSION_LABELS,
  PROFILE_DIMENSIONS,
  readPersonaProfile,
  sanitizePersonaSlug,
  writePersonaDimension,
  type ProfileDimension,
} from "./social/profiles.js";
import { runQualityGate } from "./social/quality-gate.js";
import {
  SwinggDatabase,
  type DraftContentType,
  type McpServerRecord,
  type McpTransportType,
  type PlatformId,
  type StoredChat,
} from "./storage/database.js";
import { listAvailableSkills } from "./tools/social-tools.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
};

const WORKSPACE_ID = createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);

export interface SwinggServerContext {
  config: AppConfig;
  database: SwinggDatabase;
  newsroom: Newsroom;
  sessions: PersistentChatSessions;
  reloadConfig: () => AppConfig;
}

export async function createSwinggApp(options: { dbPath?: string; config?: AppConfig } = {}) {
  let config = options.config ?? loadConfig();
  const database = new SwinggDatabase(options.dbPath);
  await ensureStarterPersona(database);

  const sessions = new PersistentChatSessions(database, async (personaId, chat) => {
    const persona = database.getPersona(personaId) ?? (await ensureStarterPersona(database));
    return createSwinggChatAgent(config, database, persona, chat.creation ?? undefined);
  });

  const ctx: SwinggServerContext = {
    get config() {
      return config;
    },
    database,
    newsroom: new Newsroom(database, () => config),
    sessions,
    reloadConfig() {
      config = loadConfig();
      sessions.invalidateAgents();
      return config;
    },
  };

  const server = createServer((req, res) => {
    void handleRequest(ctx, req, res).catch((error: unknown) => {
      const status = error instanceof ChatSessionError ? error.statusCode : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      }
    });
  });

  server.once("close", stopXhsServices);
  return { server, ctx };
}

function chatResponse(ctx: SwinggServerContext, chat: StoredChat) {
  const { compaction: _compaction, ...record } = chat;
  const live = ctx.sessions.liveMessages(chat.id);
  return {
    ...record,
    status: ctx.sessions.isBusy(chat.id) ? "running" : chat.status,
    messages: visibleChatMessages(live ?? chat.messages, chat.id),
    versions: ctx.database.listChatVersions(chat.id),
    creation: chat.creation && { ...chat.creation, previews: creationPreviews(chat) },
  };
}

async function runChatTurn(
  ctx: SwinggServerContext,
  stored: StoredChat,
  agent: Agent,
  message: string,
  options?: { images?: ImageContent[]; imageOnly?: boolean; resume?: boolean },
) {
  const chatId = stored.id;
  const nextTitle = stored.title === "新创作会话"
    ? options?.imageOnly ? "图片创作" : message.slice(0, 28)
    : stored.title;
  let promptStarted = false;
  try {
    beginCreationTurn(ctx.database, stored, agent);
    ctx.database.saveChatState(chatId, { title: nextTitle, status: "running", error: null });
    await traceAgentRun(ctx.database, agent, stored.creation
      ? stored.creation.story ? "swingg.topic_creation" : "swingg.draft_revision"
      : "swingg.chat", message, async () => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        agent.abort();
      }, writingTurnTimeoutMs);
      try {
        if (ctx.sessions.wasInterrupted(chatId)) return;
        promptStarted = true;
        await promptChat(agent, options?.resume ? undefined : message, options?.images);
      } finally {
        clearTimeout(timer);
        if (timedOut) {
          throw new ChatSessionError(`生成超过 ${writingTurnTimeoutMs / 60_000} 分钟，已自动中止。可以发送「继续」重试。`, 504);
        }
      }
      const last = agent.state.messages.slice(stored.messages.length).findLast(item => item.role === "assistant") as AssistantMessage | undefined;
      if (!last || last.stopReason === "error" || last.stopReason === "aborted") {
        throw new Error(last?.stopReason === "aborted" ? "生成已中断，可以继续对话。" : last?.errorMessage || "模型未返回回答。");
      }
    });
    if (ctx.sessions.wasInterrupted(chatId)) throw new Error("已中断生成。");
    const creation = finishCreationTurn(stored, agent);
    ctx.database.inTransaction(() => {
      ctx.database.saveChatState(chatId, {
        title: nextTitle,
        status: "idle",
        error: null,
        messages: agent.state.messages,
      });
      if (creation) ctx.database.saveChatCreation(chatId, creation);
    });
    return { status: 200, body: {
      chatId,
      title: nextTitle,
      messages: visibleChatMessages(agent.state.messages, chatId),
      creation: creation ?? (stored.creation && { ...stored.creation, previews: creationPreviews(stored) }),
    } };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    cancelCreationTurn(agent);
    if (ctx.sessions.wasInterrupted(chatId)) {
      if (!promptStarted && !options?.resume) {
        agent.state.messages.push({
          role: "user", content: [{ type: "text", text: message }, ...(options?.images ?? [])], timestamp: Date.now(),
        });
      }
      const last = agent.state.messages.at(-1);
      if (last?.role === "assistant" && last.stopReason === "aborted") {
        const { errorMessage: _error, ...partialReply } = last;
        agent.state.messages[agent.state.messages.length - 1] = partialReply;
      }
      ctx.database.saveChatState(chatId, {
        title: nextTitle, status: "interrupted", error: null, messages: agent.state.messages,
      });
      return { status: 200, body: {
        chatId,
        title: nextTitle,
        status: "interrupted",
        messages: visibleChatMessages(agent.state.messages, chatId),
        creation: stored.creation && { ...stored.creation, previews: creationPreviews(stored) },
      } };
    }
    ctx.database.saveChatState(chatId, {
      status: "error",
      error: msg,
      messages: agent.state.messages,
    });
    return { status: error instanceof ChatSessionError ? error.statusCode : 500, body: {
      error: msg, messages: visibleChatMessages(agent.state.messages, chatId),
    } };
  } finally {
    ctx.sessions.release(chatId);
  }
}

async function handleRequest(ctx: SwinggServerContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${req.socket.localPort}`
      && req.headers.origin !== `http://localhost:${req.socket.localPort}` && method !== "GET") {
    return sendJson(res, 403, { error: "请从本机 Swingg 窗口发起操作。" });
  }
  const parsedUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const pathname = parsedUrl.pathname;

  if (pathname === "/api/health" && method === "GET") {
    return sendJson(res, 200, {
      service: "swingg-web",
      version: "0.1.0",
      workspaceId: WORKSPACE_ID,
      provider: ctx.config.provider,
      model: ctx.config.model,
    });
  }

  if (pathname === "/api/newsroom") {
    const persona = ctx.database.getPersona(parsedUrl.searchParams.get("personaId") || "");
    if (!persona) return sendJson(res,404,{error:"找不到账号组"});
    if (method === "POST") {
      const body = await readJsonBody(req);
      const action = requiredString(body.action, "操作", 20);
      if (!["settings","refresh","pitch","hide","preferences","save-source","remove-source","refresh-source","save-topic","remove-topic"].includes(action)) return sendJson(res,400,{error:"不支持的操作"});
      await ctx.newsroom.run(persona, action, body);
    }
    return sendJson(res,200,await ctx.newsroom.view(persona));
  }

  if (pathname === "/api/newsroom/creation" && method === "GET") {
    const personaId = parsedUrl.searchParams.get("personaId") || "";
    const storyId = parsedUrl.searchParams.get("id") || "";
    const url = parsedUrl.searchParams.get("url") || "";
    const chat = ctx.database.findLeadChat(personaId, storyId, url);
    return sendJson(res, 200, { chat: chat ? { id: chat.id, title: chat.title } : null });
  }

  if (pathname === "/api/newsroom/creation" && method === "POST") {
    const persona = ctx.database.getPersona(parsedUrl.searchParams.get("personaId") || "");
    if (!persona) return sendJson(res, 404, { error: "找不到账号组。" });
    const body = await readJsonBody(req);
    try {
      const chat = await ctx.newsroom.startCreation(persona, body);
      return sendJson(res, 200, { chat: chatResponse(ctx, chat) });
    } catch (error) {
      return sendJson(res, 400, { error: error instanceof Error ? error.message : "无法开始创作。" });
    }
  }

  const legacyBatch = /^\/api\/newsroom\/batches\/(\d+)$/.exec(pathname);
  if (legacyBatch && method === "DELETE") {
    const personaId = parsedUrl.searchParams.get("personaId") || "";
    const deleted = ctx.newsroom.removeCreationHistory(personaId, { at: Number(legacyBatch[1]) });
    return deleted ? sendJson(res, 200, { deleted }) : sendJson(res, 404, { error: "找不到工作记录。" });
  }

  if (pathname === "/api/integrations/tavily" && method === "GET") {
    return sendJson(res, 200, tavilySearch(ctx.database, ctx.config).status());
  }

  if (pathname === "/api/integrations/tavily" && method === "PUT") {
    const body = await readJsonBody(req);
    const pool = tavilySearch(ctx.database, ctx.config);
    try {
      if (typeof body.keys !== "string") throw new Error("请以文本提供 Tavily Key。");
      pool.save(body.keys);
    } catch (error) {
      throw new ChatSessionError((error as Error).message, 400);
    }
    return sendJson(res, 200, pool.status());
  }

  if (pathname === "/api/integrations/tavily/test" && method === "POST") {
    const pool = tavilySearch(ctx.database, ctx.config);
    try {
      const results = await pool.search("Tavily Search API documentation", 1);
      return sendJson(res, 200, { resultCount: results.length, status: pool.status() });
    } catch (error) {
      throw new ChatSessionError(error instanceof Error ? error.message : "Tavily 连接测试失败。", 502);
    }
  }

  if (pathname === "/api/integrations/phoenix" && method === "GET") {
    return sendJson(res, 200, publicPhoenixSettings(ctx.database));
  }

  if (pathname === "/api/integrations/phoenix" && method === "PUT") {
    const body = await readJsonBody(req);
    try {
      configurePhoenix(ctx.database, body);
    } catch (error) {
      throw new ChatSessionError((error as Error).message, 400);
    }
    return sendJson(res, 200, publicPhoenixSettings(ctx.database));
  }

  if (pathname === "/api/integrations/phoenix/test" && method === "POST") {
    try {
      await probePhoenix(ctx.database);
      return sendJson(res, 200, { connected: true, settings: publicPhoenixSettings(ctx.database) });
    } catch (error) {
      throw new ChatSessionError(error instanceof Error ? error.message : "Phoenix 连接测试失败。", 502);
    }
  }

  // Serve output artifacts (XHS cards, WeChat rendered HTML)
  if (pathname.startsWith("/api/outputs/") && method === "GET") {
    const rel = decodeURIComponent(pathname.slice("/api/outputs/".length));
    return serveSafeFile(res, outputsDirectory, rel);
  }

  if (pathname === "/api/overview" && method === "GET") {
    const personas = ctx.database.listPersonas();
    const requested = parsedUrl.searchParams.get("personaId");
    const activePersona = (requested ? ctx.database.getPersona(requested) : undefined)
      ?? ctx.database.getDefaultPersona()
      ?? (await ensureStarterPersona(ctx.database));
    const [profile, skills, pythonEnv] = await Promise.all([
      readPersonaProfile(activePersona.slug, activePersona.name),
      listAvailableSkills(),
      checkSocialPythonEnvironment(ctx.config),
    ]);
    const wechatThemes = await listWechatThemes();
    return sendJson(res, 200, {
      personas,
      activePersona,
      desk: await ctx.newsroom.view(activePersona),
      profile,
      profileLabels: PROFILE_DIMENSION_LABELS,
      bindings: ctx.database.listPlatformBindings(activePersona.id),
      metrics: ctx.database.listLatestMetrics(activePersona.id),
      drafts: ctx.database.listDrafts({ personaId: activePersona.id, limit: 50 }),
      chats: ctx.database.listChats(activePersona.id, 30),
      mcpServers: ctx.database.listMcpServers().map(publicMcpServer),
      skills: skills.map(({ name, description }) => ({ name, description })),
      wechatThemes,
      wechatAccount: await wechatAccountStatus(activePersona.id),
      pythonEnv,
      settings: await publicSettings(ctx.config),
      integrations: integrationStatus(ctx),
    });
  }

  // ---------------- Personas & 6D Profiles ----------------
  if (pathname === "/api/personas" && method === "GET") {
    return sendJson(res, 200, { personas: ctx.database.listPersonas() });
  }
  if (pathname === "/api/personas" && method === "POST") {
    const body = await readJsonBody(req);
    const name = requiredString(body.name, "name", 80);
    const slug = sanitizePersonaSlug(typeof body.slug === "string" && body.slug.trim() ? body.slug : name);
    if (ctx.database.getPersona(slug)) {
      return sendJson(res, 409, { error: `账号组 slug "${slug}" 已存在，请换一个标识。` });
    }
    const created = ctx.database.createPersona({
      slug,
      name,
      description: typeof body.description === "string" ? body.description.trim() : "",
      isDefault: Boolean(body.isDefault),
    });
    await ensurePersonaProfileFiles(created.slug, created.name);
    return sendJson(res, 201, { persona: created });
  }

  const personaMatch = /^\/api\/personas\/([^/]+)$/.exec(pathname);
  if (personaMatch) {
    const personaId = decodeURIComponent(personaMatch[1]!);
    if (method === "PATCH") {
      const body = await readJsonBody(req);
      const updated = ctx.database.updatePersona(personaId, {
        ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
        ...(typeof body.description === "string" ? { description: body.description.trim() } : {}),
        ...(typeof body.isDefault === "boolean" ? { isDefault: body.isDefault } : {}),
      });
      if (!updated) return sendJson(res, 404, { error: "账号组不存在。" });
      return sendJson(res, 200, { persona: updated });
    }
    if (method === "DELETE") {
      if (ctx.database.listPersonas().length <= 1) {
        return sendJson(res, 400, { error: "至少需要保留一个账号组。" });
      }
      const persona = ctx.database.getPersona(personaId);
      const deleted = ctx.database.deletePersona(personaId);
      if (!deleted) return sendJson(res, 404, { error: "账号组不存在。" });
      if (persona) {
        clearXhsLogin(persona.id);
        stopXhsService(persona.id);
      }
      return sendJson(res, 200, { deleted: true });
    }
  }

  const profileDimMatch = /^\/api\/personas\/([^/]+)\/profile\/([^/]+)$/.exec(pathname);
  if (profileDimMatch && method === "PUT") {
    const persona = ctx.database.getPersona(decodeURIComponent(profileDimMatch[1]!));
    if (!persona) return sendJson(res, 404, { error: "账号组不存在。" });
    const dim = decodeURIComponent(profileDimMatch[2]!) as ProfileDimension;
    if (!PROFILE_DIMENSIONS.includes(dim)) return sendJson(res, 400, { error: "未知画像维度。" });
    const body = await readJsonBody(req);
    if (typeof body.content !== "string") return sendJson(res, 400, { error: "content 必须是字符串。" });
    await writePersonaDimension(persona.slug, dim, body.content, persona.name);
    ctx.sessions.invalidateAgents();
    return sendJson(res, 200, { saved: true, dimension: dim });
  }

  // ---------------- Platform Bindings & Auth ----------------
  const bindingMatch = /^\/api\/personas\/([^/]+)\/bindings\/(x|wechat_oa|xiaohongshu)$/.exec(pathname);
  if (bindingMatch && method === "PATCH") {
    const persona = ctx.database.getPersona(decodeURIComponent(bindingMatch[1]!));
    if (!persona) return sendJson(res, 404, { error: "账号组不存在。" });
    const platform = bindingMatch[2] as PlatformId;
    const body = await readJsonBody(req);
    const updated = ctx.database.upsertPlatformBinding({
      personaId: persona.id,
      platform,
      ...(platform === "x" ? { mode: "cursor_cli" as const, authStatus: "disconnected" as const } : {}),
      ...(typeof body.handle === "string" ? { handle: body.handle.trim().replace(/^@/, "") } : {}),
      ...(typeof body.displayName === "string" ? { displayName: body.displayName.trim() } : {}),
    });
    return sendJson(res, 200, { binding: updated });
  }

  const xStatusMatch = /^\/api\/personas\/([^/]+)\/platforms\/x\/status$/.exec(pathname);
  if (xStatusMatch && method === "GET") {
    const persona = ctx.database.getPersona(decodeURIComponent(xStatusMatch[1]!));
    if (!persona) return sendJson(res, 404, { error: "账号组不存在。" });
    return sendJson(res, 200, await xStatus(ctx.database, persona));
  }

  if (pathname === "/api/grok-bot/open" && method === "POST") {
    const body = await readJsonBody(req);
    const prompt = requiredString(body.prompt, "Grok Bot 指令", 1000);
    await openGrokBot(prompt);
    return sendJson(res, 200, { opened: true });
  }

  const wechatAccount = /^\/api\/personas\/([^/]+)\/platforms\/wechat_oa\/(credentials|library)$/.exec(pathname);
  if (wechatAccount) {
    const persona = ctx.database.getPersona(decodeURIComponent(wechatAccount[1]!));
    if (!persona) return sendJson(res, 404, { error: "账号组不存在。" });
    if (wechatAccount[2] === "credentials" && method === "PUT") {
      const body = await readJsonBody(req);
      const appId = requiredString(body.appId, "AppID", 40);
      const secret = typeof body.appSecret === "string" ? body.appSecret.trim() : "";
      const status = await configureWechatMcp(persona.id, appId, secret);
      ctx.database.upsertPlatformBinding({
        personaId: persona.id, platform: "wechat_oa", mode: "wechat_mcp", authStatus: "connected",
        lastVerifiedAt: new Date().toISOString(), lastError: null,
      });
      return sendJson(res, 200, status);
    }
    if (wechatAccount[2] === "library" && method === "GET") {
      const offset = Number(parsedUrl.searchParams.get("offset") ?? 0);
      if (!Number.isInteger(offset) || offset < 0 || offset > 10000) return sendJson(res, 400, { error: "分页位置无效。" });
      const kind = parsedUrl.searchParams.get("kind") === "published" ? "published" : "drafts";
      return sendJson(res, 200, await listWechatMcpContent(persona.id, kind, offset));
    }
  }

  const xhsActionMatch = /^\/api\/personas\/([^/]+)\/platforms\/xiaohongshu\/(login|login-status)$/.exec(pathname);
  if (xhsActionMatch) {
    const persona = ctx.database.getPersona(decodeURIComponent(xhsActionMatch[1]!));
    if (!persona) return sendJson(res, 404, { error: "账号组不存在。" });
    const action = xhsActionMatch[2]!;
    if (action === "login" && method === "POST") {
      startXhsLogin(ctx.config, ctx.database, persona);
      return sendJson(res, 202, { started: true });
    }
    if (action === "login-status" && method === "GET") {
      return sendJson(res, 200, getXhsLoginStatus(persona));
    }
  }

  // ---------------- Drafts & Approval Publish ----------------
  if (pathname === "/api/drafts" && method === "GET") {
    const personaId = parsedUrl.searchParams.get("personaId") ?? undefined;
    const platform = parsedUrl.searchParams.get("platform") as PlatformId | null;
    const drafts = ctx.database.listDrafts({
      ...(personaId ? { personaId } : {}),
      ...(platform ? { platform } : {}),
      limit: 100,
    });
    return sendJson(res, 200, { drafts });
  }

  if (pathname === "/api/drafts" && method === "POST") {
    const body = await readJsonBody(req);
    const persona = (typeof body.personaId === "string" ? ctx.database.getPersona(body.personaId) : undefined)
      ?? ctx.database.getDefaultPersona()
      ?? (await ensureStarterPersona(ctx.database));
    const platform = parsePlatform(body.platform);
    const contentType = parseContentType(body.contentType, platform);
    const title = typeof body.title === "string" ? body.title : "";
    const text = typeof body.body === "string" ? body.body : "";
    const summary = typeof body.summary === "string" ? body.summary : "";
    const tags = Array.isArray(body.tags) ? body.tags.filter((x): x is string => typeof x === "string") : [];
    const mediaPaths = Array.isArray(body.mediaPaths) ? body.mediaPaths.filter((x): x is string => typeof x === "string") : [];
    const projectSlug = typeof body.projectSlug === "string" && body.projectSlug.trim()
      ? body.projectSlug.trim()
      : `manual-${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36).slice(-4)}`;
    const qualityReport = runQualityGate({ platform, contentType, title, body: text, summary, tags, mediaPaths });
    const draft = ctx.database.createDraft({
      personaId: persona.id,
      projectSlug,
      platform,
      contentType,
      title,
      body: text,
      summary,
      tags,
      mediaPaths,
      theme: typeof body.theme === "string" ? body.theme : null,
      qualityReport,
      status: "ready_for_approval",
    });
    return sendJson(res, 201, { draft });
  }

  const revisionChat = /^\/api\/drafts\/([^/]+)\/creation$/.exec(pathname);
  if (revisionChat && method === "POST") {
    const body = await readJsonBody(req);
    const draft = ctx.database.getDraft(decodeURIComponent(revisionChat[1]!));
    if (!draft) return sendJson(res, 404, { error: "稿件不存在。" });
    if (!isEditableDraft(draft, draft.personaId)) throw new ChatSessionError("稿件已进入发布流程，无法修改。", 409);
    if (body.revision !== undefined && body.revision !== draft.updatedAt) {
      throw new ChatSessionError("稿件已更新，请重新打开稿件后发送修改指令。", 409);
    }
    const { compaction: _compaction, ...chat } = ctx.database.createChat(draft.personaId,
      `修改 · ${(draft.title || draft.body).slice(0, 70)}`, {
        platforms: [draft.platform],
        targets: { [draft.platform]: { id: draft.id, revision: draft.updatedAt } },
        proposals: {},
      });
    return sendJson(res, 201, { chat });
  }

  const draftMatch = /^\/api\/drafts\/([^/]+)$/.exec(pathname);
  if (draftMatch) {
    const draftId = decodeURIComponent(draftMatch[1]!);
    if (method === "GET") {
      const draft = ctx.database.getDraft(draftId);
      if (!draft) return sendJson(res, 404, { error: "草稿不存在。" });
      return sendJson(res, 200, { draft, logs: ctx.database.listPublishLogs(draftId, 20) });
    }
    if (method === "PATCH") {
      const body = await readJsonBody(req, 16 * 1024 * 1024);
      const current = ctx.database.getDraft(draftId);
      if (!current) return sendJson(res, 404, { error: "草稿不存在。" });
      if (body.revision !== undefined &&
          (body.revision !== current.updatedAt || !isEditableDraft(current, current.personaId))) {
        throw new ChatSessionError("稿件已更新或进入发布流程，请重新打开稿件。", 409);
      }
      const nextTitle = typeof body.title === "string" ? body.title : current.title;
      const nextBody = typeof body.body === "string" ? body.body : current.body;
      const nextSummary = typeof body.summary === "string" ? body.summary : current.summary;
      const nextTags = Array.isArray(body.tags) ? body.tags.filter((x): x is string => typeof x === "string") : current.tags;
      let nextMedia = Array.isArray(body.mediaPaths) ? body.mediaPaths.filter((x): x is string => typeof x === "string") : current.mediaPaths;
      if (body.coverImage !== undefined || body.images !== undefined) {
        if (current.platformReceipt?.uncertain || ["publishing", "published"].includes(current.status)) {
          throw new ChatSessionError("当前稿件无法修改配图。", 409);
        }
        const isCover = current.platform === "wechat_oa";
        if ((isCover && (body.coverImage === undefined || body.images !== undefined)) ||
            (!isCover && (body.coverImage !== undefined || !Array.isArray(body.images)))) {
          throw new ChatSessionError("图片上传格式与稿件平台不匹配。", 400);
        }
        const uploads: unknown[] = isCover ? [body.coverImage] : body.images as unknown[];
        const maxImages = current.platform === "x" ? 4 : 9;
        if (!isCover && uploads.length && nextMedia.length + uploads.length > maxImages) {
          throw new ChatSessionError(`最多添加 ${maxImages} 张配图。`, 400);
        }
        const images = uploads.map(upload => parseLocalDraftImage(upload));
        if (images.reduce((size, image) => size + image.bytes.length, 0) > 10 * 1024 * 1024) {
          throw new ChatSessionError("待保存的新图片合计不能超过 10 MB。", 413);
        }
        if (images.length) {
          const directory = path.join(outputsDirectory, isCover ? "_wechat-covers" : "_draft-images",
            createHash("sha256").update(current.id).digest("hex"));
          await mkdir(directory, { recursive: true, mode: 0o700 });
          const saved: string[] = [];
          try {
            for (const image of images) {
              const file = path.join(directory, randomUUID() + image.extension);
              saved.push(file);
              await writeFile(file, image.bytes, { mode: 0o600, flag: "wx" });
            }
            const latest = ctx.database.getDraft(draftId);
            if (!latest || latest.updatedAt !== current.updatedAt || latest.status !== current.status) {
              throw new ChatSessionError("稿件已更新，请重新打开稿件再添加图片。", 409);
            }
          } catch (error) {
            await Promise.allSettled(saved.map((file) => unlink(file)));
            throw error;
          }
          nextMedia = isCover ? [...saved, ...nextMedia.slice(1)] : [...nextMedia, ...saved];
        }
      }
      const nextContentType = body.contentType ? parseContentType(body.contentType, current.platform) : current.contentType;
      const nextTheme = typeof body.theme === "string" ? body.theme : current.theme;
      const report = runQualityGate({
        platform: current.platform,
        contentType: nextContentType,
        title: nextTitle,
        body: nextBody,
        summary: nextSummary,
        tags: nextTags,
        mediaPaths: nextMedia,
        renderedHtmlPath: nextBody === current.body && nextTheme === current.theme ? current.renderedHtmlPath : null,
      });
      const updated = ctx.database.updateDraft(draftId, {
        contentType: nextContentType,
        title: nextTitle,
        body: nextBody,
        summary: nextSummary,
        tags: nextTags,
        mediaPaths: nextMedia,
        theme: nextTheme,
        renderedHtmlPath: nextBody === current.body && nextTheme === current.theme ? current.renderedHtmlPath : null,
        qualityReport: report,
        ...(current.status === "failed" ? { status: "ready_for_approval", errorMessage: null } : {}),
      });
      return sendJson(res, 200, { draft: updated });
    }
    if (method === "DELETE") {
      const removed = ctx.database.deleteDraft(draftId);
      if (!removed) return sendJson(res, 404, { error: "草稿不存在。" });
      return sendJson(res, 200, { deleted: true });
    }
  }

  const wechatPublication = /^\/api\/drafts\/([^/]+)\/(wechat-submit|wechat-publication)$/.exec(pathname);
  if (wechatPublication && method === "POST") {
    const body = await readJsonBody(req);
    const draft = ctx.database.getDraft(decodeURIComponent(wechatPublication[1]!));
    const receipt = draft?.platformReceipt;
    if (!draft || draft.status !== "published" || receipt?.mode !== "wechat_mcp_draft"
        || typeof receipt.appId !== "string" || typeof receipt.mediaId !== "string") {
      throw new ChatSessionError("找不到可操作的公众号草稿回执。", 409);
    }
    if (wechatPublication[2] === "wechat-submit") {
      if (body.confirmed !== true || body.revision !== draft.updatedAt || receipt.publication) {
        throw new ChatSessionError("请重新核对稿件和发布状态。", 409);
      }
      ctx.database.updateDraft(draft.id, { platformReceipt: { ...receipt, publication: { phase: "submitting" } } });
      try {
        const publishId = await submitWechatMcpDraft(draft.personaId, receipt.appId, receipt.mediaId);
        const updated = ctx.database.updateDraft(draft.id, {
          platformReceipt: { ...receipt, publication: { phase: "pending", publishId } },
        });
        return sendJson(res, 200, { draft: updated });
      } catch (error) {
        ctx.database.updateDraft(draft.id, {
          platformReceipt: error instanceof WechatUncertainWrite
            ? { ...receipt, publication: { phase: "uncertain" } }
            : receipt,
        });
        throw error;
      }
    }
    const publication = receipt.publication;
    if (!publication || typeof publication !== "object" || !("publishId" in publication)
        || typeof publication.publishId !== "string") {
      throw new ChatSessionError("暂无可查询的公众号发布任务。", 409);
    }
    const result = await readWechatPublication(draft.personaId, receipt.appId, publication.publishId);
    const phase = result.status === 0 ? "published" : result.status === 1 || result.status === null ? "pending" : "failed";
    const updated = ctx.database.updateDraft(draft.id, {
      ...(result.url ? { publishedUrl: result.url } : {}),
      platformReceipt: { ...receipt, publication: { phase, publishId: publication.publishId, text: result.text } },
    });
    return sendJson(res, 200, { draft: updated });
  }

  const draftActionMatch = /^\/api\/drafts\/([^/]+)\/(quality-check|render-wechat-html|render-xhs-cards|publish)$/.exec(pathname);
  if (draftActionMatch && method === "POST") {
    const draftId = decodeURIComponent(draftActionMatch[1]!);
    const action = draftActionMatch[2]!;
    const draft = ctx.database.getDraft(draftId);
    if (!draft) return sendJson(res, 404, { error: "草稿不存在。" });

    if (action === "quality-check") {
      const report = runQualityGate({
        platform: draft.platform,
        contentType: draft.contentType,
        title: draft.title,
        body: draft.body,
        summary: draft.summary,
        tags: draft.tags,
        mediaPaths: draft.mediaPaths,
        renderedHtmlPath: draft.renderedHtmlPath,
      });
      const updated = ctx.database.updateDraft(draftId, { qualityReport: report });
      return sendJson(res, 200, { draft: updated, report });
    }
    if (action === "render-wechat-html") {
      const body = await readJsonBody(req);
      const snapshot = body.snapshot === true;
      if (snapshot && body.revision !== draft.updatedAt) throw new ChatSessionError("稿件已变化，请重新预览。", 409);
      const theme = typeof body.theme === "string" && body.theme.trim() ? body.theme.trim() : (draft.theme ?? "refined-blue");
      const rendered = await renderWechatHtml(ctx.config, {
        markdown: draft.body,
        projectSlug: draft.projectSlug,
        theme,
        title: draft.title,
        snapshot,
      });
      if (snapshot && ctx.database.getDraft(draftId)?.updatedAt !== draft.updatedAt) {
        throw new ChatSessionError("稿件已变化，请重新预览。", 409);
      }
      const updated = ctx.database.updateDraft(draftId, {
        renderedHtmlPath: rendered.htmlPath,
        theme: rendered.theme,
      });
      return sendJson(res, 200, { draft: updated, ...rendered });
    }
    if (action === "render-xhs-cards") {
      const body = await readJsonBody(req);
      const html = requiredString(body.html, "html", 200_000);
      const rendered = await renderXhsCards(ctx.config, { html, projectSlug: draft.projectSlug });
      const updated = ctx.database.updateDraft(draftId, { mediaPaths: rendered.imagePaths });
      return sendJson(res, 200, { draft: updated, ...rendered });
    }
    if (action === "publish") {
      const body = await readJsonBody(req);
      if (body.confirmed !== true) {
        return sendJson(res, 400, { error: "发布前必须显式传入 confirmed: true（人工确认闸门）。" });
      }
      if (body.revision !== undefined && body.revision !== ctx.database.getDraft(draftId)?.updatedAt) {
        throw new ChatSessionError("稿件已变化，请重新预览。", 409);
      }
      const outcome = await approveAndPublishDraft(ctx.config, ctx.database, draftId,
        draft.platform === "x" ? {
          route: requiredString(body.route, "route", 40),
          handle: requiredString(body.handle, "handle", 16),
          revision: requiredString(body.revision, "revision", 50),
        } : undefined);
      return sendJson(res, 200, outcome);
    }
  }

  if (pathname === "/api/publish-logs" && method === "GET") {
    return sendJson(res, 200, { logs: ctx.database.listPublishLogs(undefined, 50) });
  }

  // ---------------- Chat Sessions ----------------
  if (pathname === "/api/chats" && method === "GET") {
    const personaId = parsedUrl.searchParams.get("personaId") ?? undefined;
    return sendJson(res, 200, { chats: ctx.database.listChats(personaId, 50) });
  }
  if (pathname === "/api/chats" && method === "POST") {
    const body = await readJsonBody(req);
    const persona = (typeof body.personaId === "string" ? ctx.database.getPersona(body.personaId) : undefined)
      ?? ctx.database.getDefaultPersona()
      ?? (await ensureStarterPersona(ctx.database));
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 80) : "新创作会话";
    const chat = ctx.database.createChat(persona.id, title);
    return sendJson(res, 201, { chat: { ...chat, messages: [] } });
  }

  const chatMatch = /^\/api\/chats\/([^/]+)$/.exec(pathname);
  if (chatMatch) {
    const chatId = decodeURIComponent(chatMatch[1]!);
    if (method === "GET") {
      const chat = ctx.database.getChat(chatId);
      if (!chat) return sendJson(res, 404, { error: "会话不存在。" });
      return sendJson(res, 200, { chat: chatResponse(ctx, chat) });
    }
    if (method === "DELETE") {
      const chat = ctx.database.getChat(chatId);
      if (!chat) return sendJson(res, 404, { error: "会话不存在。" });
      ctx.database.inTransaction(() => {
        ctx.newsroom.removeCreationHistory(chat.personaId, { chatId });
        ctx.sessions.delete(chatId);
      });
      return sendJson(res, 200, { deleted: true });
    }
  }

  const chatVersionMatch = /^\/api\/chats\/([^/]+)\/versions\/([^/]+)$/.exec(pathname);
  if (chatVersionMatch && method === "GET") {
    const chatId = decodeURIComponent(chatVersionMatch[1]!);
    const id = decodeURIComponent(chatVersionMatch[2]!);
    const version = ctx.database.getChatVersion(chatId, id);
    if (!version) return sendJson(res, 404, { error: "历史版本不存在。" });
    return sendJson(res, 200, {
      messages: visibleChatMessages(version.messages, chatId, { id, turn: version.turn }),
      previews: version.creation?.previews?.filter(preview => preview.turn === undefined || preview.turn >= version.turn) ?? [],
    });
  }

  const chatImageMatch = /^\/api\/chats\/([^/]+)(?:\/versions\/([^/]+))?\/images\/(\d+)\/(\d+)$/.exec(pathname);
  if (chatImageMatch && method === "GET") {
    const id = decodeURIComponent(chatImageMatch[1]!);
    const version = chatImageMatch[2];
    const messages = version
      ? ctx.database.getChatVersion(id, decodeURIComponent(version))?.messages
      : ctx.database.getChat(id)?.messages;
    const image = userMessageImages(messages?.[Number(chatImageMatch[3])])[Number(chatImageMatch[4])];
    if (!image) return sendJson(res, 404, { error: "图片不存在。" });
    res.writeHead(200, {
      "Content-Type": image.mimeType,
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(Buffer.from(image.data, "base64"));
    return;
  }

  const chatInterrupt = /^\/api\/chats\/([^/]+)\/interrupt$/.exec(pathname);
  if (chatInterrupt && method === "POST") {
    const chatId = decodeURIComponent(chatInterrupt[1]!);
    return sendJson(res, 200, { stopping: ctx.sessions.interrupt(chatId) });
  }

  const creationSave = /^\/api\/chats\/([^/]+)\/creation\/save$/.exec(pathname);
  if (creationSave && method === "POST") {
    const chatId = decodeURIComponent(creationSave[1]!);
    const body = await readJsonBody(req);
    const chat = ctx.database.getChat(chatId);
    if (!chat) return sendJson(res, 404, { error: "会话不存在。" });
    if (ctx.sessions.isBusy(chatId)) throw new ChatSessionError("当前会话正在生成，请稍后再保存。", 409);
    return sendJson(res, 200, saveCreation(ctx.database, ctx.newsroom, chat, body.previewId));
  }

  const chatRevise = /^\/api\/chats\/([^/]+)\/messages\/(\d+)\/revise$/.exec(pathname);
  if (chatRevise && method === "POST") {
    const { message: input } = await readJsonBody(req);
    const chatId = decodeURIComponent(chatRevise[1]!);
    const source = ctx.database.getChat(chatId);
    if (!source) throw new ChatSessionError("会话不存在。", 404);
    if (ctx.sessions.isBusy(chatId)) throw new ChatSessionError("请等待当前回答完成后再修改消息。", 409);
    const turn = Number(chatRevise[2]);
    const original = source.messages[turn] as AgentMessage | undefined;
    if (original?.role !== "user") throw new ChatSessionError("找不到可修改的用户消息。", 404);

    const images = userMessageImages(original);
    const message = typeof input === "string" && !input.trim() && images.length
      ? "请根据图片提炼可用素材，并给出写作方向。"
      : requiredString(input, "消息", 20_000);
    const agent = await ctx.sessions.acquire(chatId);
    try {
      if (images.length && !agent.state.model.input.includes("image")) {
        throw new ChatSessionError("当前模型只接收文字。切换到支持图片的模型后可重新提交。", 422);
      }
      const creation = rewindCreation(source, turn);
      const messages: AgentMessage[] = [...(source.messages.slice(0, turn) as AgentMessage[]), {
        role: "user", content: [{ type: "text", text: message }, ...images], timestamp: Date.now(),
      }];
      ctx.database.inTransaction(() => {
        ctx.database.archiveChatVersion({
          ...source, creation: source.creation && { ...source.creation, previews: creationPreviews(source) },
        }, turn);
        ctx.database.saveChatState(chatId, { messages, status: "running", error: null });
        ctx.database.setChatCompaction(chatId, undefined);
        if (creation) ctx.database.saveChatCreation(chatId, creation);
      });
      agent.state.messages = [...messages];
      restoreChatCompaction(agent, undefined);
      void runChatTurn(ctx, { ...source, messages, creation }, agent, message, { resume: true }).catch(error => console.error(error));
    } catch (error) {
      ctx.sessions.release(chatId);
      throw error;
    }
    return sendJson(res, 202, { chat: chatResponse(ctx, ctx.database.getChat(chatId)!) });
  }

  const chatMsgMatch = /^\/api\/chats\/([^/]+)\/messages$/.exec(pathname);
  if (chatMsgMatch && method === "POST") {
    const chatId = decodeURIComponent(chatMsgMatch[1]!);
    const body = await readJsonBody(req, 28 * 1024 * 1024);
    const images = parseChatImages(body.images);
    const imageOnly = images.length > 0 && (body.message === undefined || (typeof body.message === "string" && !body.message.trim()));
    const message = imageOnly
      ? "请根据图片提炼可用素材，并给出写作方向。"
      : requiredString(body.message, "创作素材", 20_000);
    const stored = ctx.database.getChat(chatId);
    if (!stored) return sendJson(res, 404, { error: "会话不存在。" });

    const agent = await ctx.sessions.acquire(chatId);
    if (images.length && !agent.state.model.input.includes("image")) {
      ctx.sessions.release(chatId);
      return sendJson(res, 422, { error: "当前模型只接收文字。请在发送按钮旁切换到支持图片的模型。" });
    }
    const result = await runChatTurn(ctx, stored, agent, message, { images, imageOnly });
    return sendJson(res, result.status, result.body);
  }

  // ---------------- MCP Hub ----------------
  if (pathname === "/api/mcp" && method === "GET") {
    return sendJson(res, 200, { servers: ctx.database.listMcpServers().map(publicMcpServer) });
  }
  if (pathname === "/api/mcp" && method === "POST") {
    const body = await readJsonBody(req);
    const name = requiredString(body.name, "name", 80);
    const transport: McpTransportType = body.transport === "stdio" ? "stdio" : "http";
    if (transport === "http" && (typeof body.endpoint !== "string" || !/^https?:\/\//.test(body.endpoint.trim()))) {
      return sendJson(res, 400, { error: "HTTP MCP 必须提供有效的 http/https endpoint。" });
    }
    if (transport === "stdio" && (typeof body.command !== "string" || !body.command.trim())) {
      return sendJson(res, 400, { error: "Stdio MCP 必须提供 command（如 npx 或 xurl）。" });
    }
    const created = ctx.database.insertMcpServer({
      name,
      transport,
      endpoint: typeof body.endpoint === "string" ? body.endpoint.trim() : "",
      command: typeof body.command === "string" ? body.command.trim() : null,
      args: Array.isArray(body.args) ? body.args.filter((x): x is string => typeof x === "string") : [],
      env: body.env && typeof body.env === "object" && !Array.isArray(body.env) ? (body.env as Record<string, string>) : {},
      enabled: body.enabled !== false,
      readOnly: body.readOnly !== false,
      bearerToken: typeof body.bearerToken === "string" && body.bearerToken.trim() ? body.bearerToken.trim() : null,
      description: typeof body.description === "string" ? body.description.trim() : "",
    });
    ctx.sessions.invalidateAgents();
    return sendJson(res, 201, { server: publicMcpServer(created) });
  }

  const mcpMatch = /^\/api\/mcp\/([^/]+)$/.exec(pathname);
  if (mcpMatch) {
    const id = decodeURIComponent(mcpMatch[1]!);
    if (method === "PATCH") {
      const body = await readJsonBody(req);
      const updated = ctx.database.updateMcpServer(id, {
        ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
        ...(typeof body.endpoint === "string" ? { endpoint: body.endpoint.trim() } : {}),
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.readOnly === "boolean" ? { readOnly: body.readOnly } : {}),
        ...(typeof body.bearerToken === "string" ? { bearerToken: body.bearerToken.trim() || null } : {}),
        ...(typeof body.description === "string" ? { description: body.description.trim() } : {}),
      });
      if (!updated) return sendJson(res, 404, { error: "MCP 不存在。" });
      ctx.sessions.invalidateAgents();
      return sendJson(res, 200, { server: publicMcpServer(updated) });
    }
    if (method === "DELETE") {
      const deleted = ctx.database.deleteMcpServer(id);
      if (!deleted) return sendJson(res, 400, { error: "MCP 不存在或属于系统内置 MCP 无法删除。" });
      ctx.sessions.invalidateAgents();
      return sendJson(res, 200, { deleted: true });
    }
  }

  const mcpRefreshMatch = /^\/api\/mcp\/([^/]+)\/refresh$/.exec(pathname);
  if (mcpRefreshMatch && method === "POST") {
    const id = decodeURIComponent(mcpRefreshMatch[1]!);
    const updated = await refreshMcpServerTools(ctx.database, id);
    ctx.sessions.invalidateAgents();
    return sendJson(res, 200, { server: publicMcpServer(updated) });
  }

  // ---------------- Settings & Cursor Provider ----------------
  if (pathname === "/api/settings" && method === "GET") {
    return sendJson(res, 200, { settings: await publicSettings(ctx.config), integrations: integrationStatus(ctx) });
  }
  if (pathname === "/api/settings" && method === "POST") {
    const body = await readJsonBody(req);
    if (typeof body.thinkingLevel === "string" && !isThinkingLevel(body.thinkingLevel)) {
      return sendJson(res, 400, { error: `思考深度必须是：${thinkingLevels.join("、")}。` });
    }
    const updates: Record<string, string> = {};
    const keys: Array<[string, string]> = [
      ["provider", "PI_PROVIDER"],
      ["thinkingLevel", "PI_THINKING_LEVEL"],
      ["apiBaseUrl", "PI_BASE_URL"],
      ["apiKey", "PI_API_KEY"],
    ];
    for (const [field, envKey] of keys) {
      if (typeof body[field] === "string") {
        updates[envKey] = body[field].trim();
      }
    }
    let models: string[] | undefined;
    if (body.models !== undefined) {
      if (!Array.isArray(body.models) || body.models.some((item) => typeof item !== "string")) {
        return sendJson(res, 400, { error: "模型列表格式不正确。" });
      }
      models = [...new Set(body.models.map((item) => item.trim()).filter(Boolean))];
      if (!models.length) return sendJson(res, 400, { error: "请至少启用一个模型。" });
      if (models.length > 100) return sendJson(res, 400, { error: "最多只能启用 100 个模型。" });
      if (models.some((id) => id.length > 200)) {
        return sendJson(res, 400, { error: "模型名称不能超过 200 个字符。" });
      }
    }
    const requestedModel = typeof body.model === "string" ? body.model.trim() : undefined;
    let activeModel = requestedModel || ctx.config.model;
    if (models) {
      if (!models.includes(activeModel)) {
        if (requestedModel) return sendJson(res, 400, { error: "当前使用的模型必须在已启用的模型列表中。" });
        activeModel = models[0]!;
      }
      updates.PI_MODELS = JSON.stringify(models);
      updates.PI_MODEL = activeModel;
    } else if (requestedModel) {
      const enabled = [...new Set([ctx.config.model, ...(ctx.config.models ?? [])])];
      if (!enabled.includes(requestedModel)) {
        return sendJson(res, 400, { error: "请先在设置中启用该模型。" });
      }
      updates.PI_MODEL = requestedModel;
    }
    if (typeof body.modelImages === "boolean") updates.PI_MODEL_IMAGES = String(body.modelImages);
    await updateLocalEnv(updates);
    const next = ctx.reloadConfig();
    return sendJson(res, 200, { settings: await publicSettings(next), integrations: integrationStatus(ctx) });
  }

  if (pathname === "/api/models" && method === "GET") {
    const provider = (parsedUrl.searchParams.get("provider") || ctx.config.provider).trim();
    const baseUrlParam = parsedUrl.searchParams.get("baseUrl");
    const baseUrl = baseUrlParam !== null ? baseUrlParam.trim() || undefined : ctx.config.apiBaseUrl;
    const apiKey = parsedUrl.searchParams.get("apiKey")?.trim() || undefined;
    try {
      return sendJson(res, 200, { models: await listProviderModels({ provider, baseUrl, apiKey }) });
    } catch (error) {
      return sendJson(res, 502, { error: error instanceof Error ? error.message : "读取模型列表失败。" });
    }
  }

  if (pathname === "/api/model-capabilities" && method === "GET") {
    const provider = (parsedUrl.searchParams.get("provider") || ctx.config.provider).trim();
    const model = (parsedUrl.searchParams.get("model") || ctx.config.model).trim();
    const baseUrl = parsedUrl.searchParams.get("baseUrl");
    const candidate: AppConfig = {
      ...ctx.config,
      provider,
      model,
      apiBaseUrl: baseUrl !== null ? baseUrl.trim() || undefined : ctx.config.apiBaseUrl,
    };
    return sendJson(res, 200, await resolveModelCapabilities(candidate));
  }

  const cursorMatch = /^\/api\/cursor\/(status|login|logout|models)$/.exec(pathname);
  if (cursorMatch && method === "POST") {
    const action = cursorMatch[1] as CursorCommand;
    const output = await cursorCommand(action);
    return sendJson(res, 200, { output });
  }

  // ---------------- Static Frontend ----------------
  if (method === "GET" || method === "HEAD") {
    if (pathname === "/site" || pathname === "/site/") {
      return serveSafeFile(res, siteDirectory, "index.html", method === "HEAD");
    }
    if (pathname.startsWith("/site/")) {
      return serveSafeFile(res, siteDirectory, pathname.slice("/site/".length), method === "HEAD");
    }
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    return serveSafeFile(res, webDirectory, rel, method === "HEAD");
  }

  sendJson(res, 404, { error: "Not Found" });
}

async function publicSettings(config: AppConfig) {
  const capabilities = await resolveModelCapabilities(config);
  return {
    provider: config.provider,
    model: config.model,
    models: config.models,
    thinkingLevel: capabilities.thinkingLevel,
    thinkingLevels: capabilities.supportedThinkingLevels,
    apiBaseUrl: config.apiBaseUrl ?? "",
    modelImages: config.modelImages === true,
    hasApiKey: Boolean(process.env.PI_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY),
    webPort: config.webPort,
  };
}

function integrationStatus(ctx: SwinggServerContext) {
  return {
    tavily: tavilySearch(ctx.database, ctx.config).status(),
    phoenix: publicPhoenixSettings(ctx.database),
  };
}

function publicMcpServer(server: McpServerRecord) {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    endpoint: server.endpoint,
    command: server.command,
    args: server.args,
    enabled: server.enabled,
    readOnly: server.readOnly,
    hasBearerToken: Boolean(server.bearerToken),
    description: server.description,
    system: server.system,
    toolCount: server.tools.length,
    tools: server.tools.map(({ name, description }) => ({ name, description })),
    lastError: server.lastError,
  };
}

async function listWechatThemes(): Promise<string[]> {
  const dir = path.join(socialScriptsDirectory, "themes");
  if (!existsSync(dir)) return ["refined-blue"];
  const { readdir } = await import("node:fs/promises");
  const files = await readdir(dir);
  return files.filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort();
}

async function updateLocalEnv(updates: Record<string, string>): Promise<void> {
  await mkdir(path.dirname(projectEnvPath), { recursive: true });
  let content = existsSync(projectEnvPath) ? await readFile(projectEnvPath, "utf8") : "";
  for (const [key, value] of Object.entries(updates)) {
    process.env[key] = value;
    const regex = new RegExp(`^${key}\\s*=.*$`, "m");
    const line = `${key}=${value}`;
    content = regex.test(content) ? content.replace(regex, line) : `${content.trimEnd()}\n${line}\n`;
  }
  await writeFile(projectEnvPath, content.trimStart(), { encoding: "utf8", mode: 0o600 });
  await chmod(projectEnvPath, 0o600);
}

async function serveSafeFile(res: ServerResponse, rootDir: string, relativePath: string, headOnly = false): Promise<void> {
  const resolvedRoot = path.resolve(rootDir);
  const fullPath = path.resolve(resolvedRoot, relativePath);
  if (!fullPath.startsWith(resolvedRoot + path.sep) && fullPath !== resolvedRoot) {
    return sendJson(res, 403, { error: "Forbidden" });
  }
  try {
    const info = await stat(fullPath);
    if (!info.isFile()) return sendJson(res, 404, { error: "Not Found" });
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    if (headOnly) {
      res.end();
      return;
    }
    const data = await readFile(fullPath);
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not Found" });
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage, limit = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limit) throw new ChatSessionError("请求内容超过大小限制。", 413);
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new ChatSessionError("请求体必须是合法 JSON。", 400);
  }
}

function parseChatImages(value: unknown): ImageContent[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4) {
    throw new ChatSessionError("每条消息最多添加 4 张图片。", 400);
  }
  return value.map((item) => {
    const { bytes, extension } = parseLocalDraftImage(item, 5);
    return { type: "image", mimeType: extension === ".png" ? "image/png" : "image/jpeg", data: bytes.toString("base64") };
  });
}

function parseLocalDraftImage(value: unknown, maxMegabytes = 10) {
  const match = typeof value === "string" && /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new ChatSessionError("请选择 JPG 或 PNG 格式的图片。", 400);
  const bytes = Buffer.from(match[2]!, "base64");
  if (bytes.length > maxMegabytes * 1024 * 1024) throw new ChatSessionError(`请选择 ${maxMegabytes} MB 以内的图片。`, 413);
  const png = match[1] === "png";
  const signature = png ? "89504e470d0a1a0a" : "ffd8ff";
  if (!bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, "hex"))) {
    throw new ChatSessionError("文件内容与图片格式不符。", 400);
  }
  return { bytes, extension: png ? ".png" : ".jpg" };
}

function requiredString(value: unknown, field: string, maxLen: number): string {
  if (typeof value !== "string" || !value.trim()) throw new ChatSessionError(`${field} 不能为空。`, 400);
  const trimmed = value.trim();
  if (trimmed.length > maxLen) throw new ChatSessionError(`${field} 不能超过 ${maxLen} 字符。`, 400);
  return trimmed;
}

function parsePlatform(value: unknown): PlatformId {
  if (value === "x" || value === "wechat_oa" || value === "xiaohongshu") return value;
  throw new ChatSessionError("platform 必须是 x、wechat_oa 或 xiaohongshu。", 400);
}

function parseContentType(value: unknown, platform: PlatformId): DraftContentType {
  if (value === "post" || value === "thread" || value === "article" || value === "wechat_article" || value === "xhs_note") {
    return value;
  }
  return platform === "wechat_oa" ? "wechat_article" : platform === "xiaohongshu" ? "xhs_note" : "post";
}

// Direct entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { server, ctx } = await createSwinggApp();
  server.listen(ctx.config.webPort, "127.0.0.1", () => {
    ctx.newsroom.tick();
    setInterval(() => ctx.newsroom.tick(), 60000).unref();
    console.log(`Swingg 工作台已启动：http://127.0.0.1:${ctx.config.webPort}`);
    console.log(`模型：${ctx.config.provider}/${ctx.config.model} · 工作区：${projectRoot}`);
  });
  const shutdown = async () => {
    server.close();
    stopXhsServices();
    await ctx.sessions.shutdown();
    ctx.database.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}
