import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { outputsDirectory } from "../project-paths.js";
import type { DraftRecord } from "../storage/database.js";
import { runPythonScript } from "./python-runner.js";
import { sendWechatMcpDraft } from "./wechat-mcp.js";

export async function renderWechatHtml(
  config: AppConfig,
  options: {
    markdown: string;
    projectSlug: string;
    theme?: string;
    title?: string;
    snapshot?: boolean;
  },
): Promise<{ htmlPath: string; relativeUrl: string; theme: string }> {
  const dir = path.join(outputsDirectory, options.projectSlug);
  await mkdir(dir, { recursive: true });
  const name = options.snapshot ? "wechat-preview-" + randomUUID() : "wechat-article";
  const mdPath = path.join(dir, name + ".md");
  const htmlPath = path.join(dir, name + ".html");
  const theme = options.theme?.trim() || "refined-blue";
  await writeFile(mdPath, options.markdown, "utf8");

  const run = await runPythonScript(config, "wechat_html.py", [mdPath, "--theme", theme, "--output", htmlPath], {
    timeoutMs: 30_000,
  });
  if (run.exitCode !== 0 || !existsSync(htmlPath)) {
    throw new Error(`公众号 HTML 转换失败：${run.stderr.trim() || run.stdout.trim()}`);
  }
  return {
    htmlPath,
    relativeUrl: `/api/outputs/${encodeURIComponent(options.projectSlug)}/${name}.html`,
    theme,
  };
}

export async function publishWechatDraft(
  config: AppConfig,
  draft: DraftRecord,
): Promise<{ url: string; receipt: Record<string, unknown> }> {
  const coverPath = draft.mediaPaths[0];
  if (!coverPath || !existsSync(coverPath)) {
    throw new Error("请在稿件中点击「选择封面图」，再送入公众号草稿箱。");
  }

  let htmlPath = draft.renderedHtmlPath;
  if (!htmlPath || !existsSync(htmlPath)) {
    const rendered = await renderWechatHtml(config, {
      markdown: draft.body,
      projectSlug: draft.projectSlug,
      ...(draft.theme ? { theme: draft.theme } : {}),
      title: draft.title,
    });
    htmlPath = rendered.htmlPath;
  }

  const receipt = await sendWechatMcpDraft(draft, await readFile(htmlPath, "utf8"), coverPath);
  return {
    url: "https://mp.weixin.qq.com/",
    receipt: { mode: "wechat_mcp_draft", ...receipt, htmlPath },
  };
}
