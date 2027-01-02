import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Agent } from "@earendil-works/pi-agent-core";
import { clampThinkingLevel, createProvider, envApiKeyAuth, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { fetch as undiciFetch, getGlobalDispatcher } from "undici";
import type { AgentTool, FinishTurn } from "@earendil-works/pi-agent-core";
import type { AppConfig, ThinkingLevel } from "../config.js";
import { systemPromptPath } from "../project-paths.js";
import { cursorProvider } from "./cursor-provider.js";

export interface SocialAgentOptions {
  tools?: AgentTool<any>[];
  editorialPrompt?: string;
  systemPromptAppend?: string;
  finishTurn?: FinishTurn;
  maxTurns?: number;
  modelTimeoutMs?: number;
}

export interface ModelCapabilities {
  reasoning: boolean;
  supportedThinkingLevels: ThinkingLevel[];
  thinkingLevel: ThinkingLevel;
}

let builtinModelCache: ReturnType<typeof builtinModels> | undefined;

function allBuiltinModels() {
  return (builtinModelCache ??= builtinModels()).getModels();
}

export function thinkingLevelMapForModelId(modelId: string, provider?: string) {
  const id = modelId.trim().toLowerCase();
  if (!id) return undefined;
  const models = allBuiltinModels();
  const exact = models.filter((model) => model.id.toLowerCase() === id);
  const match = exact.find((model) => provider && model.provider === provider) ?? exact[0];
  if (match?.thinkingLevelMap) return match.thinkingLevelMap;
  const prefixed = models
    .filter((model) => model.thinkingLevelMap && id.startsWith(model.id.toLowerCase()))
    .sort((a, b) => b.id.length - a.id.length);
  return prefixed[0]?.thinkingLevelMap;
}

const capabilityCache = new Map<string, { at: number; value: ModelCapabilities }>();
const capabilityTtlMs = 5 * 60_000;

export async function resolveModelCapabilities(config: AppConfig): Promise<ModelCapabilities> {
  const key = [
    config.provider,
    config.model,
    config.apiBaseUrl ?? "",
    config.thinkingLevel,
  ].join("\n");
  const cached = capabilityCache.get(key);
  if (cached && Date.now() - cached.at < capabilityTtlMs) return cached.value;
  let value: ModelCapabilities;
  try {
    const models = await resolveModels(config);
    const model = models.getModel(config.provider, config.model);
    if (!model) {
      value = { reasoning: false, supportedThinkingLevels: ["off"], thinkingLevel: "off" };
    } else {
      const supported = getSupportedThinkingLevels(model) as ThinkingLevel[];
      value = {
        reasoning: model.reasoning,
        supportedThinkingLevels: supported.length ? supported : ["off"],
        thinkingLevel: clampThinkingLevel(model, config.thinkingLevel) as ThinkingLevel,
      };
    }
  } catch {
    value = { reasoning: false, supportedThinkingLevels: ["off"], thinkingLevel: "off" };
  }
  capabilityCache.set(key, { at: Date.now(), value });
  return value;
}

export async function createSocialAgent(config: AppConfig, options: SocialAgentOptions = {}): Promise<Agent> {
  const models = await resolveModels(config);
  const model = models.getModel(config.provider, config.model);
  if (!model) {
    const examples = models.getModels(config.provider).slice(0, 8).map((item) => item.id);
    const hint = examples.length > 0 ? ` Known ${config.provider} models: ${examples.join(", ")}.` : "";
    const customHint = config.apiBaseUrl ? "" : " For OpenAI-compatible gateways, set PI_BASE_URL and PI_API_KEY.";
    throw new Error(`Unknown Pi model: ${config.provider}/${config.model}.${hint}${customHint}`);
  }

  const systemPrompt = options.editorialPrompt ?? [
    await readFile(systemPromptPath, "utf8"),
    options.systemPromptAppend?.trim(),
  ].filter(Boolean).join("\n\n");
  const thinkingLevel = clampThinkingLevel(model, config.thinkingLevel) as ThinkingLevel;

  const tools = options.tools ?? [];
  const allowed = new Set(tools.map((tool) => tool.name));
  const maxTurns = options.maxTurns;
  const userFinishTurn = options.finishTurn;

  const finishTurn: FinishTurn | undefined = (maxTurns == null && !userFinishTurn)
    ? undefined
    : async (turn, signal) => {
      if (turn.message.stopReason === "error" || turn.message.stopReason === "aborted") return undefined;
      if (userFinishTurn) {
        const decision = await userFinishTurn(turn, signal);
        if (decision) return decision;
      }
      if (maxTurns != null) {
        if (turn.newMessages.filter(message => message.role === "assistant").length >= maxTurns) return { action: "end" };
      }
      return undefined;
    };

  const timeoutMs = options.modelTimeoutMs;
  const openAITransport = timeoutMs !== undefined && model.api === "openai-completions"
    ? getGlobalDispatcher().compose(dispatch => (request, handler) =>
      dispatch({ ...request, headersTimeout: timeoutMs, bodyTimeout: timeoutMs }, handler))
    : undefined;
  const fetch = openAITransport
    ? ((input: Parameters<typeof undiciFetch>[0], init?: Parameters<typeof undiciFetch>[1]) =>
      undiciFetch(input, { ...init, dispatcher: openAITransport })) as unknown as typeof globalThis.fetch
    : undefined;

  return new Agent({
    initialState: {
      systemPrompt,
      model,
      thinkingLevel,
      tools,
    },
    streamFn: timeoutMs === undefined
      ? models.streamSimple.bind(models)
      : (selectedModel, context, streamOptions) => models.streamSimple(selectedModel, context, {
        timeoutMs,
        ...(fetch ? { fetch } : {}),
        ...streamOptions,
      }),
    sessionId: randomUUID(),
    toolExecution: "parallel",
    ...(finishTurn ? { finishTurn } : {}),
    beforeToolCall: async ({ toolCall }) => {
      if (!allowed.has(toolCall.name)) {
        return { block: true, reason: `Tool ${toolCall.name} is not allowed by Swingg safety policy.` };
      }
      return undefined;
    },
  });
}

async function resolveModels(config: AppConfig) {
  const models = builtinModels();
  const configured = [...new Set([config.model, ...(config.models ?? [])].map((id) => id.trim()).filter(Boolean))];
  if (config.provider === "cursor") {
    models.setProvider(await cursorProvider(configured, config.model));
    return models;
  }
  if (!config.apiBaseUrl) return models;

  const baseUrl = config.apiBaseUrl.replace(/\/+$/, "");
  const apiKeyEnvNames = [
    "PI_API_KEY",
    `${config.provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`,
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
  ];
  const customModels: Model<"openai-completions">[] = configured.map((modelId) => {
    const isQwen = /qwen/i.test(config.provider) || /qwen/i.test(modelId);
    const thinkingLevelMap = thinkingLevelMapForModelId(modelId, config.provider);
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: config.provider,
      baseUrl,
      reasoning: true,
      input: config.modelImages ? ["text", "image"] : models.getModel(config.provider, modelId)?.input ?? ["text"],
      cost: {
        input: config.modelCostInputPerMillion ?? 0,
        output: config.modelCostOutputPerMillion ?? 0,
        cacheRead: 0,
        cacheWrite: 0,
      },
      contextWindow: 0,
      maxTokens: Number.NaN,
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        ...(isQwen ? { thinkingFormat: "qwen" as const } : {}),
      },
    };
  });
  models.setProvider(createProvider({
    id: config.provider,
    name: config.provider,
    baseUrl,
    auth: { apiKey: envApiKeyAuth("Pi API key", apiKeyEnvNames) },
    models: customModels,
    api: openAICompletionsApi(),
  }));
  return models;
}
