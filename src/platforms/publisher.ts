import { UncertainWrite } from "./x-tools.js";
import type { AppConfig } from "../config.js";
import { runQualityGate } from "../social/quality-gate.js";
import type { DraftRecord, SwiftPostDatabase } from "../storage/database.js";
import { WechatUncertainWrite } from "./wechat-mcp.js";
import { publishWechatDraft } from "./wechat-adapter.js";
import { publishXDraft } from "./x-adapter.js";
import { publishXhsDraft, XhsUncertainWrite } from "./xhs-adapter.js";

export interface PublishOutcome {
  draft: DraftRecord | null;
  url: string;
  receipt: Record<string, unknown>;
}

/**
 * 人工确认后的统一发布闸门：
 * 1. 强制重跑确定性质量检查，存在 blocker 一律阻断；
 * 2. 将状态置为 publishing 并写入 publish_logs 审计；
 * 3. 根据平台调用对应适配器并核对平台回执。
 */
export async function approveAndPublishDraft(
  config: AppConfig,
  database: SwiftPostDatabase,
  draftId: string,
  target?: { route: string; handle: string; revision: string },
): Promise<PublishOutcome> {
  const draft = database.getDraft(draftId);
  if (!draft) throw new Error("草稿不存在。");
  if (draft.status === "publishing") throw new Error("该草稿正在发布中，请勿重复提交。");

  if (draft.status === "published" || draft.platformReceipt?.uncertain)
    throw new Error("此稿已有发布记录，请先核对。");
  if (draft.platform === "x" && (!target || target.revision !== draft.updatedAt)) {
    throw new Error("稿件已变化，请重新检查。");
  }
  const persona = database.getPersona(draft.personaId);
  if (!persona) throw new Error("关联账号组不存在。");

  const report = runQualityGate({
    platform: draft.platform,
    contentType: draft.contentType,
    title: draft.title,
    body: draft.body,
    summary: draft.summary,
    tags: draft.tags,
    mediaPaths: draft.mediaPaths,
    renderedHtmlPath: draft.renderedHtmlPath,
  });
  database.updateDraft(draft.id, { qualityReport: report });

  if (!report.passed) {
    const blockers = report.issues
      .filter((i) => i.severity === "blocker")
      .map((i) => i.message)
      .join("；");
    throw new Error(`发布前质量检查未通过：${blockers}`);
  }

  database.updateDraft(draft.id, { status: "publishing", errorMessage: null });

  try {
    let result: { url: string; receipt: Record<string, unknown> };
    if (draft.platform === "x") {
      result = await publishXDraft(database, persona, draft, target!.route, target!.handle);
    } else if (draft.platform === "wechat_oa") {
      result = await publishWechatDraft(config, draft);
    } else {
      result = await publishXhsDraft(config, database, persona, draft);
    }

    const updated = database.updateDraft(draft.id, {
      status: "published",
      publishedUrl: result.url,
      platformReceipt: result.receipt,
      publishedAt: new Date().toISOString(),
      errorMessage: null,
    });
    if (updated) database.insertPublishLog({
      draftId: draft.id,
      personaId: persona.id,
      platform: draft.platform,
      mode: String(result.receipt.mode ?? draft.platform),
      status: "succeeded",
      receipt: result.receipt,
    });
    return { draft: updated ?? null, url: result.url, receipt: result.receipt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const updated = database.updateDraft(draft.id, {
      status: "failed",
      errorMessage: message,
      ...(error instanceof UncertainWrite
        ? { platformReceipt: { uncertain: true, ids: error.ids, mode: target?.route } }
        : error instanceof WechatUncertainWrite ? { platformReceipt: { uncertain: true, mode: "wechat_mcp_draft" } }
        : error instanceof XhsUncertainWrite ? { platformReceipt: { uncertain: true, mode: "xhs_mcp" } } : {}),
    });
    if (updated) database.insertPublishLog({
      draftId: draft.id,
      personaId: persona.id,
      platform: draft.platform,
      mode: target?.route || draft.platform,
      status: "failed",
      errorMessage: message,
    });
    throw new Error(message);
  }
}
