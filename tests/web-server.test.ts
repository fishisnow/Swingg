import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PersistentChatSessions } from "../src/chat/persistent-sessions.js";
import { loadConfig } from "../src/config.js";
import { createSwinggApp } from "../src/web-server.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("web server API & human-approval publish guard", () => {
  it("serves overview, creates drafts, and rejects unconfirmed publish calls", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "swiftpost-api-"));
    tempDirs.push(dir);
    const { server, ctx } = await createSwinggApp({ dbPath: path.join(dir, "swiftpost.db") });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
      expect(health.service).toBe("swingg-web");

      const homepage = await fetch(`${baseUrl}/site/`);
      expect(homepage.status).toBe(200);
      expect(await homepage.text()).toContain("从订阅里找线索");

      const overview = await fetch(`${baseUrl}/api/overview`).then((r) => r.json());
      expect(overview.personas.length).toBeGreaterThanOrEqual(1);
      expect(overview.skills.map((s: { name: string }) => s.name)).toContain("x-post");
      expect(overview.wechatThemes).toContain("refined-blue");

      const personaId = overview.activePersona.id;
      const created = await fetch(`${baseUrl}/api/drafts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          personaId,
          platform: "x",
          body: "Swingg 本地社媒 Agent Phase 1 测试推文。",
        }),
      }).then((r) => r.json());
      expect(created.draft.status).toBe("ready_for_approval");
      expect(created.draft.qualityReport.passed).toBe(true);

      // Must reject publish without explicit human confirmation flag
      const blocked = await fetch(`${baseUrl}/api/drafts/${created.draft.id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(blocked.status).toBe(400);
    } finally {
      server.close();
      ctx.database.close();
    }
  });

  it("accepts the first draft image and rejects oversized draft uploads with the real limit", async () => {
    const { server, ctx } = await createSwinggApp({ dbPath: ":memory:", config: loadConfig({}) });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const draft = ctx.database.createDraft({
      personaId: ctx.database.getDefaultPersona()!.id,
      projectSlug: "image-upload-test",
      platform: "xiaohongshu", contentType: "xhs_note", title: "图卡示例", body: "原始正文。",
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/drafts/${draft.id}`;
    const upload = (images: string[]) => fetch(url, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ images }),
    });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHv8AAAAASUVORK5CYII=";
    const imageUpload = `data:image/png;base64,${png}`;
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1);
    Buffer.from(png, "base64").copy(oversized);
    try {
      const response = await upload([imageUpload]);
      expect(response.status).toBe(200);
      const { draft: updated } = await response.json();
      expect(updated.mediaPaths).toHaveLength(1);
      expect((await readFile(updated.mediaPaths[0])).toString("base64")).toBe(png);

      const tooLarge = await upload([`data:image/png;base64,${oversized.toString("base64")}`]);
      expect(tooLarge.status).toBe(413);
      expect(await tooLarge.json()).toMatchObject({ error: "请选择 10 MB 以内的图片。" });
      expect(ctx.database.getDraft(draft.id)?.mediaPaths).toEqual(updated.mediaPaths);
    } finally {
      for (const image of ctx.database.getDraft(draft.id)?.mediaPaths ?? []) await unlink(image);
      server.close();
      ctx.database.close();
    }
  });

  it("exposes integration settings and creation chat endpoints", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "swiftpost-api-"));
    tempDirs.push(dir);
    const { server, ctx } = await createSwinggApp({
      dbPath: path.join(dir, "swiftpost.db"),
      config: loadConfig({}),
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const request = (pathname: string, method: string, body?: unknown) =>
      fetch(`${baseUrl}${pathname}`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    try {
      const overview = await fetch(`${baseUrl}/api/overview`).then((r) => r.json());
      expect(overview.integrations.tavily).toMatchObject({ savedCount: 0, environmentCount: 0, keys: [] });
      expect(overview.integrations.phoenix).toMatchObject({ enabled: false, project: "swingg" });
      expect(overview.integrations.phoenix).not.toHaveProperty("apiKey");
      expect(await fetch(`${baseUrl}/api/settings`).then((r) => r.json()))
        .toMatchObject({ integrations: { tavily: { savedCount: 0 }, phoenix: { project: "swingg" } } });

      expect((await request("/api/integrations/tavily", "PUT", { keys: 42 })).status).toBe(400);
      const savedTavily = await request("/api/integrations/tavily", "PUT", {
        keys: "tvly-aaaaaaaaaaaa\ntvly-bbbbbbbbbbbb",
      });
      expect(savedTavily.status).toBe(200);
      expect(await savedTavily.json()).toMatchObject({ savedCount: 2 });
      expect(await fetch(`${baseUrl}/api/integrations/tavily`).then((r) => r.json()))
        .toMatchObject({ savedCount: 2 });

      expect((await request("/api/integrations/phoenix", "PUT", { url: "ftp://bad" })).status).toBe(400);
      const savedPhoenix = await request("/api/integrations/phoenix", "PUT", {
        enabled: true,
        url: "http://localhost:6006/",
        endpoint: "http://localhost:6006/v1/traces",
        project: "swiftpost-test",
        apiKey: "phx-secret",
        captureContent: true,
      });
      expect(savedPhoenix.status).toBe(200);
      expect(await savedPhoenix.json()).toMatchObject({
        enabled: true,
        url: "http://localhost:6006",
        endpoint: "http://localhost:6006/v1/traces",
        project: "swiftpost-test",
        captureContent: true,
        hasApiKey: true,
      });

      const personaId = overview.activePersona.id;
      const created = await fetch(`${baseUrl}/api/drafts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personaId, platform: "x", body: "待修改的稿件。" }),
      }).then((r) => r.json());
      const draftUrl = `/api/drafts/${created.draft.id}`;
      expect((await request(draftUrl + "/creation", "POST", { revision: "outdated" })).status).toBe(409);
      expect((await request(draftUrl, "PATCH", { revision: "outdated", body: "不得覆盖原稿" })).status).toBe(409);
      const revision = await request(draftUrl + "/creation", "POST", { revision: created.draft.updatedAt });
      expect(revision.status).toBe(201);
      const { chat } = await revision.json();
      expect(chat.creation).toMatchObject({
        platforms: ["x"],
        targets: { x: { id: created.draft.id, revision: created.draft.updatedAt } },
        proposals: {},
      });
      const loadedChat = await fetch(`${baseUrl}/api/chats/${chat.id}`).then((r) => r.json());
      expect(loadedChat.chat.creation).toMatchObject({ platforms: ["x"] });
      expect((await request(`/api/chats/${chat.id}/creation/save`, "POST", { previewId: "bad" })).status)
        .toBe(409);
    } finally {
      server.close();
      ctx.database.close();
    }
  });

  it("interrupts a running reply, retains partial text, and accepts the next message", async () => {
    const { server, ctx } = await createSwinggApp({ dbPath: ":memory:", config: loadConfig({}) });
    const persona = ctx.database.getDefaultPersona()!;
    const chat = ctx.database.createChat(persona.id, "创作");
    let markStarted!: () => void;
    let finish!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const interrupted = new Promise<void>(resolve => { finish = resolve; });
    const state: { messages: AgentMessage[]; model: { input: string[] }; streamingMessage?: unknown } = {
      messages: [], model: { input: ["text"] },
    };
    const abort = vi.fn(finish);
    ctx.sessions = new PersistentChatSessions(ctx.database, async () => ({
      state,
      abort,
      async prompt(text: string) {
        state.messages.push({ role: "user", content: text, timestamp: Date.now() });
        const partial = { role: "assistant", content: [{ type: "text", text: "已生成的正文" }] };
        if (text === "初稿") {
          state.streamingMessage = partial;
          markStarted();
          await interrupted;
          state.streamingMessage = undefined;
          state.messages.push({ ...partial, stopReason: "aborted", errorMessage: "Request was aborted" } as AgentMessage);
        } else {
          state.messages.push({ ...partial, stopReason: "stop" } as AgentMessage);
        }
      },
    } as unknown as Agent));

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chats/${chat.id}`;
    const sendMessage = (message: string) => fetch(url + "/messages", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }),
    });
    const stop = () => fetch(url + "/interrupt", { method: "POST" }).then(response => response.json());
    const first = sendMessage("初稿");
    try {
      await started;
      await expect(stop()).resolves.toEqual({ stopping: true });
      expect(abort).toHaveBeenCalledOnce();
      const result = await first;
      expect(result.status).toBe(200);
      const body = await result.json();
      expect(body.status).toBe("interrupted");
      expect(body.messages.at(-1)).toMatchObject({ text: "已生成的正文", error: null });
      expect((await fetch(url).then(response => response.json())).chat.status).toBe("interrupted");
      await expect(stop()).resolves.toEqual({ stopping: false });
      expect((await sendMessage("继续")).status).toBe(200);
      expect(ctx.database.getChat(chat.id)?.status).toBe("idle");
    } finally {
      finish();
      await first.catch(() => {});
      server.close();
      ctx.database.close();
    }
  });

  it("revises a historical user message in the same chat and preserves the old reply and attachments", async () => {
    const { server, ctx } = await createSwinggApp({ dbPath: ":memory:", config: loadConfig({}) });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chats/`;
    const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
    const before = [
      { role: "user", content: "初始素材", timestamp: 1 },
      { role: "assistant", content: "初步建议", stopReason: "stop", timestamp: 2 },
    ];
    const original = [...before,
      { role: "user", content: [{ type: "text", text: "旧指令" }, image], timestamp: 3 },
      { role: "assistant", content: "旧稿", stopReason: "stop", timestamp: 4 },
    ];
    const creation = {
      platforms: ["x" as const],
      targets: {}, proposals: {}, previewId: "later",
      previews: [
        { id: "earlier", turn: 0, proposals: {} },
        { id: "later", turn: 2, proposals: {} },
      ],
    };
    const source = ctx.database.createChat(ctx.database.getDefaultPersona()!.id, "写作测试", creation);
    ctx.database.saveChatState(source.id, { messages: original });
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const generate = vi.fn(async (messages: AgentMessage[]) => {
      await wait;
      messages.push({ role: "assistant", content: [{ type: "text", text: "重写后的回复" }], stopReason: "stop" } as AgentMessage);
    });
    const acquire = vi.spyOn(ctx.sessions, "acquire").mockImplementation(async id => {
      const messages = ctx.database.getChat(id)!.messages as AgentMessage[];
      const state = { messages, model: { input: ["text", "image"] } };
      return { state, continue: () => generate(state.messages) } as unknown as Agent;
    });
    const timers = vi.spyOn(globalThis, "setTimeout");
    const revise = (index: number) => fetch(baseUrl + source.id + `/messages/${index}/revise`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "新指令" }),
    });
    try {
      expect((await revise(1)).status).toBe(404);
      const response = await revise(2);
      expect(response.status).toBe(202);
      const { chat } = await response.json();
      expect(chat.id).toBe(source.id);
      expect(ctx.database.listChats(source.personaId)).toHaveLength(1);
      expect(chat.versions).toEqual([{ id: expect.any(String), turn: 2, createdAt: expect.any(String) }]);
      expect(chat.status).toBe("running");
      expect(timers).toHaveBeenCalledWith(expect.any(Function), 30 * 60_000);
      expect(chat.messages.at(-1)).toMatchObject({
        role: "user", turn: 2, text: "新指令", images: [`/api/chats/${chat.id}/images/2/0`],
      });
      expect(chat.creation.previews.map((preview: { id: string }) => preview.id)).toEqual(["earlier"]);
      expect(chat.creation.previewId).toBe("earlier");
      expect(generate).toHaveBeenCalledOnce();
      expect(generate.mock.calls[0]?.[0]).toEqual([
        ...before, { role: "user", content: [{ type: "text", text: "新指令" }, image], timestamp: expect.any(Number) },
      ]);
      const restoredImage = await fetch(baseUrl + chat.id + "/images/2/0");
      expect(Buffer.from(await restoredImage.arrayBuffer()).toString("base64")).toBe(image.data);
      finish();
      await vi.waitFor(async () => {
        const result = await fetch(baseUrl + chat.id).then(response => response.json());
        expect(result.chat.status).toBe("idle");
        expect(result.chat.messages.at(-1)).toMatchObject({ role: "assistant", text: "重写后的回复", turn: 2 });
      });
      const versionUrl = baseUrl + chat.id + "/versions/" + chat.versions[0].id;
      const archived = await fetch(versionUrl).then(response => response.json());
      expect(archived.messages.map((message: { text: string }) => message.text)).toEqual(["旧指令", "旧稿"]);
      expect(archived.previews.map((preview: { id: string }) => preview.id)).toEqual(["later"]);
      const archivedImage = await fetch(versionUrl + "/images/0/0");
      expect(Buffer.from(await archivedImage.arrayBuffer()).toString("base64")).toBe(image.data);

      const story = { id: "lead", url: "https://example.com/lead", title: "线索", source: "示例", summary: "摘要" };
      const pitch = { id: story.id, angle: "创作方向", value: "", verify: "" };
      const draft = ctx.database.createDraft({
        personaId: source.personaId, projectSlug: "example", platform: "x", contentType: "post",
        title: "已保存", body: "稿件正文",
      });
      const desk = await ctx.newsroom.view(ctx.database.getPersona(source.personaId)!);
      ctx.database.saveNewsroom(source.personaId, {
        ...desk, batches: [{ at: 1, chatId: chat.id, story, pitch, drafts: [draft.id], report: "" }],
      });
      expect((await fetch(baseUrl + chat.id, { method: "DELETE" })).status).toBe(200);
      expect((await fetch(versionUrl)).status).toBe(404);
      expect((await ctx.newsroom.view(ctx.database.getPersona(source.personaId)!)).batches).toEqual([]);
      expect(ctx.database.getDraft(draft.id)?.title).toBe("已保存");
    } finally {
      finish();
      timers.mockRestore();
      acquire.mockRestore();
      server.close();
      ctx.database.close();
    }
  });

});
