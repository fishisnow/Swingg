import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { StoredChat, SwinggDatabase } from "../storage/database.js";
import { restoreChatCompaction } from "./compaction.js";

export class ChatSessionError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

interface LoadedSession {
  agent?: Agent;
  busy: boolean;
  interrupted?: boolean;
  stale?: boolean;
  lastUsedAt: number;
}

export class PersistentChatSessions {
  private readonly loaded = new Map<string, LoadedSession>();

  constructor(
    private readonly database: SwinggDatabase,
    private readonly createAgentForPersona: (personaId: string, chat: StoredChat) => Promise<Agent>,
  ) {}

  async acquire(id: string): Promise<Agent> {
    const stored = this.database.getChat(id);
    if (!stored) throw new ChatSessionError("会话不存在或已删除。", 404);
    let session = this.loaded.get(id);
    if (session?.busy) throw new ChatSessionError("当前会话仍在生成回答，请稍后再试。", 409);
    if (!session) {
      session = { busy: false, lastUsedAt: Date.now() };
      this.loaded.set(id, session);
    }
    session.busy = true;
    session.interrupted = false;
    try {
      if (!session.agent) {
        const agent = await this.createAgentForPersona(stored.personaId, stored);
        agent.sessionId = id;
        agent.state.messages = stored.messages as AgentMessage[];
        restoreChatCompaction(agent, stored.compaction);
        session.agent = agent;
      }
      session.lastUsedAt = Date.now();
      return session.agent;
    } catch (error) {
      session.busy = false;
      throw error;
    }
  }

  release(id: string): void {
    const session = this.loaded.get(id);
    if (session) {
      session.busy = false;
      if (session.stale) {
        delete session.agent;
        delete session.stale;
      }
      session.lastUsedAt = Date.now();
    }
  }

  isBusy(id: string): boolean {
    return this.loaded.get(id)?.busy ?? false;
  }

  interrupt(id: string): boolean {
    const session = this.loaded.get(id);
    if (!session?.busy) return false;
    if (!session.interrupted) {
      session.interrupted = true;
      session.agent?.abort();
    }
    return true;
  }

  wasInterrupted(id: string): boolean {
    return this.loaded.get(id)?.interrupted ?? false;
  }

  liveMessages(id: string): unknown[] | undefined {
    const session = this.loaded.get(id);
    if (!session?.busy || !session.agent) return undefined;
    const streaming = session.agent.state.streamingMessage;
    return streaming ? [...session.agent.state.messages, streaming] : session.agent.state.messages;
  }

  delete(id: string): boolean {
    if (this.isBusy(id)) throw new ChatSessionError("请等待当前回答完成后再删除会话。", 409);
    const removed = this.database.deleteChat(id);
    this.loaded.delete(id);
    return removed;
  }

  invalidateAgents(): void {
    for (const session of this.loaded.values()) {
      if (session.busy) session.stale = true;
      else delete session.agent;
    }
  }

  async shutdown(): Promise<void> {
    const agents = [...this.loaded.values()].flatMap((session) => (session.agent ? [session.agent] : []));
    for (const agent of agents) agent.abort();
    await Promise.all(agents.map((agent) => agent.waitForIdle()));
  }
}

export interface VisibleChatMessage {
  role: "user" | "assistant";
  text: string;
  thinking: string;
  error: string | null;
  tools: string[];
  durationMs: number | null;
  images?: string[];
  turn?: number;
}

export function userMessageImages(message: unknown): ImageContent[] {
  const user = message as { role?: unknown; content?: unknown } | null;
  if (user?.role !== "user" || !Array.isArray(user.content)) return [];
  return user.content.filter((item): item is ImageContent => item?.type === "image"
    && (item.mimeType === "image/png" || item.mimeType === "image/jpeg")
    && typeof item.data === "string");
}

export function visibleChatMessages(
  messages: readonly unknown[],
  chatId: string,
  version?: { id: string; turn: number },
): VisibleChatMessage[] {
  const imageBase = `/api/chats/${encodeURIComponent(chatId)}${version ? "/versions/" + encodeURIComponent(version.id) : ""}`;
  const visible: VisibleChatMessage[] = [];
  let pendingText: string[] = [];
  let pendingThinking: string[] = [];
  let pendingTools: string[] = [];
  let pendingError: string | null = null;
  let turnOpen = false;
  let startedAt: number | null = null;
  let endedAt: number | null = null;
  let turn = 0;

  const flush = () => {
    if (!turnOpen) return;
    if (pendingText.length === 0 && pendingThinking.length === 0 && pendingTools.length === 0 && !pendingError) {
      turnOpen = false;
      return;
    }
    visible.push({
      role: "assistant",
      turn,
      text: pendingText.join("\n\n").trim(),
      thinking: pendingThinking.join("\n\n").trim(),
      error: pendingError,
      tools: [...new Set(pendingTools)],
      durationMs: startedAt != null && endedAt != null && endedAt >= startedAt ? endedAt - startedAt : null,
    });
    pendingText = [];
    pendingThinking = [];
    pendingTools = [];
    pendingError = null;
    turnOpen = false;
  };

  for (const [index, item] of messages.entries()) {
    if (!item || typeof item !== "object") continue;
    const msg = item as Record<string, unknown>;
    const ts = typeof msg.timestamp === "number" ? msg.timestamp : null;
    if (msg.role === "user") {
      flush();
      const text = extractText(msg.content);
      const images = userMessageImages(msg).map((_, image) => `${imageBase}/images/${index}/${image}`);
      if (!text && !images.length) continue;
      turnOpen = true;
      turn = index + (version?.turn ?? 0);
      startedAt = ts;
      endedAt = ts;
      visible.push({ role: "user", turn, text, thinking: "", error: null, tools: [], durationMs: null, ...(images.length ? { images } : {}) });
      continue;
    }
    if (!turnOpen) continue;
    if (ts != null) endedAt = ts;
    if (msg.role !== "assistant") continue;
    const text = extractText(msg.content);
    if (text) pendingText.push(text);
    const thinking = extractThinking(msg.content);
    if (thinking) pendingThinking.push(thinking);
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block && typeof block === "object" && (block as { type?: unknown }).type === "toolCall") {
          const name = (block as { name?: unknown }).name;
          if (typeof name === "string" && name) pendingTools.push(name);
        }
      }
    }
    if (typeof msg.errorMessage === "string" && msg.errorMessage) pendingError = msg.errorMessage;
  }
  flush();
  return visible;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: "text"; text: string } => Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string"))
    .map((part) => part.text)
    .join("");
}

function extractThinking(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: "thinking"; thinking: string } => Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "thinking" && typeof (part as { thinking?: unknown }).thinking === "string"))
    .map((part) => part.thinking)
    .join("");
}
