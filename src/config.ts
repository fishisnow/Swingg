import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { parseTavilyKeys } from "./integrations/tavily.js";
import { projectEnvPath, socialVenvPython } from "./project-paths.js";

export const writingTurnTimeoutMs = 30 * 60_000;

export const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof thinkingLevels)[number];

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (thinkingLevels as readonly string[]).includes(value);
}

export interface AppConfig {
  provider: string;
  tavilyApiKeys?: string[];
  model: string;
  models: string[];
  thinkingLevel: ThinkingLevel;
  apiBaseUrl: string | undefined;
  timezone: string;
  webPort: number;
  socialPythonExecutable: string;
  xhsMcpBinary?: string;
  modelImages?: boolean;
  proxyUrl: string | undefined;
  modelCostInputPerMillion: number | undefined;
  modelCostOutputPerMillion: number | undefined;
  modelCostCurrency: string;
}

export function loadConfig(env?: NodeJS.ProcessEnv): AppConfig {
  if (!env) loadLocalEnv();
  const source = env ?? process.env;
  const webPort = Number.parseInt(source.SWIFTPOST_WEB_PORT?.trim() || "4320", 10);
  if (!Number.isInteger(webPort) || webPort < 1024 || webPort > 65535) {
    throw new Error("SWIFTPOST_WEB_PORT must be an integer between 1024 and 65535.");
  }
  const provider = source.PI_PROVIDER?.trim() || "cursor";
  const model = source.PI_MODEL?.trim() || (provider === "cursor" ? "auto" : "deepseek-chat");
  const models = parseModelList(source.PI_MODELS, model);
  const thinkingLevel = parseThinkingLevel(source.PI_THINKING_LEVEL);
  const modelCostInputPerMillion = optionalNonNegativeNumber(
    source.MODEL_COST_INPUT_PER_MILLION,
    "MODEL_COST_INPUT_PER_MILLION",
  );
  const modelCostOutputPerMillion = optionalNonNegativeNumber(
    source.MODEL_COST_OUTPUT_PER_MILLION,
    "MODEL_COST_OUTPUT_PER_MILLION",
  );
  const defaultPython = existsSync(socialVenvPython) ? socialVenvPython : "python3";

  const xhsMcpBinary = optional(source.SWIFTPOST_XHS_MCP_BIN);
  return {
    provider,
    tavilyApiKeys: parseTavilyKeys([source.TAVILY_API_KEYS, source.TAVILY_API_KEY].filter(Boolean).join("\n")),
    model,
    models,
    thinkingLevel,
    apiBaseUrl: optional(source.PI_BASE_URL),
    ...(source.PI_MODEL_IMAGES === "true" ? { modelImages: true } : {}),
    timezone: source.APP_TIMEZONE?.trim() || "Asia/Shanghai",
    webPort,
    socialPythonExecutable: optional(source.SOCIAL_PYTHON) ?? defaultPython,
    ...(xhsMcpBinary ? { xhsMcpBinary } : {}),
    proxyUrl: optional(source.SWIFTPOST_PROXY) ?? optional(source.HTTPS_PROXY) ?? optional(source.https_proxy),
    modelCostInputPerMillion,
    modelCostOutputPerMillion,
    modelCostCurrency: (source.MODEL_COST_CURRENCY?.trim() || "USD").toUpperCase(),
  };
}

function parseModelList(value: string | undefined, activeModel: string): string[] {
  const raw = value?.trim();
  let candidates: string[] = [];
  if (raw) {
    if (raw.startsWith("[")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("PI_MODELS must be a JSON array or a comma-separated list of model ids.");
      }
      if (!Array.isArray(parsed)) throw new Error("PI_MODELS must be a JSON array or a comma-separated list of model ids.");
      candidates = parsed.filter((item): item is string => typeof item === "string");
    } else {
      candidates = raw.split(/[\n,;]+/);
    }
  }
  const models = [...new Set([...candidates, activeModel].map((item) => item.trim()).filter(Boolean))];
  return models.length ? models : [activeModel];
}

export function loadLocalEnv(): void {
  try {
    loadEnvFile(projectEnvPath);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT") throw error;
  }
}

function optional(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}

function parseThinkingLevel(value: string | undefined): ThinkingLevel {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return "medium";
  if (!isThinkingLevel(normalized)) {
    throw new Error(`PI_THINKING_LEVEL must be one of: ${thinkingLevels.join(", ")}.`);
  }
  return normalized;
}

function optionalNonNegativeNumber(value: string | undefined, name: string): number | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative number.`);
  }
  return parsed;
}
