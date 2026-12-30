import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { McpSession } from "../src/mcp/client.js";
import { readWechatMcpLibrary, WechatUncertainWrite, writeWechatMcpDraft } from "../src/platforms/wechat-mcp.js";

function client(result: Awaited<ReturnType<McpSession["callTool"]>>) {
  return {
    callTool: vi.fn().mockResolvedValue(result),
    connect: async () => {},
    close: async () => {},
    listToolDescriptors: async () =>
      ["wechat_content_read", "execute_read_action"].map((name) => ({
        name,
        description: "",
        inputSchema: {},
      })),
  };
}

it("reads and paginates remote drafts through the domain tool", async () => {
  const session = client({
    content: [
      {
        type: "text",
        text: JSON.stringify({ items: [{ mediaId: "draft-id", title: "草稿" }], truncated: true }),
      },
    ],
  });
  expect(await readWechatMcpLibrary(session, "drafts", 10)).toMatchObject({
    items: [{ id: "draft-id", title: "草稿" }],
    hasMore: true,
    nextOffset: 11,
  });
  expect(session.callTool).toHaveBeenCalledWith("wechat_content_read", {
    action: "draft_list",
    offset: 10,
    count: 10,
  });
});

it("selects the qualified published-list action and retains the official article URL", async () => {
  const session = client({
    content: [],
    structuredContent: {
      items: [{ articleId: "article-id", title: "已发布", url: "https://mp.weixin.qq.com/s/abc" }],
    },
  });
  expect(await readWechatMcpLibrary(session, "published", 0)).toMatchObject({
    items: [{ id: "article-id", url: "https://mp.weixin.qq.com/s/abc" }],
    hasMore: false,
  });
  expect(session.callTool).toHaveBeenCalledWith("wechat_content_read", {
    action: "publish_list", offset: 0, count: 10,
  });
});

it("reports WeChat IP allowlist errors", async () => {
  const session = client({ isError: true, content: [{ type: "text", text: "40164 invalid ip" }] });
  await expect(readWechatMcpLibrary(session, "drafts", 0)).rejects.toThrow("白名单");
});


it("uploads a cover, links its media ID to the draft, and reads the draft back", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "swiftpost-wechat-"));
  const file = path.join(dir, "封面.png");
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const session = client({ content: [] });
  session.callTool
    .mockResolvedValueOnce({ content: [], structuredContent: { mediaId: "cover-id" } })
    .mockResolvedValueOnce({ content: [], structuredContent: { mediaId: "draft-id" } })
    .mockResolvedValueOnce({ content: [], structuredContent: { mediaId: "draft-id", articles: [{}] } });
  try {
    await writeFile(file, png);
    const article = { title: "标题", digest: "摘要", content: "<p>正文</p>" };
    expect(await writeWechatMcpDraft(session, article, file)).toEqual({ mediaId: "draft-id", verified: true });
    expect(session.callTool.mock.calls).toEqual([
      ["wechat_media_write", { action: "add", type: "image", fileName: "封面.png", fileData: png.toString("base64") }],
      ["wechat_content_write", { action: "add", articles: [{ articleType: "news", ...article, thumbMediaId: "cover-id" }] }],
      ["wechat_content_read", { action: "draft_get", mediaId: "draft-id" }],
    ]);

    session.callTool
      .mockResolvedValueOnce({ content: [], structuredContent: { mediaId: "cover-id" } })
      .mockRejectedValueOnce(new Error("timeout"));
    await expect(writeWechatMcpDraft(session, article, file)).rejects.toBeInstanceOf(WechatUncertainWrite);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
