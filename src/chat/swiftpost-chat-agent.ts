import type { Agent } from "@earendil-works/pi-agent-core";
import { createSocialAgent } from "../agent/create-social-agent.js";
import type { AppConfig } from "../config.js";
import { createMcpAgentTools } from "../mcp/agent-tools.js";
import { formatPersonaProfilePrompt, readPersonaProfile } from "../social/profiles.js";
import type { PersonaRecord, SwiftPostDatabase } from "../storage/database.js";
import { createSocialTools, listAvailableSkills } from "../tools/social-tools.js";
import { enableChatCompaction } from "./compaction.js";

export async function createSwiftPostChatAgent(
  config: AppConfig,
  database: SwiftPostDatabase,
  persona: PersonaRecord,
): Promise<Agent> {
  const profile = await readPersonaProfile(persona.slug, persona.name);
  const skills = await listAvailableSkills();
  const bindings = database.listPlatformBindings(persona.id);
  const skillsSummary = skills.map((s) => `- \`${s.name}\`: ${s.description}`).join("\n");
  const bindingsSummary = bindings
    .map((b) => `- ${b.platform}: mode=${b.mode}, status=${b.authStatus}${b.handle ? `, handle=@${b.handle}` : ""}${b.displayName ? `, name=${b.displayName}` : ""}`)
    .join("\n");

  const agent = await createSocialAgent(config, {
    tools: [
      ...createSocialTools(config, database, persona),
      ...createMcpAgentTools(database.listMcpServers().filter(server => server.id !== "x-official-mcp")),
    ],
    systemPromptAppend: [
      formatPersonaProfilePrompt(persona, profile),
      `## 当前账号组三平台连接状态\n${bindingsSummary}`,
      `## 可按需加载的 Skills（调用 read_skill 获取细则）\n${skillsSummary}`,
      `提示：凡是生成平台成稿，务必先调用 \`check_content_quality\` 做确定性字数/合规核对，再调用 \`create_or_update_draft\` 保存到「稿件库」等待用户人工确认发布。`,
    ].join("\n\n"),
  });

  enableChatCompaction(agent, {
    persist(checkpoint) {
      if (agent.sessionId) database.setChatCompaction(agent.sessionId, checkpoint);
    },
  });
  return agent;
}
