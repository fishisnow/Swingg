import type { Agent, AgentMessage, PrepareRequest, StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, Model } from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import {
  compact,
  DEFAULT_COMPACTION_SETTINGS,
  estimateTokens,
  findCutPoint,
  SessionManager,
  shouldCompact,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { ChatCompactionState } from "../storage/database.js";

const FALLBACK_CONTEXT_WINDOW = 128_000;
const SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const SUMMARY_SUFFIX = "\n</summary>";
const OMITTED_SUMMARY = "更早的对话因为上下文长度被省略，完整记录仍保留在本机 SQLite 中。";
const LIMIT_PATTERNS = [
  /tokens > ([\d,]+) maximum/i,
  /maximum context length(?: of| \()\s*([\d,]+)/i,
  /maximum prompt length is ([\d,]+)/i,
  /maximum number of tokens allowed \(([\d,]+)\)/i,
  /exceeds the limit of ([\d,]+)/i,
];

interface TokenBudget {
  enabled: true;
  reserveTokens: number;
  keepRecentTokens: number;
}

interface Runtime {
  checkpoint?: ChatCompactionState | undefined;
  learnedWindow?: number | undefined;
  force: boolean;
  persist?: ((checkpoint: ChatCompactionState | undefined) => void) | undefined;
}

const runtimes = new WeakMap<Agent, Runtime>();

export function projectChatContext(messages: readonly AgentMessage[], checkpoint: ChatCompactionState | undefined): AgentMessage[] {
  if (!checkpoint || checkpoint.firstKeptIndex < 1 || checkpoint.firstKeptIndex >= messages.length) return [...messages];
  let system: AgentMessage | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "system") system = messages[index];
  }
  const summary: AgentMessage = {
    role: "user",
    content: [{ type: "text", text: `${SUMMARY_PREFIX}${checkpoint.summary}${SUMMARY_SUFFIX}` }],
    timestamp: Date.now(),
  };
  const kept = messages.slice(checkpoint.firstKeptIndex).filter((message) => message.role !== "system");
  return [...(system ? [system] : []), summary, ...kept];
}

export function enableChatCompaction(agent: Agent, options: { persist?: (checkpoint: ChatCompactionState | undefined) => void } = {}): void {
  const runtime: Runtime = { force: false };
  if (options.persist) runtime.persist = options.persist;
  runtimes.set(agent, runtime);
  const previousPrepare = agent.prepareRequest;
  agent.prepareRequest = (async (request, signal) => {
    await compactIfNeeded(agent, request.context.messages, request.model, request.thinkingLevel, signal);
    return previousPrepare?.(request, signal);
  }) as PrepareRequest;
  agent.transformContext = async (messages) => projectChatContext(messages, runtimes.get(agent)?.checkpoint);
}

export function restoreChatCompaction(agent: Agent, checkpoint: ChatCompactionState | undefined): void {
  const runtime = runtimes.get(agent);
  if (!runtime) return;
  runtime.checkpoint = checkpoint;
  runtime.learnedWindow = checkpoint?.contextWindow;
}

export async function promptChat(agent: Agent, content?: string, images?: ImageContent[]): Promise<void> {
  if (content === undefined) await agent.continue();
  else await agent.prompt(content, images);
  const runtime = runtimes.get(agent);
  const last = agent.state.messages.at(-1);
  const overflow = last?.role === "assistant" ? (last as AssistantMessage) : undefined;
  if (!runtime || !overflow || !isContextOverflow(overflow, contextWindowFor(agent.state.model.contextWindow, runtime.learnedWindow))) return;
  const learned = contextWindowFromOverflow(overflow.errorMessage);
  if (learned) runtime.learnedWindow = runtime.learnedWindow ? Math.min(runtime.learnedWindow, learned) : learned;
  const messages = agent.state.messages.slice(0, -1);
  const tail = messages.at(-1);
  if (!tail || tail.role === "assistant") return;
  runtime.force = true;
  agent.state.messages = messages;
  await agent.continue();
}

function contextWindowFromOverflow(message: string | undefined): number | undefined {
  if (!message) return undefined;
  for (const pattern of LIMIT_PATTERNS) {
    const match = pattern.exec(message);
    const value = Number(match?.[1]?.replaceAll(",", ""));
    if (Number.isFinite(value) && value >= 1024) return value;
  }
  return undefined;
}

async function compactIfNeeded(
  agent: Agent,
  messages: readonly AgentMessage[],
  model: Model<any>,
  thinkingLevel: Agent["state"]["thinkingLevel"],
  signal?: AbortSignal,
): Promise<void> {
  const runtime = runtimes.get(agent);
  if (!runtime || messages.length !== agent.state.messages.length) return;
  const forced = runtime.force;
  runtime.force = false;
  const contextWindow = contextWindowFor(model.contextWindow, runtime.learnedWindow);
  const settings = settingsFor(contextWindow, forced ? 0.5 : 1);
  const projected = projectChatContext(messages, runtime.checkpoint);
  if (!forced && !shouldCompact(estimateContextSize(projected), contextWindow, settings)) return;
  const planned = planCompaction(messages, runtime.checkpoint, settings);
  if (!planned) return;
  try {
    const result = await compact(
      {
        firstKeptEntryId: planned.firstKeptEntryId,
        messagesToSummarize: planned.messagesToSummarize,
        turnPrefixMessages: planned.turnPrefixMessages,
        isSplitTurn: planned.isSplitTurn,
        tokensBefore: planned.tokensBefore,
        settings: planned.settings,
        fileOps: { read: new Set<string>(), written: new Set<string>(), edited: new Set<string>() },
        ...(planned.previousSummary ? { previousSummary: planned.previousSummary } : {}),
      },
      model,
      undefined,
      undefined,
      undefined,
      signal,
      thinkingLevel === "off" ? undefined : thinkingLevel,
      agent.streamFunction as StreamFn,
      undefined,
      undefined,
      undefined,
      agent.sessionId,
    );
    saveCheckpoint(runtime, {
      summary: result.summary,
      tokensBefore: result.tokensBefore,
      firstKeptIndex: planned.firstKeptIndex,
      ...(runtime.learnedWindow ? { contextWindow: runtime.learnedWindow } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (!forced) return;
    const summary = runtime.checkpoint?.summary ? `${runtime.checkpoint.summary}\n\n${OMITTED_SUMMARY}` : OMITTED_SUMMARY;
    saveCheckpoint(runtime, {
      summary,
      tokensBefore: planned.tokensBefore,
      firstKeptIndex: planned.firstKeptIndex,
      ...(runtime.learnedWindow ? { contextWindow: runtime.learnedWindow } : {}),
    });
  }
}

function saveCheckpoint(runtime: Runtime, checkpoint: ChatCompactionState): void {
  runtime.checkpoint = checkpoint;
  runtime.persist?.(checkpoint);
}

function planCompaction(messages: readonly AgentMessage[], checkpoint: ChatCompactionState | undefined, settings: TokenBudget) {
  const session = SessionManager.inMemory();
  const idToIndex = new Map<string, number>();
  const start = checkpoint && checkpoint.firstKeptIndex < messages.length ? checkpoint.firstKeptIndex : 0;
  if (checkpoint && start > 0) session.appendCompaction(checkpoint.summary, null, checkpoint.tokensBefore);
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message || (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult")) continue;
    idToIndex.set(session.appendMessage(message), index);
  }
  const entries = session.getBranch();
  const compactionIndex = entries.findIndex((entry) => entry.type === "compaction");
  const rangeStart = compactionIndex >= 0 ? compactionIndex + 1 : 0;
  const cut = findCutPoint(entries, rangeStart, entries.length, settings.keepRecentTokens);
  const kept = entries[cut.firstKeptEntryIndex];
  const firstKeptIndex = kept ? idToIndex.get(kept.id) : undefined;
  if (!kept || kept.type !== "message" || firstKeptIndex === undefined || firstKeptIndex <= start) return undefined;
  const historyEnd = cut.isSplitTurn ? cut.turnStartIndex : cut.firstKeptEntryIndex;
  const messagesToSummarize = messagesFrom(entries, rangeStart, historyEnd);
  const turnPrefixMessages = cut.isSplitTurn ? messagesFrom(entries, cut.turnStartIndex, cut.firstKeptEntryIndex) : [];
  if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) return undefined;
  return {
    firstKeptEntryId: kept.id,
    firstKeptIndex,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn: cut.isSplitTurn,
    tokensBefore: estimateContextSize(projectChatContext(messages, checkpoint)),
    ...(checkpoint?.summary ? { previousSummary: checkpoint.summary } : {}),
    settings,
  };
}

function messagesFrom(entries: SessionEntry[], start: number, end: number): AgentMessage[] {
  const result: AgentMessage[] = [];
  for (const entry of entries.slice(start, end)) {
    if (entry.type === "message") result.push(entry.message);
  }
  return result;
}

function contextWindowFor(declared: number, learned: number | undefined): number {
  const base = declared > 0 ? declared : FALLBACK_CONTEXT_WINDOW;
  return learned && learned > 0 && learned < base ? learned : base;
}

function settingsFor(contextWindow: number, scale: number): TokenBudget {
  const reserveTokens = Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, Math.max(256, Math.floor(contextWindow * 0.2)));
  const keepRecentTokens = Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, Math.max(256, Math.floor(contextWindow * 0.5 * scale)));
  return { enabled: true, reserveTokens, keepRecentTokens };
}

function estimateContextSize(messages: readonly AgentMessage[]): number {
  let usageIndex = -1;
  let usageTokens = 0;
  messages.forEach((message, index) => {
    if (message.role !== "assistant") return;
    const total = message.usage?.totalTokens ?? 0;
    if (total > 0) {
      usageIndex = index;
      usageTokens = total;
    }
  });
  if (usageIndex < 0) return messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  return usageTokens + messages.slice(usageIndex + 1).reduce((sum, message) => sum + estimateTokens(message), 0);
}
