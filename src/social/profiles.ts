import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { accountsDirectory } from "../project-paths.js";
import type { PersonaRecord, SwiftPostDatabase } from "../storage/database.js";

export const PROFILE_DIMENSIONS = [
  "identity",
  "style",
  "audience",
  "platforms",
  "preferences",
  "memory",
] as const;

export type ProfileDimension = typeof PROFILE_DIMENSIONS[number];

export const PROFILE_DIMENSION_LABELS: Record<ProfileDimension, string> = {
  identity: "身份定位",
  style: "内容风格",
  audience: "目标受众",
  platforms: "三平台形态",
  preferences: "偏好与红线",
  memory: "复盘沉淀",
};

const TEMPLATES: Record<ProfileDimension, (name: string) => string> = {
  identity: (name) => `# 身份定位 · ${name}\n\n## 我是谁\n\n<!-- 一句话描述这个账号组的核心定位 -->\n\n## 差异化\n\n<!-- 跟同类账号相比，我的独特视角或背景是什么 -->\n\n## 内容方向\n\n<!-- 持续输出的核心主题 -->\n`,
  style: () => `# 内容风格\n\n## 语气\n\n<!-- 专业克制 / 犀利观点 / 亲切分享 / 极简直接 -->\n\n## 开头结构\n\n<!-- 结论先行 / 反常识问题 / 真实数据 / 踩坑故事 -->\n\n## 视觉与排版风格\n\n<!-- 极简科技感 / 杂志卡片风 / 手账感 -->\n\n## 标志性元素\n\n<!-- 固定栏目名、口头禅、结尾互动方式 -->\n`,
  audience: () => `# 目标受众\n\n## 核心人群\n\n<!-- 行业、角色、关注阶段 -->\n\n## 高频痛点\n\n<!-- 他们在什么场景下会搜到或收藏我的内容 -->\n\n## 互动触发点\n\n<!-- 什么内容容易引发转发、收藏或评论讨论 -->\n`,
  platforms: () => `# 平台运营形态\n\n## X（Twitter）\n\n<!-- @handle / 主发语言（中/英）/ 单帖、Thread 或 X Article 定位 -->\n\n## 微信公众号\n\n<!-- 公众号名称 / 栏目定位 / 默认主题（如 refined-blue） / 更新频率 -->\n\n## 小红书\n\n<!-- 账号名 / 3:4 卡片视觉风格 / 常用话题方向 -->\n`,
  preferences: () => `# 偏好与红线\n\n## 坚持的原则\n\n- 讲实操、讲证据，不写空话套话\n\n## 明确不做的\n\n- 不蹭无关联低质热搜\n- 不做情绪宣泄式标题党\n\n## 合规底线\n\n- 不承诺收益或医疗/金融效果\n- 小红书绝不写站外导流违禁词（如“加微信”“私信领资料”）\n`,
  memory: () => `# 经验沉淀\n\n<!-- 仅记录真正可复用的洞察与已验证偏好，不写流水账 -->\n\n## 高表现内容规律\n\n## 踩过的坑\n\n## 用户显式偏好\n`,
};

export function sanitizePersonaSlug(input: string): string {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return normalized || "account";
}

export function personaDirectory(slug: string, baseDir = accountsDirectory): string {
  return path.join(baseDir, sanitizePersonaSlug(slug));
}

export async function ensurePersonaProfileFiles(
  slug: string,
  name: string,
  baseDir = accountsDirectory,
): Promise<string> {
  const dir = personaDirectory(slug, baseDir);
  await mkdir(dir, { recursive: true });
  for (const dimension of PROFILE_DIMENSIONS) {
    const file = path.join(dir, `${dimension}.md`);
    if (!existsSync(file)) {
      await writeFile(file, TEMPLATES[dimension](name), "utf8");
    }
  }
  return dir;
}

export async function ensureStarterPersona(
  database: SwiftPostDatabase,
  baseDir = accountsDirectory,
): Promise<PersonaRecord> {
  const existing = database.getDefaultPersona();
  if (existing) {
    await ensurePersonaProfileFiles(existing.slug, existing.name, baseDir);
    return existing;
  }
  const created = database.createPersona({
    slug: "main",
    name: "主账号组",
    description: "默认多平台运营人设（可自由修改或新增独立账号组）",
    isDefault: true,
  });
  await ensurePersonaProfileFiles(created.slug, created.name, baseDir);
  return created;
}

export async function readPersonaProfile(
  slug: string,
  name = slug,
  baseDir = accountsDirectory,
): Promise<Record<ProfileDimension, string>> {
  const dir = await ensurePersonaProfileFiles(slug, name, baseDir);
  const result = {} as Record<ProfileDimension, string>;
  for (const dimension of PROFILE_DIMENSIONS) {
    result[dimension] = await readFile(path.join(dir, `${dimension}.md`), "utf8");
  }
  return result;
}

export async function writePersonaDimension(
  slug: string,
  dimension: ProfileDimension,
  content: string,
  name = slug,
  baseDir = accountsDirectory,
): Promise<void> {
  const dir = await ensurePersonaProfileFiles(slug, name, baseDir);
  await writeFile(path.join(dir, `${dimension}.md`), content, "utf8");
}

export async function appendPersonaMemory(
  slug: string,
  entry: string,
  section: "高表现内容规律" | "踩过的坑" | "用户显式偏好" = "用户显式偏好",
  name = slug,
  baseDir = accountsDirectory,
): Promise<string> {
  const dir = await ensurePersonaProfileFiles(slug, name, baseDir);
  const file = path.join(dir, "memory.md");
  const current = await readFile(file, "utf8");
  const stamp = new Date().toISOString().slice(0, 10);
  const line = `- [${stamp}] ${entry.trim()}`;
  const heading = `## ${section}`;
  const next = current.includes(heading)
    ? current.replace(heading, `${heading}\n\n${line}`)
    : `${current.trimEnd()}\n\n${heading}\n\n${line}\n`;
  await writeFile(file, next, "utf8");
  return next;
}

export function formatPersonaProfilePrompt(
  persona: PersonaRecord,
  profile: Record<ProfileDimension, string>,
): string {
  return [
    `# 当前账号组：${persona.name}（slug: ${persona.slug}）`,
    ...PROFILE_DIMENSIONS.map((dim) => `<!-- ${dim}.md -->\n${profile[dim].trim()}`),
  ].join("\n\n");
}
