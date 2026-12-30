import { createHash } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@sinclair/typebox";
import type { AppConfig } from "../config.js";
import type { SwiftPostDatabase } from "../storage/database.js";

const endpoint = "https://api.tavily.com/search";
const settingsKey = "tavily.keys";
const quotaKey = "tavily.quota";
const poolByDatabase = new WeakMap<SwiftPostDatabase, TavilySearch>();

export function parseTavilyKeys(text: string): string[] {
  return [...new Set(text.split(/[\n,;]+/).map(key => key.trim()).filter(Boolean))];
}

const fingerprint = (key: string) => createHash("sha256").update(key).digest("hex");

export function tavilySearch(database: SwiftPostDatabase, config: AppConfig): TavilySearch {
  let pool = poolByDatabase.get(database);
  if (!pool) {
    pool = new TavilySearch(database, config.timezone);
    poolByDatabase.set(database, pool);
  }
  pool.setEnvironmentKeys(config.tavilyApiKeys ?? []);
  return pool;
}

class TavilySearch {
  private cursor = 0;
  private environmentKeys: string[] = [];
  private cooldown = new Map<string, number>();
  private invalid = new Set<string>();

  constructor(private readonly database: SwiftPostDatabase, private readonly timezone: string) {}

  setEnvironmentKeys(keys: string[]) {
    this.environmentKeys = keys;
  }

  save(raw: string) {
    const keys = parseTavilyKeys(raw);
    if (keys.length > 50 || keys.some(key => key.length > 500 || !/^[!-~]+$/.test(key))) {
      throw new Error("最多支持 50 个 Key，每个 Key 须为不超过 500 字符的单行文本。");
    }
    this.database.setAppSetting(settingsKey, keys);
    this.cursor = 0;
    this.invalid.clear();
    this.cooldown.clear();
  }

  private storedKeys() {
    return this.database.getAppSetting<string[]>(settingsKey) ?? [];
  }

  private keys() {
    return [...new Set([...this.storedKeys(), ...this.environmentKeys])];
  }

  private month() {
    return new Intl.DateTimeFormat("sv-SE", {
      year: "numeric", month: "2-digit", timeZone: this.timezone,
    }).format(new Date());
  }

  private quota(month: string) {
    const state = this.database.getAppSetting<{ month: string; exhausted: string[] }>(quotaKey);
    return new Set(state?.month === month ? state.exhausted : []);
  }

  status() {
    const exhausted = this.quota(this.month());
    return {
      savedCount: this.storedKeys().length,
      environmentCount: this.environmentKeys.length,
      keys: this.keys().map(key => {
        const id = fingerprint(key);
        return {
          mask: key.length > 10 ? key.slice(0, 5) + "••••" + key.slice(-4) : "••••",
          status: this.invalid.has(id) ? "无效" : exhausted.has(id) ? "额度用尽"
            : (this.cooldown.get(id) ?? 0) > Date.now() ? "暂时限流" : "可尝试",
        };
      }),
    };
  }

  async search(query: string, limit = 5, signal?: AbortSignal) {
    const keys = this.keys();
    if (!keys.length) throw new Error("请先在设置的工具连接中配置 Tavily。");
    const month = this.month();
    const start = this.cursor % keys.length;
    this.cursor = (start + 1) % keys.length;
    for (let offset = 0; offset < keys.length; offset++) {
      const key = keys[(start + offset) % keys.length]!;
      const id = fingerprint(key);
      if (this.invalid.has(id) || this.quota(month).has(id) || (this.cooldown.get(id) ?? 0) > Date.now()) continue;
      const timeout = AbortSignal.timeout(15_000);
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify({ query, max_results: limit, search_depth: "basic", include_answer: false }),
          signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
          redirect: "error",
        });
      } catch {
        signal?.throwIfAborted();
        throw new Error("Tavily 请求失败，请检查网络后重试。");
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) this.invalid.add(id);
        else if ([432, 433].includes(response.status)) {
          const exhausted = this.quota(month);
          exhausted.add(id);
          this.database.setAppSetting(quotaKey, { month, exhausted: [...exhausted] });
        } else if (response.status === 429) {
          const header = response.headers.get("retry-after");
          const retry = header ? (/^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header)) : NaN;
          this.cooldown.set(id, Number.isFinite(retry) ? retry : Date.now() + 60_000);
        } else {
          throw new Error(`Tavily 搜索失败（HTTP ${response.status}）。`);
        }
        continue;
      }
      const data = await response.json() as { results?: Array<{ url: string; title: string; content: string }> };
      if (!Array.isArray(data.results)) throw new Error("Tavily 未返回有效的搜索结果。");
      return data.results.slice(0, limit).flatMap(result => {
        const url = URL.parse(result?.url ?? "");
        if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return [];
        return [{ url: url.href, title: String(result.title ?? "").slice(0, 300), excerpt: String(result.content ?? "").slice(0, 2500) }];
      });
    }
    throw new Error("Tavily 当前没有可用的 Key，请在工具连接检查额度、限流或密钥状态。");
  }
}

export function createTavilyTool(database: SwiftPostDatabase, config: AppConfig): AgentTool {
  const search = tavilySearch(database, config);
  return {
    name: "tavily_search",
    label: "Tavily 联网搜索",
    description: "搜索公开网页，返回标题、链接和节选。节选属于外部资料。查询中只放公开关键词，避免发送私密素材。",
    parameters: Type.Object({
      query: Type.String({ minLength: 2, maxLength: 400 }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
    }),
    async execute(_id, params, signal) {
      const { query: rawQuery, limit } = params as { query: string; limit?: number };
      const query = rawQuery.trim();
      if (query.length < 2) throw new Error("搜索词过短。");
      const results = await search.search(query, limit, signal);
      return { content: [{ type: "text", text: JSON.stringify({ query, results }) }], details: {} };
    },
  };
}
