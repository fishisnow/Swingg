import { describe, expect, it, vi } from "vitest";
import { configuredXServers, CursorPostTracker } from "../src/platforms/cursor-x.js";
import { identity, postTool, submitPosts } from "../src/platforms/x-tools.js";
import { SwiftPostDatabase } from "../src/storage/database.js";
import { approveAndPublishDraft } from "../src/platforms/publisher.js";
import { loadConfig } from "../src/config.js";
import type { McpSession } from "../src/mcp/client.js";

const tools = [
  { name: "get_me", description: "", inputSchema: {} },
  { name: "create_post", description: "", inputSchema: { properties: { text: {}, reply: {} } } },
];
function session(callTool: McpSession["callTool"]): McpSession {
  return { callTool, connect: async () => {}, close: async () => {}, listToolDescriptors: async () => tools };
}
const receipt = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify({ data }) }] });

describe("X publication", () => {
  it("detects a read-only server and rejects an incompatible tool schema", () => {
    expect(postTool(tools.slice(0, 1), false)).toBeUndefined();
    expect(
      postTool([{ name: "create_post", description: "", inputSchema: { properties: { body: {} } } }], false),
    ).toBeUndefined();
    expect(
      postTool([{ name: "create_post", description: "", inputSchema: { properties: { text: {} } } }], true),
    ).toBeUndefined();
  });
  it("links replies to the correct previous post and records partial results without retries", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(receipt({ username: "ALICE" }))
      .mockResolvedValueOnce(receipt({ id: "123" }))
      .mockRejectedValueOnce(new Error("timeout"));
    const client = session(call);
    expect((await identity(client, tools)).username).toBe("alice");
    await expect(submitPosts(client, postTool(tools, true)!, ["A", "B", "C"])).rejects.toMatchObject({
      ids: ["123"],
    });
    expect(call.mock.calls).toEqual([
      ["get_me", {}],
      ["create_post", { text: "A" }],
      ["create_post", { text: "B", reply: { in_reply_to_tweet_id: "123" } }],
    ]);
  });

  it("gates CLI writes on matching identity, exact text and a tool receipt", () => {
    const tracker = new CursorPostTracker("alice", ["A", "B"]);
    const post = { toolCallId: "1", title: "x__create_post", rawInput: { text: "A" } };
    const user = { sessionUpdate: "tool_call", status: "completed", toolCallId: "0", title: "get_me" };
    tracker.update({ ...user, rawOutput: { username: "bob" } });
    expect(tracker.permit(post)).toBe(false);
    tracker.update({ ...user, rawOutput: { username: "alice" } });
    expect(tracker.permit({ ...post, kind: "execute" })).toBe(false);
    expect(tracker.permit({ ...post, rawInput: { text: "changed" } })).toBe(false);
    expect(tracker.permit(post)).toBe(true);
    expect(tracker.permit(post)).toBe(false);
    tracker.update({ sessionUpdate: "agent_message_chunk", content: { text: "posted 555" } });
    expect(tracker.ids).toEqual([]);
    tracker.update({
      sessionUpdate: "tool_call_update",
      status: "completed",
      toolCallId: "1",
      rawOutput: receipt({ id: "555" }),
    });
    expect(tracker.ids).toEqual(["555"]);
    expect(tracker.permit({ ...post, toolCallId: "2", rawInput: { text: "B" } })).toBe(false);
    expect(tracker.permit({ ...post, toolCallId: "2", rawInput: { text: "B", reply_to: "555" } })).toBe(true);
  });
  it("rejects stale confirmation, old browser bindings, and duplicate submissions", async () => {
    const db = new SwiftPostDatabase(":memory:");
    try {
      const p = db.createPersona({ name: "Example", slug: "example" });
      db.upsertPlatformBinding({ personaId: p.id, platform: "x", mode: "browser_session", handle: "alice" });
      const d = db.createDraft({
        personaId: p.id,
        platform: "x",
        contentType: "post",
        body: "test",
        projectSlug: "example",
      });
      const send = (revision: string) =>
        approveAndPublishDraft(loadConfig({}), db, d.id, {
          route: "browser_session",
          handle: "alice",
          revision,
        });
      await expect(send("stale")).rejects.toThrow("稿件已变化");
      await expect(send(d.updatedAt)).rejects.toThrow("Cursor CLI");
      db.updateDraft(d.id, { platformReceipt: { uncertain: true } });
      await expect(send(d.updatedAt)).rejects.toThrow("已有发布记录");
    } finally {
      db.close();
    }
  });
});

it("only considers an explicitly configured writable official X connector", () => {
  expect(configuredXServers({ mcpServers: {
    x: { url: "https://api.x.com/mcp" },
    read: { url: "https://api.x.com/mcp?read_only=true" },
    mirror: { url: "https://api.x.com.example.org/mcp" },
    docs: { url: "https://docs.x.com/mcp" },
    disabled: { url: "https://api.x.com/mcp", disabled: true },
    context7: { url: "https://mcp.context7.com/mcp" },
  } })).toEqual(["x"]);
});
