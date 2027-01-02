import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { SwinggDatabase } from "../src/storage/database.js";
import { Newsroom } from "../src/social/newsroom.js";
import { grokPromptURL } from "../src/platforms/x-adapter.js";

it("opens the local bot without a target id", () => {
  const url = new URL(grokPromptURL("原文 & #1"));
  expect([...url.searchParams.entries()]).toEqual([["text", "原文 & #1"]]);
});
it("adds international subscriptions once and preserves existing source settings", async () => {
  const db = new SwinggDatabase(":memory:");
  try {
    const persona = db.createPersona({ name: "Test", slug: "test" });
    const desk = new Newsroom(db, () => loadConfig({}), undefined, undefined, async () => ({
      identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "",
    }));
    const initial = await desk.view(persona);
    expect(initial.sources).toHaveLength(23);

    const existing = initial.sources.find((item) => item.name === "Appfigures")!;
    const custom = { ...existing, customName: "Mobile revenue", count: 12 };
    db.saveNewsroom(persona.id, {
      ...initial, sources: [custom], internationalSourcesAdded: undefined, checked: 123, keywords: "AI",
    });
    const updated = await desk.view(persona);
    expect(updated.sources).toHaveLength(8);
    expect(updated.sources[0]).toEqual(custom);
    expect(updated.checked).toBe(0);
    expect(updated.keywords).toBe("AI");

    await desk.run(persona, "remove-source", { originalUrl: existing.url });
    expect((await desk.view(persona)).sources).toHaveLength(7);
  } finally {
    db.close();
  }
});

it("enables translation for the five official AI sources once without duplicating Hugging Face", async () => {
  const db = new SwinggDatabase(":memory:");
  try {
    const persona = db.createPersona({ name: "Test", slug: "test" });
    const desk = new Newsroom(db, () => loadConfig({}), undefined, undefined, async () => ({
      identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "",
    }));
    const initial = await desk.view(persona);
    const aiSources = initial.sources.filter((item) => item.translate);
    expect(aiSources.map((item) => item.url)).toEqual([
      "https://huggingface.co/blog/feed.xml",
      "https://openai.com/news/rss.xml",
      "https://openai.com/news/engineering/rss.xml",
      "https://deepmind.google/blog/rss.xml",
      "https://blog.google/technology/ai/rss/",
    ]);

    const existing = { ...aiSources[0]!, customName: "My Hugging Face", translate: false };
    const custom = { url: "https://example.com/rss", name: "Custom", error: "", count: 0, translate: true };
    db.saveNewsroom(persona.id, { ...initial, sources: [existing, custom], officialAiSourcesAdded: undefined });
    const updated = await desk.view(persona);
    expect(updated.sources).toHaveLength(6);
    expect(updated.sources[0]).toEqual({ ...existing, translate: true });
    expect(updated.sources[1]).toEqual(custom);
    expect(updated.sources.every((item) => item.translate)).toBe(true);

    await desk.run(persona, "save-source", { url: existing.url, originalUrl: existing.url, translate: false });
    expect((await desk.view(persona)).sources[0]?.translate).toBe(false);
  } finally {
    db.close();
  }
});

it("translates opted-in feeds in the background and only reuses translations for unchanged text", async () => {
  const db = new SwinggDatabase(":memory:");
  const persona = db.createPersona({ name: "Test", slug: "test" });
  const url = "https://example.com/feed";
  const article = {
    id: "", url, time: Date.now(), seen: Date.now(), source: "Example",
    title: "Startup raises prices", summary: "Revenue rose last quarter.", link: "https://example.com/story",
  };
  const results = { title: "初创公司涨价", summary: "上季度营收增长。" };
  const translator = vi.fn(async (items: Array<{ id: string }>): Promise<{
    items: Record<string, typeof results>; error?: string;
  }> => ({
    items: Object.fromEntries(items.map(({ id }) => [id, results])),
  }));
  const desk = new Newsroom(db, () => loadConfig({}), undefined,
    async () => ({ name: "Example", items: [{ ...article }] }),
    async () => ({ identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "" }), translator);
  const refresh = () => desk.run(persona, "refresh-source", { originalUrl: url });
  const toggle = (translate: boolean) => desk.run(persona, "save-source", { url, originalUrl: url, translate });
  try {
    await desk.run(persona, "save-source", { url });
    await refresh();
    expect(translator).not.toHaveBeenCalled();

    await toggle(true);
    await vi.waitFor(async () => {
      const view = await desk.view(persona);
      expect(view.translating).toBe(false);
      expect(view.sourceStories[0]).toMatchObject({ title: article.title, summary: article.summary, translation: results });
    });
    await refresh();
    expect(translator).toHaveBeenCalledTimes(1);

    await toggle(false);
    expect((await desk.view(persona)).stories[0]?.translation).toBeUndefined();
    await toggle(true);
    expect((await desk.view(persona)).stories[0]?.translation).toEqual(results);
    expect(translator).toHaveBeenCalledTimes(1);

    article.summary = "Revenue fell last quarter.";
    translator.mockResolvedValueOnce({ items: {}, error: "语言包尚未安装" });
    await refresh();
    await vi.waitFor(async () => {
      const view = await desk.view(persona);
      expect(view.sources.find((item) => item.url === url)).toMatchObject({ error: "", translationError: "语言包尚未安装" });
      expect(view.stories[0]).toMatchObject({ summary: article.summary });
      expect(view.stories[0]?.translation).toBeUndefined();
    });
    await refresh();
    await vi.waitFor(async () => {
      const view = await desk.view(persona);
      expect(view.sources.find((item) => item.url === url)?.translationError).toBeUndefined();
      expect(view.stories[0]?.translation).toEqual(results);
    });
  } finally {
    db.close();
  }
});

it("isolates accounts, ranks and deduplicates feeds, saves only complete batches for review", async () => {
  const db = new SwinggDatabase(":memory:");
  const p = db.createPersona({ name: "Test", slug: "test" });
  const p2 = db.createPersona({ name: "Other", slug: "other" });
  let result: unknown;
  const now = Date.now();
  const items = ["其他", "开源项目", "开源项目", "过期"].map((title, i) => ({
    title,
    link: "https://example.com/?p=" + i,
    summary: "摘要",
    time: now - (i === 3 ? 90 : 1) * 3600000,
    seen: now,
    id: "",
    source: "",
    url: "",
  }));
  const desk = new Newsroom(
    db,
    () => loadConfig({}),
    async () => result,
    async (_, url) => {
      if (url.includes("bad")) throw Error("offline");
      return { name: "测试源", items };
    },
    async () => ({
      identity: "开源",
      style: "",
      preferences: "",
      memory: "",
      platforms: "",
      audience: "",
    }),
  );
  await desk.run(p, "settings", {
    urls: "https://example.com/rss\nhttps://bad.example/feed",
  });
  const v = await desk.view(p);
  expect(v.sources[1]?.error).toBe("offline");
  expect(v.stories.map((s) => s.title)).toEqual(["开源项目", "其他"]);
  expect((await desk.view(p2)).stories).toHaveLength(0);
  const id = v.stories[0]!.id;
  const pitch = {
    id,
    angle: "值得参与吗",
    value: "投入成本",
    verify: "维护频率",
  };
  result = { pitches: [pitch, pitch, { ...pitch, id: "missing" }] };
  await desk.run(p, "pitch");
  expect((await desk.view(p)).pitches).toHaveLength(1);
  const opts = {
    id,
    angle: pitch.angle,
    platforms: ["x", "wechat_oa", "xiaohongshu"],
  };
  await expect(desk.run(p, "produce", opts)).rejects.toThrow("未知操作");
  expect(db.listDrafts({ personaId: p.id })).toHaveLength(0);
  const chat = await desk.startCreation(p, opts);
  expect(chat.creation).toMatchObject({
    platforms: opts.platforms,
    notes: "",
    proposals: {},
    targets: {},
    pitch,
    story: { id },
  });
  expect((await desk.startCreation(p, opts)).id).toBe(chat.id);
  const separate = await desk.startCreation(p, { ...opts, newWork: true });
  expect(separate.id).not.toBe(chat.id);
  expect(db.listChats(p.id)).toHaveLength(2);
  await expect(desk.startCreation(p, { ...opts, platforms: [] })).rejects.toThrow("至少选择一个平台");
  await expect(desk.startCreation(p, { ...opts, angle: "" })).rejects.toThrow("创作方向");
  await expect(desk.startCreation(p, { ...opts, id: "missing" })).rejects.toThrow("线索已更新");
  await desk.run(p, "settings", { urls: "" });
  expect((await desk.view(p)).stories).toHaveLength(0);
  db.close();
});

it("keeps topic leads, skipped stories and pitch generation independent", async () => {
  const db = new SwinggDatabase(":memory:");
  const persona = db.createPersona({ name: "Test", slug: "test" });
  const now = Date.now();
  const titles = ["AI startup raises funding", "Email design patterns", "Open source developer tools", "A machine learning course"];
  const model = vi.fn(async (_config, _task, context: unknown) => {
    const { stories } = context as { stories: Array<{ id: string }> };
    return { pitches: [{ id: stories[0]?.id, angle: "关注什么变化", value: "读者价值", verify: "待核实事实" }] };
  });
  const desk = new Newsroom(db, () => loadConfig({}), model,
    async () => ({ name: "Example", items: titles.map((title, index) => ({
      title, id: "", source: "", url: "", link: `https://example.com/stories/${index}`,
      summary: "", time: now - index * 1000, seen: now,
    })) }),
    async () => ({ identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "" }));
  try {
    await desk.run(persona, "settings", { urls: "https://example.com/rss" });
    const view = await desk.view(persona);
    const ai = view.topics.find((topic) => topic.id === "ai")!;
    const tech = view.topics.find((topic) => topic.id === "tech")!;
    const startup = view.topics.find((topic) => topic.id === "startup")!;
    expect(ai.stories.map((story) => story.title)).toEqual([titles[0], titles[3]]);
    expect(tech.stories.map((story) => story.title)).toEqual([titles[2]]);
    expect(startup.stories.map((story) => story.title)).toEqual([titles[0]]);
    expect(view.stories).toHaveLength(4);

    await desk.run(persona, "pitch", { topicId: ai.id });
    expect(model.mock.calls[0]?.[2]).toMatchObject({ topic: "AI", stories: [{ title: titles[0] }, { title: titles[3] }] });
    expect((await desk.view(persona)).topics.map((topic) => topic.pitches.length)).toEqual([1, 0, 0, 0]);
    await desk.run(persona, "hide", { topicId: ai.id, id: ai.stories[0]!.id });
    const hidden = await desk.view(persona);
    expect(hidden.topics.find((topic) => topic.id === ai.id)?.stories.map((story) => story.title)).toEqual([titles[3]]);
    expect(hidden.topics.find((topic) => topic.id === startup.id)?.stories).toHaveLength(1);
    expect(hidden.stories).toHaveLength(4);

    await desk.run(persona, "save-topic", { name: "邮件", keywords: "email" });
    const custom = (await desk.view(persona)).topics.find((topic) => topic.name === "邮件")!;
    expect(custom.stories.map((story) => story.title)).toEqual([titles[1]]);
    await desk.run(persona, "save-topic", { topicId: custom.id, name: "学习", keywords: "machine learning", auto: true });
    expect((await desk.view(persona)).topics.find((topic) => topic.id === custom.id)).toMatchObject({
      name: "学习", auto: true, stories: [{ title: titles[3] }],
    });
    await desk.run(persona, "save-topic", { topicId: tech.id, name: tech.name, keywords: tech.keywords, auto: true });
    const morning = vi.spyOn(Date.prototype, "getHours").mockReturnValue(10);
    try {
      await desk.run(persona, "refresh");
      expect(model.mock.calls.slice(1).map((call) => call[2])).toMatchObject([
        { topic: "技术", stories: [{ title: titles[2] }] },
        { topic: "学习", stories: [{ title: titles[3] }] },
      ]);
      await desk.run(persona, "refresh");
      expect(model).toHaveBeenCalledTimes(3);
    } finally {
      morning.mockRestore();
    }
    await desk.run(persona, "remove-topic", { topicId: custom.id });
    expect((await desk.view(persona)).topics.map((topic) => topic.id)).toEqual([ai.id, tech.id, startup.id, "overseas"]);
  } finally {
    db.close();
  }
});

it("moves legacy keywords and daily selection preferences into an editable topic", async () => {
  const db = new SwinggDatabase(":memory:");
  try {
    const persona = db.createPersona({ name: "Test", slug: "test" });
    const desk = new Newsroom(db, () => loadConfig({}), undefined, undefined,
      async () => ({ identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "" }));
    const before = await desk.view(persona);
    const legacyPitch = { id: "original", angle: "已有选题", value: "价值", verify: "核实" };
    db.saveNewsroom(persona.id, { ...before, topics: undefined, keywords: "RAG 数据库", auto: true,
      date: "2026-12-30", pitches: [legacyPitch], hidden: ["hidden"] });
    const migrated = await desk.view(persona);
    expect(migrated).toMatchObject({ keywords: "", auto: false, hidden: ["hidden"] });
    expect(migrated.topics[0]).toMatchObject({ name: "原有关注", keywords: "rag、数据库", auto: true, date: "2026-12-30" });
    expect(JSON.parse(db.newsroom(persona.id)!).topics[0].pitches).toEqual([legacyPitch]);
    expect((await desk.view(persona)).topics).toHaveLength(5);
  } finally {
    db.close();
  }
});

it("uses the subscription label to populate the overseas topic regardless of article language", async () => {
  const db = new SwinggDatabase(":memory:");
  const persona = db.createPersona({ name: "Test", slug: "test" });
  const domestic = "https://www.huxiu.com/rss/0.xml";
  const overseas = "https://sifted.eu/feed/";
  const custom = "https://example.com/rss";
  const desk = new Newsroom(db, () => loadConfig({}), undefined,
    async (_, url) => ({ name: url, items: [{
      id: "", url: "", source: "", title: url === domestic ? "English headline" : url === overseas ? "中文标题" : "Custom story",
      summary: "", time: Date.now(), seen: Date.now(), link: `${url}#story`,
    }] }), async () => ({ identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "" }));
  try {
    await desk.run(persona, "settings", { urls: [domestic, overseas, custom].join("\n") });
    const current = JSON.parse(db.newsroom(persona.id)!);
    delete current.overseasTopicAdded;
    current.sources.forEach((source: { region?: string }) => delete source.region);
    current.topics = current.topics.filter((topic: { id: string }) => topic.id !== "overseas");
    db.saveNewsroom(persona.id, current);
    const migrated = await desk.view(persona);
    expect(migrated.sources.map((source) => source.region)).toEqual(["domestic", "overseas", undefined]);
    expect(migrated.topics.find((topic) => topic.id === "overseas")).toMatchObject({
      region: "overseas", keywords: "", stories: [{ title: "中文标题" }],
    });
    await desk.run(persona, "save-source", { url: custom, originalUrl: custom, region: "overseas" });
    const updated = await desk.view(persona);
    expect(updated.topics.find((topic) => topic.id === "overseas")?.stories.map((story) => story.title).sort())
      .toEqual(["Custom story", "中文标题"]);
    expect(updated.stories).toHaveLength(3);
    await desk.run(persona, "remove-topic", { topicId: "overseas" });
    expect((await desk.view(persona)).topics.some((topic) => topic.id === "overseas")).toBe(false);
  } finally {
    db.close();
  }
});

it("refreshes a single source and retains shared stories in each source view", async () => {
  const db = new SwinggDatabase(":memory:");
  const persona = db.createPersona({ name: "Test", slug: "test" });
  const now = Date.now();
  const reads: string[] = [];
  const story = {
    title: "同一新闻", link: "https://example.com/shared", summary: "",
    time: now, seen: now, id: "", source: "", url: "",
  };
  const desk = new Newsroom(db, () => loadConfig({}), async () => ({ blocked: "已找到用于写稿的线索" }),
    async (_, url) => { reads.push(url); return { name: "测试来源", items: [story] }; },
    async () => ({ identity: "", style: "", preferences: "", memory: "", platforms: "", audience: "" }));
  const first = "https://example.com/first";
  const second = "https://example.com/second";
  try {
    await desk.run(persona, "settings", { urls: first });
    await desk.run(persona, "save-source", { url: second, name: "我的订阅" });
    reads.length = 0;
    const previous = await desk.view(persona);
    await desk.run(persona, "refresh-source", { originalUrl: second });
    const refreshed = await desk.view(persona);
    expect(reads).toEqual([second]);
    expect(refreshed.checked).toBe(previous.checked);
    expect(refreshed.stories).toHaveLength(1);
    expect(refreshed.sourceStories).toHaveLength(2);
    expect(refreshed.sourceStories).toContainEqual(expect.objectContaining({ url: second, source: "我的订阅" }));
    await desk.run(persona, "save-topic", { name: "同一条线索", keywords: "同一新闻" });
    await desk.run(persona, "save-topic", { name: "另一个主题", keywords: "不匹配" });
    const scoped = await desk.view(persona);
    const matching = scoped.topics.find((topic) => topic.name === "同一条线索")!;
    const other = scoped.topics.find((topic) => topic.name === "另一个主题")!;
    expect(matching.stories).toHaveLength(1);
    expect(matching.sourceStories).toHaveLength(2);
    expect(matching.sourceStories.find((item) => item.url === second)?.source).toBe("我的订阅");
    const opts = { id: matching.sourceStories[0]!.id, sourceUrl: second, angle: "按来源写稿", platforms: ["x"] };
    await expect(desk.run(persona, "produce", { ...opts, topicId: matching.id })).rejects.toThrow("未知操作");
    const creationChat = await desk.startCreation(persona, { ...opts, topicId: matching.id });
    expect(creationChat.creation?.story?.id).toBe(opts.id);
    expect(creationChat.creation?.platforms).toEqual(["x"]);
    await expect(desk.startCreation(persona, { ...opts, topicId: other.id })).rejects.toThrow("线索已更新");
    await desk.run(persona, "remove-source", { originalUrl: first });
    expect((await desk.view(persona)).sourceStories.map(item => item.url)).toEqual([second]);
  } finally {
    db.close();
  }
});
