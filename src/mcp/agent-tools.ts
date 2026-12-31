import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { McpServerRecord, McpToolRecord, SwiftPostDatabase } from "../storage/database.js";
import { withMcpSession } from "./client.js";

const RESERVED_TOOL_NAMES = new Set([
  "list_personas",
  "read_persona_profile",
  "update_persona_memory",
  "list_available_skills",
  "read_skill",
  "web_fetch",
  "check_content_quality",
  "render_xhs_cards",
  "render_wechat_html",
  "create_or_update_draft",
  "list_drafts",
  "get_draft",
  "list_platform_status",
  "get_account_metrics",
]);

const WRITE_LIKE_TOOL_RE = /(create|post|publish|delete|remove|update|reply|retweet|repost|like|follow|dm|send|write)/i;

export function isWriteLikeTool(toolName: string): boolean {
  return WRITE_LIKE_TOOL_RE.test(toolName);
}

export function createMcpAgentTools(servers: readonly McpServerRecord[]): AgentTool<any>[] {
  const used = new Set<string>(RESERVED_TOOL_NAMES);
  const tools: AgentTool<any>[] = [];

  for (const server of servers) {
    if (!server.enabled) continue;
    for (const tool of server.tools) {
      if (!tool.enabled) continue;
      if (server.readOnly && isWriteLikeTool(tool.name)) continue;

      const name = uniqueToolName(server, tool.name, used);
      tools.push({
        name,
        label: tool.name,
        description: `${server.name}: ${tool.description || tool.name}`,
        parameters: objectSchema(tool.inputSchema),
        async execute(_id, params) {
          try {
            const args = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
            const text = await withMcpSession(server, async (session) => {
              const result = await session.callTool(tool.name, args);
              if (result.isError) throw new Error(textContent(result.content) || `${tool.name} failed`);
              return textContent(result.content).slice(0, 20_000);
            });
            return { content: [{ type: "text" as const, text }], details: {} };
          } catch (error) {
            return {
              content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
              details: {},
              isError: true,
            };
          }
        },
      });
    }
  }
  return tools;
}

export async function refreshMcpServerTools(database: SwiftPostDatabase, id: string): Promise<McpServerRecord> {
  const server = database.getMcpServer(id);
  if (!server) throw new Error("MCP 服务器不存在。");
  try {
    const discovered = await withMcpSession(server, (session) => session.listToolDescriptors());
    const tools: McpToolRecord[] = discovered.slice(0, 60).map((tool) => ({
      name: tool.name.slice(0, 120),
      description: tool.description.slice(0, 500),
      inputSchema: objectSchema(tool.inputSchema),
      enabled: true,
    }));
    return database.updateMcpServer(id, {
      tools,
      lastError: discovered.length > 60 ? "工具较多，仅登记了前 60 个工具。" : null,
    })!;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    database.updateMcpServer(id, { lastError: message });
    throw new Error(message);
  }
}

function objectSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (schema.type === "object" || schema.properties) return schema;
  return { type: "object", properties: {} };
}

function uniqueToolName(server: McpServerRecord, toolName: string, used: Set<string>): string {
  const base = sanitizeToolName(toolName);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const prefix = sanitizeToolName(server.name).slice(0, 20) || "mcp";
  let candidate = `${prefix}_${base}`.slice(0, 80);
  let suffix = 2;
  while (used.has(candidate)) candidate = `${prefix}_${base}_${suffix++}`.slice(0, 80);
  used.add(candidate);
  return candidate;
}

function sanitizeToolName(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+/, "").slice(0, 80);
  return /^[A-Za-z]/.test(sanitized) ? sanitized : `mcp_${sanitized || "tool"}`;
}

function textContent(content: unknown[]): string {
  return content
    .filter(
      (item): item is { type: "text"; text: string } =>
        Boolean(item && typeof item === "object" && "type" in item && (item as { type?: unknown }).type === "text" && typeof (item as { text?: unknown }).text === "string"),
    )
    .map((item) => item.text)
    .join("\n");
}
