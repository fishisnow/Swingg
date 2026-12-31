import type { Api, Model } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { getCursorRuntime } from "./cursor-provider.js";

export interface ModelOption {
  id: string;
  name: string;
}

let builtinModelCache: ReturnType<typeof builtinModels> | undefined;

/**
 * Lists the models a provider currently offers. Cursor reads its local catalog,
 * OpenAI-compatible gateways are queried through `GET {baseUrl}/models`, and
 * providers without a custom base URL fall back to Pi's built-in catalog.
 */
export async function listProviderModels(options: {
  provider: string;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
}): Promise<ModelOption[]> {
  const provider = options.provider.trim();
  if (!provider) return [];
  if (provider === "cursor") {
    const catalog = (await getCursorRuntime().command("catalog")) as Model<Api>[];
    return normalizeModelOptions(catalog.map((model) => ({ id: model.id, name: model.name || model.id })));
  }
  const baseUrl = options.baseUrl?.trim();
  if (baseUrl) return fetchRemoteModels(baseUrl, provider, options.apiKey);
  return builtinProviderModels(provider);
}

function normalizeModelOptions(items: ModelOption[]): ModelOption[] {
  const map = new Map<string, ModelOption>();
  for (const item of items) {
    const id = item.id?.trim();
    if (!id || map.has(id)) continue;
    map.set(id, { id, name: item.name?.trim() || id });
  }
  return [...map.values()].sort((a, b) => {
    if (a.id === "auto") return -1;
    if (b.id === "auto") return 1;
    return a.id.localeCompare(b.id);
  });
}

async function fetchRemoteModels(baseUrl: string, provider: string, providedKey?: string): Promise<ModelOption[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  const key = providedKey?.trim() || resolveApiKey(provider);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const reason = error instanceof Error
      ? error.name === "TimeoutError" ? "请求超时" : error.message
      : String(error);
    throw new Error(`无法连接模型服务：${reason}`);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error("模型服务拒绝访问，请检查 API Key。");
    }
    throw new Error(`模型服务返回 HTTP ${response.status}。`);
  }
  const payload = await response.json().catch(() => undefined) as unknown;
  const list = Array.isArray(payload)
    ? payload
    : (payload as { data?: unknown; models?: unknown } | undefined)?.data
      ?? (payload as { data?: unknown; models?: unknown } | undefined)?.models
      ?? [];
  if (!Array.isArray(list)) return [];
  return normalizeModelOptions(list.map((entry) => {
    if (typeof entry === "string") return { id: entry, name: entry };
    if (!entry || typeof entry !== "object") return { id: "", name: "" };
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string"
      ? record.id
      : typeof record.name === "string"
        ? record.name
        : typeof record.model === "string"
          ? record.model
          : "";
    const name = typeof record.display_name === "string"
      ? record.display_name
      : typeof record.name === "string" ? record.name : id;
    return { id, name };
  }));
}

function resolveApiKey(provider: string): string | undefined {
  const names = [
    "PI_API_KEY",
    `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`,
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
  ];
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function builtinProviderModels(provider: string): ModelOption[] {
  try {
    builtinModelCache ??= builtinModels();
    return normalizeModelOptions(
      builtinModelCache.getModels(provider).map((model) => ({ id: model.id, name: model.name || model.id })),
    );
  } catch {
    return [];
  }
}
