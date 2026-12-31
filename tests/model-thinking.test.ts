import { describe, expect, it } from "vitest";
import { createSocialAgent, resolveModelCapabilities, thinkingLevelMapForModelId } from "../src/agent/create-social-agent.js";
import { loadConfig } from "../src/config.js";

describe("writing model thinking depth", () => {
  it("loads and validates PI_THINKING_LEVEL", () => {
    expect(loadConfig({ PI_PROVIDER: "cursor" }).thinkingLevel).toBe("medium");
    expect(loadConfig({ PI_PROVIDER: "cursor", PI_THINKING_LEVEL: "HIGH" }).thinkingLevel).toBe("high");
    expect(() => loadConfig({ PI_PROVIDER: "cursor", PI_THINKING_LEVEL: "turbo" }))
      .toThrow("PI_THINKING_LEVEL must be one of");
  });

  it("treats custom API models as reasoning-capable by default", async () => {
    const config = loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "llama-3.3-70b",
      PI_BASE_URL: "https://example.com/v1",
      PI_API_KEY: "test-key",
    });
    const agent = await createSocialAgent(config);
    expect(agent.state.model.reasoning).toBe(true);
  });

  it("passes the selected thinking level and reasoning capability to the agent", async () => {
    const config = loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "deepseek-v4.1-flash-1214",
      PI_BASE_URL: "https://example.com/v1",
      PI_API_KEY: "test-key",
      PI_THINKING_LEVEL: "high",
    });
    const agent = await createSocialAgent(config);
    expect(agent.state.thinkingLevel).toBe("high");
    expect(agent.state.model.reasoning).toBe(true);
  });

  it("adapts supported thinking levels to the selected model family", async () => {
    expect(thinkingLevelMapForModelId("deepseek-v4.1-flash-1214", "openai")).toMatchObject({
      low: "low", high: "high", max: "max", medium: null,
    });
    const deepseek = loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "deepseek-v4.1-flash-1214",
      PI_BASE_URL: "https://example.com/v1",
      PI_API_KEY: "test-key",
      PI_THINKING_LEVEL: "max",
    });
    expect(await resolveModelCapabilities(deepseek)).toEqual({
      reasoning: true,
      supportedThinkingLevels: ["low", "high", "max"],
      thinkingLevel: "max",
    });

    const gpt5 = loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "gpt-5",
      PI_BASE_URL: "https://example.com/v1",
      PI_API_KEY: "test-key",
      PI_THINKING_LEVEL: "max",
    });
    expect(await resolveModelCapabilities(gpt5)).toEqual({
      reasoning: true,
      supportedThinkingLevels: ["minimal", "low", "medium", "high"],
      thinkingLevel: "high",
    });

    const llama = loadConfig({
      PI_PROVIDER: "openai",
      PI_MODEL: "llama-3.3-70b",
      PI_BASE_URL: "https://example.com/v1",
      PI_API_KEY: "test-key",
      PI_THINKING_LEVEL: "high",
    });
    expect(await resolveModelCapabilities(llama)).toEqual({
      reasoning: true,
      supportedThinkingLevels: ["off", "minimal", "low", "medium", "high"],
      thinkingLevel: "high",
    });
  });
});
