import { ROOT_CONTEXT, SpanStatusCode, trace, type Attributes, type Span } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import type { Agent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SwinggDatabase } from "../storage/database.js";

const key = "phoenix.connection";
interface PhoenixSettings {
  enabled: boolean;
  url: string;
  endpoint: string;
  project: string;
  apiKey: string;
  captureContent: boolean;
}

function phoenixUrl(value: string) {
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("请输入有效的 Phoenix HTTP 或 HTTPS 地址。");
  }
  return url.toString().replace(/\/+$/, "").replace(/\/v1\/traces$/, "");
}

export function phoenixSettings(database: SwinggDatabase): PhoenixSettings {
  const saved = database.getAppSetting<PhoenixSettings>(key);
  if (saved) {
    if (saved.project === "swiftpost" || saved.project === "SwiftPost") {
      const migrated = { ...saved, project: "swingg" };
      database.setAppSetting(key, migrated);
      return migrated;
    }
    return saved;
  }
  const url = phoenixUrl(process.env.PHOENIX_UI_URL?.trim() || "http://localhost:6006");
  const collector = phoenixUrl(process.env.PHOENIX_COLLECTOR_ENDPOINT?.trim() || url);
  return {
    enabled: process.env.TRACING_ENABLED === "true",
    captureContent: process.env.TRACE_CONTENT_ENABLED === "true",
    project: process.env.PHOENIX_PROJECT_NAME?.trim() || "swingg",
    apiKey: process.env.PHOENIX_API_KEY?.trim() || "",
    url,
    endpoint: collector + "/v1/traces",
  };
}

export function publicPhoenixSettings(database: SwinggDatabase) {
  const { apiKey, ...settings } = phoenixSettings(database);
  return { ...settings, hasApiKey: Boolean(apiKey) };
}

export function configurePhoenix(database: SwinggDatabase, values: Record<string, unknown>) {
  const previous = phoenixSettings(database);
  const url = phoenixUrl(String(values.url ?? previous.url).trim());
  const collector = phoenixUrl(String(values.endpoint || url).trim());
  const newKey = typeof values.apiKey === "string" ? values.apiKey.trim() : "";
  if (newKey.length > 4096 || /[^!-~]/.test(newKey)) throw new Error("Phoenix API Key 格式无效。");
  const project = String(values.project ?? previous.project).trim();
  if (!project || project.length > 100) throw new Error("项目名称须为 1–100 字符。");
  if (newKey && values.clearApiKey === true) throw new Error("请只选择替换或清除密钥。");
  database.setAppSetting(key, {
    enabled: values.enabled === true,
    captureContent: values.captureContent === true,
    url,
    endpoint: collector + "/v1/traces",
    project,
    apiKey: values.clearApiKey === true ? "" : newKey || previous.apiKey,
  });
}

function headers(settings: PhoenixSettings) {
  return settings.apiKey ? { Authorization: "Bearer " + settings.apiKey } : {};
}

export async function probePhoenix(database: SwinggDatabase) {
  const settings = phoenixSettings(database);
  let response: Response;
  try {
    response = await fetch(settings.endpoint, {
      method: "POST",
      body: new Uint8Array(0),
      headers: { ...headers(settings), "Content-Type": "application/x-protobuf" },
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
  } catch {
    throw new Error("无法连接 Phoenix，请检查 Collector 地址和服务状态。");
  }
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Phoenix Collector 返回 HTTP ${response.status}。`);
}

function textOf(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(part => part?.type === "text").map(part => String(part.text ?? "")).join("\n");
}

function traceContent(text: string, settings: PhoenixSettings) {
  return (settings.apiKey ? text.replaceAll(settings.apiKey, "[redacted]") : text)
    .replace(/\b(?:tvly-|sk-)[\w-]+/g, "[redacted]")
    .replace(/\bBearer\s+[\w.+=/-]+/gi, "Bearer [redacted]")
    .slice(0, 16_000);
}

function assistantError(message: AssistantMessage) {
  return message.stopReason === "error" || message.stopReason === "aborted";
}

const contentTools = new Set(["tavily_search", "web_fetch", "read_skill", "check_content_quality", "get_creation_drafts", "propose_platform_draft", "render_creation_cards"]);

export async function traceAgentRun<T>(
  database: SwinggDatabase | undefined,
  agent: Agent,
  name: string,
  input: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!database) return run();
  const settings = phoenixSettings(database);
  if (!settings.enabled) return run();

  const exporter = new OTLPTraceExporter({
    url: settings.endpoint, headers: headers(settings), timeoutMillis: 5000,
  });
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": "swingg", "openinference.project.name": settings.project }),
    spanProcessors: [new BatchSpanProcessor(exporter, { exportTimeoutMillis: 5000 })],
  });
  const tracer = provider.getTracer("swingg.agent");
  const attrs = (kind: string): Attributes => ({
    "openinference.span.kind": kind,
    ...(agent.sessionId ? { "session.id": agent.sessionId } : {}),
  });
  const root = tracer.startSpan(name, { attributes: attrs("AGENT") }, ROOT_CONTEXT);
  const rootContext = trace.setSpan(ROOT_CONTEXT, root);
  if (settings.captureContent) root.setAttribute("input.value", traceContent(input, settings));
  let model: Span | undefined;
  let lastMessage: AssistantMessage | undefined;
  const tools = new Map<string, Span>();
  const unsubscribe = agent.subscribe(event => {
    if (event.type === "message_start" && event.message.role === "assistant") {
      const message = event.message as AssistantMessage;
      model = tracer.startSpan("llm.generate", { attributes: {
        ...attrs("LLM"), "llm.provider": message.provider, "llm.model_name": message.model,
      } }, rootContext);
      if (settings.captureContent) {
        model.setAttribute("input.value", traceContent(input, settings));
      }
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      lastMessage = event.message as AssistantMessage;
      const { usage, stopReason } = lastMessage;
      model?.setAttributes({
        "llm.token_count.prompt": usage.input,
        "llm.token_count.completion": usage.output,
        "llm.token_count.total": usage.totalTokens,
        "gen_ai.response.finish_reasons": stopReason,
      });
      if (settings.captureContent) model?.setAttribute("output.value", traceContent(textOf(lastMessage.content), settings));
      model?.setStatus({ code: assistantError(lastMessage) ? SpanStatusCode.ERROR : SpanStatusCode.OK });
      model?.end();
      model = undefined;
    } else if (event.type === "tool_execution_start") {
      const span = tracer.startSpan(`tool.${event.toolName}`, {
        attributes: { ...attrs("TOOL"), "tool.name": event.toolName },
      }, rootContext);
      if (settings.captureContent && contentTools.has(event.toolName)) {
        span.setAttribute("input.value", traceContent(JSON.stringify(event.args ?? {}), settings));
      }
      tools.set(event.toolCallId, span);
    } else if (event.type === "tool_execution_end") {
      const span = tools.get(event.toolCallId);
      if (settings.captureContent && contentTools.has(event.toolName)) {
        span?.setAttribute("output.value", traceContent(textOf(event.result?.content), settings));
      }
      span?.setStatus({ code: event.isError ? SpanStatusCode.ERROR : SpanStatusCode.OK });
      span?.end();
      tools.delete(event.toolCallId);
    }
  });

  try {
    const result = await run();
    root.setStatus({ code: lastMessage && assistantError(lastMessage) ? SpanStatusCode.ERROR : SpanStatusCode.OK });
    if (settings.captureContent) root.setAttribute("output.value", traceContent(textOf(lastMessage?.content), settings));
    return result;
  } catch (error) {
    root.setStatus({ code: SpanStatusCode.ERROR });
    if (settings.captureContent && error instanceof Error) root.setAttribute("error.message", traceContent(error.message, settings));
    throw error;
  } finally {
    unsubscribe();
    for (const span of [...tools.values(), ...(model ? [model] : [])]) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
    root.end();
    void provider.shutdown().catch(() => console.warn("Phoenix trace export failed."));
  }
}
