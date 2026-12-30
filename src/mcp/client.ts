import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServerRecord } from "../storage/database.js";

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpSession {
  connect(): Promise<void>;
  listToolDescriptors(): Promise<McpToolDescriptor[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<{ content: unknown[]; structuredContent?: unknown; isError?: boolean }>;
  close(): Promise<void>;
}

export function buildMcpUrl(server: Pick<McpServerRecord, "endpoint" | "bearerToken" | "authQueryParam" | "readOnly">): URL {
  const url = new URL(server.endpoint);
  if (server.bearerToken && server.authQueryParam) {
    url.searchParams.set(server.authQueryParam, server.bearerToken);
  }
  if (server.readOnly && url.hostname === "api.x.com" && url.pathname.startsWith("/mcp")) {
    url.searchParams.set("read_only", "true");
  }
  return url;
}

export function createMcpClient(server: McpServerRecord, inheritEnvironment = true): McpSession {
  const client = new Client({ name: "swiftpost", version: "0.1.0" }, { capabilities: {} });

  if (server.transport === "stdio") {
    if (!server.command) {
      throw new Error(`Stdio MCP "${server.name}" 缺少启动命令（command）。`);
    }
    const inheritedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(inheritEnvironment ? process.env : {})) {
      if (typeof v === "string") inheritedEnv[k] = v;
    }
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...inheritedEnv, ...server.env },
      stderr: "pipe",
    });
    return wrapClient(client, transport);
  }

  const endpoint = buildMcpUrl(server);
  const headers: Record<string, string> = {};
  if (server.bearerToken && !server.authQueryParam) {
    headers.Authorization = server.bearerToken.startsWith("Bearer ")
      ? server.bearerToken
      : `Bearer ${server.bearerToken}`;
  }
  const transport = Object.keys(headers).length > 0
    ? new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } })
    : new StreamableHTTPClientTransport(endpoint);
  return wrapClient(client, transport);
}

function wrapClient(client: Client, transport: unknown): McpSession {
  return {
    connect: () => client.connect(transport as never),
    async listToolDescriptors() {
      const listed = await client.listTools();
      while (listed.nextCursor) {
        const page = await client.listTools({ cursor: listed.nextCursor });
        listed.tools.push(...page.tools);
        if (!page.nextCursor || page.nextCursor === listed.nextCursor) break;
        listed.nextCursor = page.nextCursor;
      }
      return listed.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema && typeof tool.inputSchema === "object"
          ? (tool.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} },
      }));
    },
    async callTool(name, args) {
      const result = await client.callTool({ name, arguments: args });
      const content = Array.isArray(result.content) ? result.content : [];
      return { content, structuredContent: result.structuredContent, ...(result.isError === true ? { isError: true } : {}) };
    },
    close: () => client.close(),
  };
}

export async function withMcpSession<T>(
  server: McpServerRecord,
  run: (session: McpSession) => Promise<T>,
  inheritEnvironment = true,
): Promise<T> {
  const session = createMcpClient(server, inheritEnvironment);
  try {
    await session.connect();
    return await run(session);
  } finally {
    await session.close().catch(() => {});
  }
}
