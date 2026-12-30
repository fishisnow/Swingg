import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { Type } from "@sinclair/typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { AppConfig } from "../config.js";
import { bundledSkillsDirectory, outputsDirectory, projectSkillsDirectory } from "../project-paths.js";
import { renderWechatHtml } from "../platforms/wechat-adapter.js";
import { renderXhsCards } from "../platforms/xhs-adapter.js";
import {
  appendPersonaMemory,
  readPersonaProfile,
  sanitizePersonaSlug,
} from "../social/profiles.js";
import { runQualityGate } from "../social/quality-gate.js";
import type { DraftContentType, PersonaRecord, PlatformId, SwiftPostDatabase } from "../storage/database.js";

export interface SkillDescriptor {
  name: string;
  description: string;
  directory: string;
}

export async function listAvailableSkills(): Promise<SkillDescriptor[]> {
  const roots = [projectSkillsDirectory, bundledSkillsDirectory];
  const seen = new Map<string, SkillDescriptor>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (seen.has(entry.name)) continue;
      const skillFile = path.join(root, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      const content = await readFile(skillFile, "utf8");
      const meta = parseFrontmatter(content);
      seen.set(entry.name, {
        name: meta.name || entry.name,
        description: meta.description || "社媒运营技能",
        directory: path.join(root, entry.name),
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function readSkillContent(name: string, relativeFile = "SKILL.md"): Promise<string> {
  const skills = await listAvailableSkills();
  const skill = skills.find((item) => item.name === name || path.basename(item.directory) === name);
  if (!skill) throw new Error(`未找到技能 "${name}"。请先调用 list_available_skills 查看可用技能。`);
  const baseReal = await realpath(skill.directory);
  const target = path.resolve(baseReal, relativeFile);
  const targetReal = await realpath(target);
  if (!targetReal.startsWith(baseReal + path.sep) && targetReal !== baseReal) {
    throw new Error("非法技能文件路径。");
  }
  return readFile(targetReal, "utf8");
}

function parseFrontmatter(markdown: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!match) return {};
  const lines = match[1]!.replace(/^description:\s*[>|]-?\r?\n((?:[ \t]+[^\n]*\n?)+)/m,
    (_, block: string) => "description: " + block.trim().split("\n")[0] + "\n").split(/\r?\n/);
  const result: { name?: string; description?: string } = {};
  for (const line of lines) {
    const m = /^(name|description)\s*:\s*(.+)$/.exec(line.trim());
    if (m) {
      const value = m[2]!.trim().replace(/^['"]|['"]$/g, "");
      if (m[1] === "name") result.name = value;
      if (m[1] === "description") result.description = value;
    }
  }
  return result;
}

function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], details: {}, ...(isError ? { isError: true } : {}) };
}

function safeProjectSlug(value: string): string {
  const clean = value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return clean || `project-${new Date().toISOString().slice(0, 10)}`;
}

const platformSchema = Type.Union([
  Type.Literal("x"),
  Type.Literal("wechat_oa"),
  Type.Literal("xiaohongshu"),
]);

const contentTypeSchema = Type.Union([
  Type.Literal("post"),
  Type.Literal("thread"),
  Type.Literal("article"),
  Type.Literal("wechat_article"),
  Type.Literal("xhs_note"),
]);

export function createSocialTools(
  config: AppConfig,
  database: SwiftPostDatabase,
  activePersona: PersonaRecord,
): AgentTool<any>[] {
  return [
    {
      name: "list_personas",
      label: "List personas",
      description: "列出本机配置的所有账号组/人设及其三平台绑定状态。",
      parameters: Type.Object({}),
      async execute() {
        const personas = database.listPersonas().map((p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          description: p.description,
          isDefault: p.isDefault,
          active: p.id === activePersona.id,
          bindings: database.listPlatformBindings(p.id).map((b) => ({
            platform: b.platform,
            mode: b.mode,
            handle: b.handle,
            displayName: b.displayName,
            authStatus: b.authStatus,
          })),
        }));
        return textResult(JSON.stringify({ personas }, null, 2));
      },
    },
    {
      name: "read_persona_profile",
      label: "Read persona profile",
      description: "读取当前或指定账号组的六维画像（identity / style / audience / platforms / preferences / memory）。创作前应先调用此工具。",
      parameters: Type.Object({
        personaSlug: Type.Optional(Type.String({ description: "账号组 slug，默认读取当前活跃账号组。" })),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as { personaSlug?: string };
        const target = params.personaSlug ? database.getPersona(params.personaSlug) : activePersona;
        if (!target) return textResult(`未找到账号组：${params.personaSlug}`, true);
        const profile = await readPersonaProfile(target.slug, target.name);
        return textResult(JSON.stringify({ persona: target, profile }, null, 2));
      },
    },
    {
      name: "update_persona_memory",
      label: "Update persona memory",
      description: "向当前账号组的 memory.md 沉淀一条可复用经验或用户显式偏好（不要写流水账）。",
      parameters: Type.Object({
        entry: Type.String({ minLength: 4, maxLength: 500 }),
        section: Type.Optional(Type.Union([
          Type.Literal("高表现内容规律"),
          Type.Literal("踩过的坑"),
          Type.Literal("用户显式偏好"),
        ])),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as { entry: string; section?: "高表现内容规律" | "踩过的坑" | "用户显式偏好" };
        await appendPersonaMemory(activePersona.slug, params.entry, params.section ?? "用户显式偏好", activePersona.name);
        return textResult(`已沉淀到 ${activePersona.slug}/memory.md（${params.section ?? "用户显式偏好"}）。`);
      },
    },
    {
      name: "list_available_skills",
      label: "List available skills",
      description: "列出 SwiftPost 已安装的社媒运营 Skills（名称与用途）。",
      parameters: Type.Object({}),
      async execute() {
        const skills = await listAvailableSkills();
        return textResult(JSON.stringify({ skills: skills.map(({ name, description }) => ({ name, description })) }, null, 2));
      },
    },
    {
      name: "read_skill",
      label: "Read skill",
      description: "按需读取指定社媒 Skill 的完整细则（如 x-post、wechat-article、xhs-note、quality-gate）。",
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 100 }),
        file: Type.Optional(Type.String({ description: "技能目录内相对路径，默认 SKILL.md" })),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as { name: string; file?: string };
        try {
          const content = await readSkillContent(params.name, params.file ?? "SKILL.md");
          return textResult(content);
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), true);
        }
      },
    },
    {
      name: "check_content_quality",
      label: "Check content quality",
      description: "确定性字数核算与发布前合规质检（X 280加权字符、小红书 20 全角标题、公众号标题摘要、风险词与 AI 腔检查）。不要心算字数，一律用本工具核对。",
      parameters: Type.Object({
        platform: platformSchema,
        contentType: Type.Optional(contentTypeSchema),
        title: Type.Optional(Type.String()),
        body: Type.String(),
        summary: Type.Optional(Type.String()),
        tags: Type.Optional(Type.Array(Type.String())),
        mediaPaths: Type.Optional(Type.Array(Type.String())),
        renderedHtmlPath: Type.Optional(Type.String()),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as {
          platform: PlatformId;
          contentType?: DraftContentType;
          title?: string;
          body: string;
          summary?: string;
          tags?: string[];
          mediaPaths?: string[];
          renderedHtmlPath?: string;
        };
        const report = runQualityGate(params);
        return textResult(JSON.stringify(report, null, 2));
      },
    },
    {
      name: "render_wechat_html",
      label: "Render WeChat HTML",
      description: "将公众号 Markdown 文章转为防丢样式的内联 CSS HTML 并落盘到 outputs/<projectSlug>/，支持 15 套主题（默认 refined-blue）。",
      parameters: Type.Object({
        projectSlug: Type.String({ minLength: 1, maxLength: 80 }),
        markdown: Type.String({ minLength: 10 }),
        theme: Type.Optional(Type.String({ description: "主题名，如 refined-blue / elegant-ink / warm-editorial / minimal-bw" })),
        title: Type.Optional(Type.String()),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as { projectSlug: string; markdown: string; theme?: string; title?: string };
        try {
          const result = await renderWechatHtml(config, {
            projectSlug: safeProjectSlug(params.projectSlug),
            markdown: params.markdown,
            ...(params.theme ? { theme: params.theme } : {}),
            ...(params.title ? { title: params.title } : {}),
          });
          return textResult(JSON.stringify(result, null, 2));
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), true);
        }
      },
    },
    {
      name: "render_xhs_cards",
      label: "Render Xiaohongshu cards",
      description: "将自包含 HTML（包含若干 1080x1440 的 .card 元素）批量渲染为小红书 3:4 PNG 卡片图组，落盘到 outputs/<projectSlug>/cards/。",
      parameters: Type.Object({
        projectSlug: Type.String({ minLength: 1, maxLength: 80 }),
        html: Type.String({ minLength: 20 }),
        selector: Type.Optional(Type.String({ description: "卡片 CSS 选择器，默认 .card" })),
        prefix: Type.Optional(Type.String({ description: "输出文件前缀，默认 card" })),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as { projectSlug: string; html: string; selector?: string; prefix?: string };
        try {
          const result = await renderXhsCards(config, {
            projectSlug: safeProjectSlug(params.projectSlug),
            html: params.html,
            ...(params.selector ? { selector: params.selector } : {}),
            ...(params.prefix ? { prefix: params.prefix } : {}),
          });
          return textResult(JSON.stringify(result, null, 2));
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), true);
        }
      },
    },
    {
      name: "create_or_update_draft",
      label: "Save platform draft",
      description: "保存或更新待人工确认的平台草稿（落盘到 outputs/<projectSlug>/ 并写入 SQLite）。注意：此工具不会自动发布，只提交到「草稿与发布台」等待用户审核确认。",
      parameters: Type.Object({
        draftId: Type.Optional(Type.String({ description: "若修改已有草稿请传 draftId" })),
        projectSlug: Type.String({ minLength: 1, maxLength: 80 }),
        platform: platformSchema,
        contentType: Type.Optional(contentTypeSchema),
        title: Type.Optional(Type.String()),
        body: Type.String({ minLength: 1 }),
        summary: Type.Optional(Type.String()),
        tags: Type.Optional(Type.Array(Type.String())),
        mediaPaths: Type.Optional(Type.Array(Type.String())),
        renderedHtmlPath: Type.Optional(Type.String()),
        theme: Type.Optional(Type.String()),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as {
          draftId?: string;
          projectSlug: string;
          platform: PlatformId;
          contentType?: DraftContentType;
          title?: string;
          body: string;
          summary?: string;
          tags?: string[];
          mediaPaths?: string[];
          renderedHtmlPath?: string;
          theme?: string;
        };
        const slug = safeProjectSlug(params.projectSlug);
        const contentType: DraftContentType = params.contentType ?? (
          params.platform === "wechat_oa"
            ? "wechat_article"
            : params.platform === "xiaohongshu"
              ? "xhs_note"
              : params.body.includes("\n---\n")
                ? "thread"
                : "post"
        );
        const outputDir = path.join(outputsDirectory, slug);
        await mkdir(outputDir, { recursive: true });
        await writeFile(
          path.join(outputDir, `${params.platform}-${sanitizePersonaSlug(activePersona.slug)}.md`),
          [params.title ? `# ${params.title}\n` : "", params.body, params.tags?.length ? `\n\n${params.tags.map((t) => `#${t.replace(/^#/, "")}`).join(" ")}` : ""].join("\n").trim() + "\n",
          "utf8",
        );

        const qualityReport = runQualityGate({
          platform: params.platform,
          contentType,
          ...(params.title !== undefined ? { title: params.title } : {}),
          body: params.body,
          ...(params.summary !== undefined ? { summary: params.summary } : {}),
          ...(params.tags !== undefined ? { tags: params.tags } : {}),
          ...(params.mediaPaths !== undefined ? { mediaPaths: params.mediaPaths } : {}),
          renderedHtmlPath: params.renderedHtmlPath ?? null,
        });

        const existing = params.draftId && database.getDraft(params.draftId);
        if (existing && (existing.personaId !== activePersona.id || existing.platform !== params.platform)) {
          return textResult("稿件账号或平台不匹配。", true);
        }
        const draft = existing
          ? database.updateDraft(existing.id, {
            projectSlug: slug,
            contentType,
            title: params.title ?? "",
            body: params.body,
            summary: params.summary ?? "",
            tags: params.tags ?? [],
            mediaPaths: params.mediaPaths ?? [],
            renderedHtmlPath: params.renderedHtmlPath ?? null,
            theme: params.theme ?? null,
            outputDir,
            qualityReport,
            status: "ready_for_approval",
          })!
          : database.createDraft({
            personaId: activePersona.id,
            projectSlug: slug,
            platform: params.platform,
            contentType,
            title: params.title ?? "",
            body: params.body,
            summary: params.summary ?? "",
            tags: params.tags ?? [],
            mediaPaths: params.mediaPaths ?? [],
            renderedHtmlPath: params.renderedHtmlPath ?? null,
            theme: params.theme ?? null,
            outputDir,
            qualityReport,
            status: "ready_for_approval",
          });

        return textResult(JSON.stringify({
          saved: true,
          draftId: draft.id,
          platform: draft.platform,
          status: draft.status,
          outputDir,
          qualityPassed: qualityReport.passed,
          issues: qualityReport.issues,
          nextStep: "草稿已提交到「草稿与发布台」，请提醒用户在界面预览并人工点击确认发布。",
        }, null, 2));
      },
    },
    {
      name: "list_drafts",
      label: "List drafts",
      description: "查看当前账号组的草稿与已发布记录。",
      parameters: Type.Object({
        platform: Type.Optional(platformSchema),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
      }),
      async execute(_id, rawParams) {
        const params = rawParams as { platform?: PlatformId; limit?: number };
        const drafts = database.listDrafts({
          personaId: activePersona.id,
          ...(params.platform ? { platform: params.platform } : {}),
          limit: params.limit ?? 20,
        });
        return textResult(JSON.stringify({
          drafts: drafts.map((d) => ({
            id: d.id,
            projectSlug: d.projectSlug,
            platform: d.platform,
            contentType: d.contentType,
            title: d.title,
            status: d.status,
            qualityPassed: d.qualityReport?.passed ?? null,
            publishedUrl: d.publishedUrl,
            updatedAt: d.updatedAt,
          })),
        }, null, 2));
      },
    },
    {
      name: "get_draft",
      label: "Get draft detail",
      description: "按 draftId 读取草稿完整正文、配图路径、质检报告与发布回执。",
      parameters: Type.Object({ draftId: Type.String({ minLength: 4 }) }),
      async execute(_id, rawParams) {
        const params = rawParams as { draftId: string };
        const draft = database.getDraft(params.draftId);
        if (!draft || draft.personaId !== activePersona.id) return textResult("未找到指定草稿。", true);
        return textResult(JSON.stringify(draft, null, 2));
      },
    },
    {
      name: "list_platform_status",
      label: "List platform status",
      description: "查看当前账号组在 X、微信公众号、小红书三个平台的连接模式与登录状态。",
      parameters: Type.Object({}),
      async execute() {
        const bindings = database.listPlatformBindings(activePersona.id);
        return textResult(JSON.stringify({ persona: activePersona.name, bindings }, null, 2));
      },
    },
    {
      name: "get_account_metrics",
      label: "Get account metrics",
      description: "读取当前账号组最近同步的三平台粉丝、发帖、阅读/互动数据快照。",
      parameters: Type.Object({}),
      async execute() {
        const metrics = database.listLatestMetrics(activePersona.id);
        return textResult(JSON.stringify({ persona: activePersona.name, metrics }, null, 2));
      },
    },
  ];
}
