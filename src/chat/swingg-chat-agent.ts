import type { Agent } from "@earendil-works/pi-agent-core";
import { createSocialAgent } from "../agent/create-social-agent.js";
import { writingTurnTimeoutMs, type AppConfig } from "../config.js";
import { createTavilyTool } from "../integrations/tavily.js";
import { createWebFetchTool } from "../integrations/web-fetch.js";
import { creationTools, loadCreationRules, type CreationSession } from "../social/creation.js";
import { createMcpAgentTools } from "../mcp/agent-tools.js";
import { formatPersonaProfilePrompt, readPersonaProfile } from "../social/profiles.js";
import type { PersonaRecord, SwinggDatabase } from "../storage/database.js";
import { createSocialTools, listAvailableSkills } from "../tools/social-tools.js";
import { enableChatCompaction } from "./compaction.js";

export async function createSwinggChatAgent(
  config: AppConfig,
  database: SwinggDatabase,
  persona: PersonaRecord,
  creation?: CreationSession,
): Promise<Agent> {
  const profile = await readPersonaProfile(persona.slug, persona.name);
  const skills = await listAvailableSkills();
  const bindings = database.listPlatformBindings(persona.id);
  const skillsSummary = skills.map((s) => `- \`${s.name}\`: ${s.description}`).join("\n");
  const bindingsSummary = bindings
    .map((b) => `- ${b.platform}: mode=${b.mode}, status=${b.authStatus}${b.handle ? `, handle=@${b.handle}` : ""}${b.displayName ? `, name=${b.displayName}` : ""}`)
    .join("\n");

  const socialTools = createSocialTools(config, database, persona);
  const tavily = createTavilyTool(database, config);
  const webFetch = createWebFetchTool(config);
  const agent: Agent = await createSocialAgent(config, {
    modelTimeoutMs: writingTurnTimeoutMs,
    ...(creation ? { maxTurns: 60 } : {}),
    tools: creation ? [
      ...socialTools.filter(tool => ["read_skill", "list_available_skills", "check_content_quality"].includes(tool.name)),
      tavily,
      webFetch,
      ...creationTools(config, creation, () => agent),
    ] : [
      ...socialTools,
      tavily,
      webFetch,
      ...createMcpAgentTools(database.listMcpServers().filter(server => server.id !== "x-official-mcp")),
    ],
    systemPromptAppend: [
      formatPersonaProfilePrompt(persona, profile),
      `## 当前账号组三平台连接状态\n${bindingsSummary}`,
      `## 可按需加载的 Skills（调用 read_skill 获取细则）\n${skillsSummary}`,
      creation ? await loadCreationRules(creation)
        : "提示：生成平台成稿时，先调用 check_content_quality，再调用 create_or_update_draft 保存到稿件库等待人工确认。",
    ].join("\n\n"),
  });

  enableChatCompaction(agent, {
    persist(checkpoint) {
      if (agent.sessionId) database.setChatCompaction(agent.sessionId, checkpoint);
    },
  });
  return agent;
}
