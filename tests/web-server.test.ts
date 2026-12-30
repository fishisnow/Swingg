import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createSwiftPostApp } from "../src/web-server.js";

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
    const { server, ctx } = await createSwiftPostApp({ dbPath: path.join(dir, "swiftpost.db") });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
      expect(health.service).toBe("swiftpost-web");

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
          body: "SwiftPost 本地社媒 Agent Phase 1 测试推文。",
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
});
