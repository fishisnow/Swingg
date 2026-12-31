import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { listProviderModels } from "../src/agent/model-catalog.js";
import { resolveModelCapabilities } from "../src/agent/create-social-agent.js";

describe("multiple writing models", () => {
  it("parses enabled model lists from env", () => {
    expect(loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "model-b",
      PI_MODELS: '["model-a","model-b"]',
    }).models).toEqual(["model-a", "model-b"]);
    expect(loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "model-b",
      PI_MODELS: "model-a, model-b",
    }).models).toEqual(["model-a", "model-b"]);
    expect(loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "model-b",
      PI_MODELS: "model-a",
    }).models).toEqual(["model-a", "model-b"]);
    expect(loadConfig({ PI_PROVIDER: "cursor" }).models).toEqual(["auto"]);
  });

  it("lists OpenAI-compatible models from the provider endpoint", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/v1/models" && req.headers.authorization === "Bearer test-key") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "model-b" }, { id: "model-a", name: "Model A" }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const models = await listProviderModels({
        provider: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "test-key",
      });
      expect(models).toEqual([
        { id: "model-a", name: "Model A" },
        { id: "model-b", name: "model-b" },
      ]);
      await expect(listProviderModels({
        provider: "openai",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "wrong",
      })).rejects.toThrow("模型服务返回 HTTP 404");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("resolves capabilities for each configured model", async () => {
    const config = loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "gpt-5",
      PI_MODELS: '["deepseek-v4.1-flash-1214","gpt-5"]',
      PI_BASE_URL: "https://example.com/v1",
      PI_API_KEY: "test-key",
      PI_THINKING_LEVEL: "max",
    });
    expect(config.models).toEqual(["deepseek-v4.1-flash-1214", "gpt-5"]);
    expect(await resolveModelCapabilities(config)).toMatchObject({
      supportedThinkingLevels: ["minimal", "low", "medium", "high"],
      thinkingLevel: "high",
    });
    expect(await resolveModelCapabilities({ ...config, model: "deepseek-v4.1-flash-1214" })).toMatchObject({
      supportedThinkingLevels: ["low", "high", "max"],
      thinkingLevel: "max",
    });
  });
});
