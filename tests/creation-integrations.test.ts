import type { Agent } from "@earendil-works/pi-agent-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PersistentChatSessions, visibleChatMessages } from "../src/chat/persistent-sessions.js";
import { loadConfig } from "../src/config.js";
import { configurePhoenix, phoenixSettings, probePhoenix, publicPhoenixSettings } from "../src/integrations/phoenix.js";
import { parseTavilyKeys, tavilySearch } from "../src/integrations/tavily.js";
import * as xhsAdapter from "../src/platforms/xhs-adapter.js";
import {
  beginCreationTurn,
  cancelCreationTurn,
  creationTools,
  finishCreationTurn,
  loadCreationRules,
  saveCreation,
  type CreationSession,
} from "../src/social/creation.js";
import type { Newsroom, Story } from "../src/social/newsroom.js";
import { SwinggDatabase } from "../src/storage/database.js";

const story: Story = {
  title: "Open source tooling release",
  link: "https://example.com/story",
  summary: "A new release adds local support.",
  time: Date.now(),
  seen: Date.now(),
  id: "story-1",
  source: "Example",
  url: "https://example.com/feed",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("creation Agent session", () => {
  it("loads platform skills into the creation rules", async () => {
    const rules = await loadCreationRules({
      platforms: ["xiaohongshu"],
      targets: {},
      proposals: {},
    });
    expect(rules).toContain("xhs-note-creator");
    expect(rules).toContain("xhs-note");
    expect(rules).toContain("render_creation_cards");
  });

  it("blocks proposals on the first confirmation turn and saves only after preview confirmation", async () => {
    const db = new SwinggDatabase(":memory:");
    const persona = db.createPersona({ name: "Test", slug: "test" });
    const creation: CreationSession = {
      platforms: ["x"],
      story,
      pitch: { id: story.id, angle: "值得写吗", value: "", verify: "" },
      notes: "",
      targets: {},
      proposals: {},
    };
    const chat = db.createChat(persona.id, "test creation", creation);
    const agent = { state: { messages: chat.messages } } as unknown as Agent;
    const tools = creationTools(loadConfig({}), creation, () => agent);
    const propose = tools.find((tool) => tool.name === "propose_platform_draft")!;
    const proposal = {
      platform: "x",
      title: "本地发布流程",
      body: "这是一条经过确认后才会保存的候选稿。",
      summary: "候选稿摘要",
      tags: ["测试"],
      evidence: "无公开来源，按用户素材改写。",
    };
    try {
      beginCreationTurn(db, chat, agent);
      await expect(propose.execute("call-1", proposal)).rejects.toThrow("请先与用户确认创作方向");
      cancelCreationTurn(agent);

      chat.messages.push(
        { role: "user", content: "先确认方向" },
        { role: "assistant", content: [{ type: "text", text: "请确认读者和角度。" }], stopReason: "stop" },
      );
      beginCreationTurn(db, chat, agent);
      chat.messages.push({ role: "user", content: "可以开始起草" });
      const result = await propose.execute("call-2", proposal) as {
        content: Array<{ text: string }>;
      };
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        platform: "x",
        qualityReport: { passed: true },
      });
      const finished = finishCreationTurn(chat, agent)!;
      expect(finished.previewId).toBeTruthy();
      expect(finished.previews?.[0]).toMatchObject({ id: finished.previewId, turn: 2 });
      expect(finished.proposals.x?.body).toBe(proposal.body);
      expect(db.listDrafts({ personaId: persona.id })).toHaveLength(0);

      chat.creation = finished;
      db.saveChatCreation(chat.id, finished);
      const recordCreation = vi.fn();
      const saved = saveCreation(db, { recordCreation } as unknown as Newsroom, chat, finished.previewId);
      expect(saved.drafts).toHaveLength(1);
      expect(saved.drafts[0]).toMatchObject({
        platform: "x",
        title: proposal.title,
        body: proposal.body,
        status: "ready_for_approval",
      });
      expect(saved.creation.targets.x?.id).toBe(saved.drafts[0]!.id);
      expect(saved.creation.proposals).toEqual({});
      expect(saved.creation.previewId).toBeUndefined();
      expect(saved.creation.previews?.[0]?.saved?.x?.id).toBe(saved.drafts[0]!.id);
      expect(recordCreation).toHaveBeenCalledOnce();
      expect(() => saveCreation(db, { recordCreation } as unknown as Newsroom, db.getChat(chat.id)!, finished.previewId))
        .toThrow("候选稿已变化");
    } finally {
      cancelCreationTurn(agent);
      db.close();
    }
  });

  it("attaches HTML-rendered images to the revision preview", async () => {
    const db = new SwinggDatabase(":memory:");
    const mediaPaths = ["/outputs/creation-cards-test/cards/card_1.png"];
    const render = vi.spyOn(xhsAdapter, "renderCreationXhsCards").mockResolvedValue(mediaPaths);
    try {
      const persona = db.createPersona({ name: "Test", slug: "test" });
      const draft = db.createDraft({
        personaId: persona.id,
        projectSlug: "revision-test",
        platform: "xiaohongshu",
        contentType: "xhs_note",
        title: "旧标题",
        body: "旧正文",
      });
      const creation: CreationSession = {
        platforms: ["xiaohongshu"],
        targets: { xiaohongshu: { id: draft.id, revision: draft.updatedAt } },
        proposals: {},
      };
      const chat = db.createChat(persona.id, "test HTML cards", creation);
      const agent = { state: { messages: chat.messages } } as unknown as Agent;
      const tools = creationTools(loadConfig({}), creation, () => agent);
      const renderCards = tools.find(tool => tool.name === "render_creation_cards")!;
      const propose = tools.find(tool => tool.name === "propose_platform_draft")!;
      beginCreationTurn(db, chat, agent);
      const html = `<article class="card"><h1>设计方案</h1><pre>${"Long source quotation. ".repeat(20)}</pre></article>`;
      await expect(renderCards.execute("empty", {})).rejects.toThrow("两者只能传一种");
      await renderCards.execute("render", { html });
      expect(render).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ html }));
      await propose.execute("propose", {
        platform: "xiaohongshu", title: "设计方案", body: "候选正文", summary: "", tags: [], evidence: "",
      });
      expect(finishCreationTurn(chat, agent)?.proposals.xiaohongshu?.mediaPaths).toEqual(mediaPaths);
      expect(db.getDraft(draft.id)?.mediaPaths).toEqual([]);
    } finally {
      render.mockRestore();
      db.close();
    }
  });

  it("allows proposing a revision on the first turn for an existing draft", async () => {
    const db = new SwinggDatabase(":memory:");
    try {
      const persona = db.createPersona({ name: "Test", slug: "test" });
      const draft = db.createDraft({
        personaId: persona.id,
        projectSlug: "revision-test",
        platform: "x",
        contentType: "post",
        title: "旧标题",
        body: "旧正文",
      });
      const creation: CreationSession = {
        platforms: ["x"],
        targets: { x: { id: draft.id, revision: draft.updatedAt } },
        proposals: {},
      };
      const chat = db.createChat(persona.id, "test revision", creation);
      const agent = { state: { messages: chat.messages } } as unknown as Agent;
      const tools = creationTools(loadConfig({}), creation, () => agent);
      const propose = tools.find((tool) => tool.name === "propose_platform_draft")!;
      try {
        beginCreationTurn(db, chat, agent);
        chat.messages.push({ role: "user", content: "修改这份稿件" });
        const result = await propose.execute("call-1", {
          platform: "x",
          title: "新标题",
          body: "这是修改后的正文。",
          summary: "",
          tags: [],
          evidence: "按指令修改",
        }) as { content: Array<{ text: string }> };
        expect(JSON.parse(result.content[0]!.text)).toMatchObject({ platform: "x" });
        const finished = finishCreationTurn(chat, agent)!;
        expect(finished.proposals.x).toMatchObject({ title: "新标题", body: "这是修改后的正文。" });
        expect(finished.proposals.x?.target).toEqual({ id: draft.id, revision: draft.updatedAt });
        chat.creation = finished;
        chat.messages.push({ role: "assistant", content: "已提交候选稿。" });
        beginCreationTurn(db, chat, agent);
        chat.messages.push({ role: "user", content: "再缩短一点" });
        const readDrafts = tools.find(tool => tool.name === "get_creation_drafts")!;
        const drafts = await readDrafts.execute("read", {}) as { content: Array<{ text: string }> };
        expect(JSON.parse(drafts.content[0]!.text)).toMatchObject({
          pendingProposals: [{ body: "这是修改后的正文。" }],
        });
        await propose.execute("call-2", {
          platform: "x", title: "新标题", body: "更短的正文。", summary: "", tags: [], evidence: "",
        });
        const revised = finishCreationTurn(chat, agent)!;
        expect(revised.previews).toMatchObject([
          { id: finished.previewId, turn: 0, proposals: { x: { body: "这是修改后的正文。" } } },
          { id: revised.previewId, turn: 2, proposals: { x: { body: "更短的正文。" } } },
        ]);
        const rules = await loadCreationRules(creation);
        expect(rules).toContain("本轮调用 propose_platform_draft");
        expect(rules).not.toContain("此轮不能生成候选稿");
      } finally {
        cancelCreationTurn(agent);
      }
    } finally {
      db.close();
    }
  });
});

describe("Tavily key pool", () => {
  it("parses, deduplicates and validates key lists", () => {
    expect(parseTavilyKeys("tvly-a, tvly-b\ntvly-a;tvly-c")).toEqual(["tvly-a", "tvly-b", "tvly-c"]);
    const db = new SwinggDatabase(":memory:");
    try {
      const pool = tavilySearch(db, loadConfig({}));
      expect(() => pool.save("tvly-a\nbad key")).toThrow("最多支持 50 个 Key");
      pool.save("tvly-aaaaaaaaaaaa\ntvly-bbbbbbbbbbbb");
      expect(pool.status()).toMatchObject({ savedCount: 2, environmentCount: 0 });
      expect(pool.status().keys.map((key) => key.status)).toEqual(["可尝试", "可尝试"]);
    } finally {
      db.close();
    }
  });

  it("fails over invalid, rate-limited and quota-exhausted keys internally", async () => {
    const db = new SwinggDatabase(":memory:");
    try {
      const pool = tavilySearch(db, loadConfig({}));
      pool.save("tvly-aaaaaaaaaaaa\ntvly-bbbbbbbbbbbb");
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
        const authorization = String((init?.headers as Record<string, string>).Authorization);
        calls.push(authorization);
        if (authorization.endsWith("tvly-aaaaaaaaaaaa")) return new Response("{}", { status: 401 });
        return new Response(JSON.stringify({
          results: [{ url: "https://example.com/ok", title: "OK", content: "result" }],
        }), { status: 200 });
      }));
      const result = await pool.search("test query", 1);
      expect(result).toEqual([{ url: "https://example.com/ok", title: "OK", excerpt: "result" }]);
      expect(pool.status().keys[0]?.status).toBe("无效");
      expect(pool.status().keys[1]?.status).toBe("可尝试");
      expect(calls).toEqual(["Bearer tvly-aaaaaaaaaaaa", "Bearer tvly-bbbbbbbbbbbb"]);

      const limitedDb = new SwinggDatabase(":memory:");
      try {
        const limited = tavilySearch(limitedDb, loadConfig({}));
        limited.save("tvly-cccccccccccc");
        const limitedCalls: string[] = [];
        vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
          limitedCalls.push(String((init?.headers as Record<string, string>).Authorization));
          return new Response("{}", { status: 429, headers: { "Retry-After": "60" } });
        }));
        await expect(limited.search("limited query", 1)).rejects.toThrow("没有可用的 Key");
        await expect(limited.search("limited query", 1)).rejects.toThrow("没有可用的 Key");
        expect(limited.status().keys[0]?.status).toBe("暂时限流");
        expect(limitedCalls).toHaveLength(1);
      } finally {
        limitedDb.close();
      }

      const quotaDb = new SwinggDatabase(":memory:");
      try {
        const quota = tavilySearch(quotaDb, loadConfig({}));
        quota.save("tvly-dddddddddddd");
        const quotaCalls: string[] = [];
        vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
          quotaCalls.push(String((init?.headers as Record<string, string>).Authorization));
          return new Response("{}", { status: 432 });
        }));
        await expect(quota.search("quota query", 1)).rejects.toThrow("没有可用的 Key");
        expect(quota.status().keys[0]?.status).toBe("额度用尽");
        quota.save("tvly-dddddddddddd");
        expect(quota.status().keys[0]?.status).toBe("额度用尽");
        await expect(quota.search("quota query", 1)).rejects.toThrow("没有可用的 Key");
        expect(quotaCalls).toHaveLength(1);
      } finally {
        quotaDb.close();
      }
    } finally {
      db.close();
    }
  });
});

describe("Phoenix tracing settings", () => {
  it("normalizes endpoints, masks the API key and probes the collector", async () => {
    const db = new SwinggDatabase(":memory:");
    try {
      configurePhoenix(db, {
        enabled: true,
        url: "http://localhost:6006/",
        endpoint: "http://localhost:6006/v1/traces",
        project: "swiftpost-test",
        apiKey: "phx-secret",
        captureContent: true,
      });
      const saved = phoenixSettings(db);
      expect(saved).toMatchObject({
        enabled: true,
        url: "http://localhost:6006",
        endpoint: "http://localhost:6006/v1/traces",
        project: "swiftpost-test",
        apiKey: "phx-secret",
        captureContent: true,
      });
      const pub = publicPhoenixSettings(db);
      expect(pub).not.toHaveProperty("apiKey");
      expect(pub.hasApiKey).toBe(true);

      configurePhoenix(db, { enabled: false, url: saved.url, endpoint: "", project: saved.project, apiKey: "" });
      expect(phoenixSettings(db).apiKey).toBe("phx-secret");
      expect(phoenixSettings(db).endpoint).toBe("http://localhost:6006/v1/traces");
      configurePhoenix(db, { url: saved.url, endpoint: "", project: saved.project, clearApiKey: true });
      expect(phoenixSettings(db).apiKey).toBe("");
      expect(() => configurePhoenix(db, { url: "ftp://bad" })).toThrow("有效的 Phoenix");

      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);
      configurePhoenix(db, { enabled: true, url: saved.url, endpoint: saved.url, project: saved.project });
      await probePhoenix(db);
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("http://localhost:6006/v1/traces");
      expect(init).toMatchObject({ method: "POST", redirect: "error" });
    } finally {
      db.close();
    }
  });
});

describe("Persistent chat sessions", () => {
  it("exposes live messages while a turn is running", async () => {
    const db = new SwinggDatabase(":memory:");
    try {
      const persona = db.createPersona({ name: "Test", slug: "test" });
      const chat = db.createChat(persona.id, "test");
      const agent = { state: { messages: [] as unknown[] } } as unknown as Agent;
      const sessions = new PersistentChatSessions(db, async () => agent);
      await sessions.acquire(chat.id);
      agent.state.messages.push({
        role: "user",
        content: [{ type: "text", text: "改一下标题" }],
        timestamp: 1,
      });
      (agent.state.messages as unknown[]).push({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "先读原稿，再按指令修改。" },
          { type: "text", text: "正在修改标题。" },
        ],
        timestamp: 2,
      });
      expect(sessions.liveMessages(chat.id)).toHaveLength(2);
      expect(visibleChatMessages(sessions.liveMessages(chat.id)!, chat.id)).toMatchObject([
        { role: "user", text: "改一下标题" },
        { role: "assistant", thinking: "先读原稿，再按指令修改。", text: "正在修改标题。" },
      ]);
      sessions.release(chat.id);
      expect(sessions.liveMessages(chat.id)).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
