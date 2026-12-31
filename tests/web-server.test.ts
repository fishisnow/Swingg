import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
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
});
