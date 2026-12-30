import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { SwiftPostDatabase } from "../storage/database.js";
import { restoreChatCompaction } from "./compaction.js";

export class ChatSessionError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

interface LoadedSession {
  agent?: Agent;
  busy: boolean;
  lastUsedAt: number;
}

export class PersistentChatSessions {
  private readonly loaded = new Map<string, LoadedSession>();

  constructor(
    private readonly database: SwiftPostDatabase,
    private readonly createAgentForPersona: (personaId: string) => Promise<Agent>,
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
    try {
      if (!session.agent) {
        const agent = await this.createAgentForPersona(stored.personaId);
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
      session.lastUsedAt = Date.now();
    }
  }

  isBusy(id: string): boolean {
    return this.loaded.get(id)?.busy ?? false;
  }

  delete(id: string): boolean {
    if (this.isBusy(id)) throw new ChatSessionError("请等待当前回答完成后再删除会话。", 409);
    const removed = this.database.deleteChat(id);
    this.loaded.delete(id);
    return removed;
  }

  dropIdleAgents(): void {
    for (const session of this.loaded.values()) {
      if (!session.busy) delete session.agent;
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
  error: string | null;
  tools: string[];
  durationMs: number | null;
}

export function visibleChatMessages(messages: readonly unknown[]): VisibleChatMessage[] {
  const visible: VisibleChatMessage[] = [];
  let pendingText: string[] = [];
  let pendingTools: string[] = [];
  let pendingError: string | null = null;
  let turnOpen = false;
  let startedAt: number | null = null;
  let endedAt: number | null = null;

  const flush = () => {
    if (!turnOpen) return;
    if (pendingText.length === 0 && pendingTools.length === 0 && !pendingError) {
      turnOpen = false;
      return;
    }
    visible.push({
      role: "assistant",
      text: pendingText.join("\n\n").trim(),
      error: pendingError,
      tools: [...new Set(pendingTools)],
      durationMs: startedAt != null && endedAt != null && endedAt >= startedAt ? endedAt - startedAt : null,
    });
    pendingText = [];
    pendingTools = [];
    pendingError = null;
    turnOpen = false;
  };

  for (const item of messages) {
    if (!item || typeof item !== "object") continue;
    const msg = item as Record<string, unknown>;
    const ts = typeof msg.timestamp === "number" ? msg.timestamp : null;
    if (msg.role === "user") {
      flush();
      const text = extractText(msg.content);
      if (!text) continue;
      turnOpen = true;
      startedAt = ts;
      endedAt = ts;
      visible.push({ role: "user", text, error: null, tools: [], durationMs: null });
      continue;
    }
    if (!turnOpen) continue;
    if (ts != null) endedAt = ts;
    if (msg.role !== "assistant") continue;
    const text = extractText(msg.content);
    if (text) pendingText.push(text);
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
