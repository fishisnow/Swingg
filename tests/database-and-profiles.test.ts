import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendPersonaMemory,
  ensureStarterPersona,
  readPersonaProfile,
  writePersonaDimension,
} from "../src/social/profiles.js";
import { SwiftPostDatabase } from "../src/storage/database.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("database and multi-persona profiles", () => {
  it("creates multiple personas with isolated bindings and 6D profiles", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "swiftpost-test-"));
    tempDirs.push(dir);
    const db = new SwiftPostDatabase(path.join(dir, "swiftpost.db"));
    try {
      const mcpServers = db.listMcpServers();
      expect(mcpServers).toHaveLength(0);

      const main = await ensureStarterPersona(db, path.join(dir, "accounts"));
      expect(main.slug).toBe("main");
      expect(db.listPlatformBindings(main.id)).toHaveLength(3);

      const second = db.createPersona({ slug: "ai-lab", name: "AI 实验室" });
      const profile = await readPersonaProfile(second.slug, second.name, path.join(dir, "accounts"));
      expect(profile.identity).toContain("AI 实验室");

      await writePersonaDimension(second.slug, "style", "# 内容风格\n\n冷静、工程视角。", second.name, path.join(dir, "accounts"));
      await appendPersonaMemory(second.slug, "带代码对比图的 X 帖子收藏率高 3 倍", "高表现内容规律", second.name, path.join(dir, "accounts"));

      const updated = await readPersonaProfile(second.slug, second.name, path.join(dir, "accounts"));
      expect(updated.style).toContain("冷静、工程视角");
      expect(updated.memory).toContain("带代码对比图的 X 帖子收藏率高 3 倍");
    } finally {
      db.close();
    }
  });
});
