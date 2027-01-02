import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CreationSession } from "../social/creation.js";
import { databasePath } from "../project-paths.js";

export type PlatformId = "x" | "wechat_oa" | "xiaohongshu";
export type BindingMode = "cursor_cli" | "browser_session" | "wechat_mcp" | "xhs_mcp";
export type DraftStatus = "draft" | "ready_for_approval" | "publishing" | "published" | "failed";
export type DraftContentType = "post" | "thread" | "article" | "wechat_article" | "xhs_note";
export type McpTransportType = "http" | "stdio";

export interface PersonaRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformBindingRecord {
  id: string;
  personaId: string;
  platform: PlatformId;
  mode: BindingMode;
  handle: string;
  displayName: string;
  authStatus: "disconnected" | "connected" | "expired" | "error";
  config: Record<string, unknown>;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QualityCheckIssue {
  severity: "blocker" | "warning" | "info";
  code: string;
  message: string;
}

export interface QualityReport {
  passed: boolean;
  platform: PlatformId;
  checkedAt: string;
  metrics: Record<string, number | string | boolean>;
  issues: QualityCheckIssue[];
}

export interface DraftRecord {
  id: string;
  personaId: string;
  projectSlug: string;
  platform: PlatformId;
  contentType: DraftContentType;
  title: string;
  body: string;
  summary: string;
  tags: string[];
  mediaPaths: string[];
  renderedHtmlPath: string | null;
  theme: string | null;
  outputDir: string | null;
  qualityReport: QualityReport | null;
  status: DraftStatus;
  publishedUrl: string | null;
  platformReceipt: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface PublishLogRecord {
  id: string;
  draftId: string;
  personaId: string;
  platform: PlatformId;
  mode: string;
  status: "succeeded" | "failed" | "dry_run";
  receipt: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface AccountMetricsRecord {
  id: string;
  personaId: string;
  platform: PlatformId;
  followers: number | null;
  following: number | null;
  postsCount: number | null;
  readsOrLikes: number | null;
  payload: Record<string, unknown>;
  fetchedAt: string;
}

export interface ChatCompactionState {
  summary: string;
  tokensBefore: number;
  firstKeptIndex: number;
  contextWindow?: number;
}

export interface ChatRecord {
  id: string;
  personaId: string;
  title: string;
  status: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredChat extends ChatRecord {
  creation: CreationSession | null;
  messages: unknown[];
  compaction: ChatCompactionState | undefined;
}

export interface ChatVersion {
  id: string;
  turn: number;
  createdAt: string;
}

export interface McpToolRecord {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: McpTransportType;
  endpoint: string;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  readOnly: boolean;
  bearerToken: string | null;
  authQueryParam: string | null;
  description: string;
  system: boolean;
  tools: McpToolRecord[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export class SwinggDatabase {
  private readonly db: DatabaseSync;

  constructor(filename = databasePath) {
    if (filename !== ":memory:") {
      mkdirSync(path.dirname(filename), { recursive: true });
    }
    this.db = new DatabaseSync(filename);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
    this.db.exec("CREATE TABLE IF NOT EXISTS newsrooms(persona_id TEXT PRIMARY KEY REFERENCES personas(id) ON DELETE CASCADE, body TEXT NOT NULL)");
    this.db.prepare("UPDATE platform_bindings SET mode = ?, auth_status = ?, last_error = NULL WHERE platform = ? AND mode <> ?")
      .run("wechat_mcp", "disconnected", "wechat_oa", "wechat_mcp");
    this.db.prepare("DELETE FROM mcp_servers WHERE id = ? AND system = 1").run("x-official-mcp");
    this.db.prepare("UPDATE platform_bindings SET mode = ?, auth_status = ? WHERE platform = ? AND mode <> ?")
      .run("cursor_cli", "disconnected", "x", "cursor_cli");
  }

  newsroom(id: string) {
    return this.db.prepare("SELECT body FROM newsrooms WHERE persona_id=?").get(id)?.body as string | undefined;
  }

  saveNewsroom(id: string, data: unknown) {
    this.db.prepare("INSERT OR REPLACE INTO newsrooms VALUES(?,?)").run(id, JSON.stringify(data));
  }

  inTransaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS personas (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_bindings (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        mode TEXT NOT NULL,
        handle TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL DEFAULT '',
        auth_status TEXT NOT NULL DEFAULT 'disconnected',
        config_json TEXT NOT NULL DEFAULT '{}',
        last_verified_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(persona_id, platform)
      );

      CREATE TABLE IF NOT EXISTS drafts (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
        project_slug TEXT NOT NULL,
        platform TEXT NOT NULL,
        content_type TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        media_paths_json TEXT NOT NULL DEFAULT '[]',
        rendered_html_path TEXT,
        theme TEXT,
        output_dir TEXT,
        quality_report_json TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        published_url TEXT,
        platform_receipt_json TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        published_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_drafts_persona_updated ON drafts(persona_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS publish_logs (
        id TEXT PRIMARY KEY,
        draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
        persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        receipt_json TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS account_metrics (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        followers INTEGER,
        following INTEGER,
        posts_count INTEGER,
        reads_or_likes INTEGER,
        payload_json TEXT NOT NULL DEFAULT '{}',
        fetched_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_metrics_persona_platform ON account_metrics(persona_id, platform, fetched_at DESC);

      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        error TEXT,
        messages_json TEXT NOT NULL DEFAULT '[]',
        compaction_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_versions (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        turn INTEGER NOT NULL,
        messages_json TEXT NOT NULL,
        creation_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_versions_chat ON chat_versions(chat_id, created_at);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL DEFAULT 'http',
        endpoint TEXT NOT NULL DEFAULT '',
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 0,
        read_only INTEGER NOT NULL DEFAULT 1,
        bearer_token TEXT,
        auth_query_param TEXT,
        description TEXT NOT NULL DEFAULT '',
        system INTEGER NOT NULL DEFAULT 0,
        tools_json TEXT NOT NULL DEFAULT '[]',
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    this.db.prepare(`
      UPDATE platform_bindings
      SET mode = 'xhs_mcp', auth_status = 'disconnected', handle = '', display_name = '',
          last_verified_at = NULL, last_error = NULL
      WHERE platform = 'xiaohongshu' AND mode = 'browser_session'
    `).run();

    if (!this.db.prepare("PRAGMA table_info(chat_sessions)").all().some(column => column.name === "creation_json")) {
      this.db.exec("ALTER TABLE chat_sessions ADD COLUMN creation_json TEXT;");
    }

    // Recover interrupted generating chats on restart
    this.db
      .prepare("UPDATE chat_sessions SET status = 'interrupted', error = '服务重启导致上次回答中断，可以继续对话。' WHERE status = 'running'")
      .run();
  }

  // ---------------- Personas ----------------

  listPersonas(): PersonaRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM personas ORDER BY is_default DESC, created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToPersona);
  }

  getPersona(idOrSlug: string): PersonaRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM personas WHERE id = ? OR slug = ? LIMIT 1")
      .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined;
    return row ? rowToPersona(row) : undefined;
  }

  getDefaultPersona(): PersonaRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM personas ORDER BY is_default DESC, created_at ASC LIMIT 1")
      .get() as Record<string, unknown> | undefined;
    return row ? rowToPersona(row) : undefined;
  }

  createPersona(input: { slug: string; name: string; description?: string; isDefault?: boolean }): PersonaRecord {
    const now = new Date().toISOString();
    const id = randomUUID();
    const isDefault = input.isDefault ? 1 : (this.listPersonas().length === 0 ? 1 : 0);
    if (isDefault === 1) {
      this.db.prepare("UPDATE personas SET is_default = 0").run();
    }
    this.db
      .prepare("INSERT INTO personas (id, slug, name, description, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.slug, input.name, input.description ?? "", isDefault, now, now);

    // Seed default platform bindings for this persona
    const defaultModes: Array<[PlatformId, BindingMode]> = [
      ["x", "cursor_cli"],
      ["wechat_oa", "wechat_mcp"],
      ["xiaohongshu", "xhs_mcp"],
    ];
    for (const [platform, mode] of defaultModes) {
      this.upsertPlatformBinding({ personaId: id, platform, mode });
    }
    return this.getPersona(id)!;
  }

  updatePersona(id: string, patch: { name?: string; description?: string; isDefault?: boolean }): PersonaRecord | undefined {
    const current = this.getPersona(id);
    if (!current) return undefined;
    const now = new Date().toISOString();
    if (patch.isDefault) {
      this.db.prepare("UPDATE personas SET is_default = 0").run();
    }
    this.db
      .prepare("UPDATE personas SET name = ?, description = ?, is_default = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.name ?? current.name,
        patch.description ?? current.description,
        patch.isDefault === undefined ? (current.isDefault ? 1 : 0) : (patch.isDefault ? 1 : 0),
        now,
        id,
      );
    return this.getPersona(id);
  }

  deletePersona(id: string): boolean {
    const res = this.db.prepare("DELETE FROM personas WHERE id = ?").run(id);
    if (res.changes > 0) {
      const remaining = this.listPersonas();
      if (remaining.length > 0 && !remaining.some((item) => item.isDefault)) {
        this.db.prepare("UPDATE personas SET is_default = 1 WHERE id = ?").run(remaining[0]!.id);
      }
    }
    return res.changes > 0;
  }

  // ---------------- Platform Bindings ----------------

  listPlatformBindings(personaId: string): PlatformBindingRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM platform_bindings WHERE persona_id = ? ORDER BY platform ASC")
      .all(personaId) as Array<Record<string, unknown>>;
    return rows.map(rowToBinding);
  }

  getPlatformBinding(personaId: string, platform: PlatformId): PlatformBindingRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM platform_bindings WHERE persona_id = ? AND platform = ? LIMIT 1")
      .get(personaId, platform) as Record<string, unknown> | undefined;
    return row ? rowToBinding(row) : undefined;
  }

  upsertPlatformBinding(input: {
    personaId: string;
    platform: PlatformId;
    mode?: BindingMode;
    handle?: string;
    displayName?: string;
    authStatus?: PlatformBindingRecord["authStatus"];
    config?: Record<string, unknown>;
    lastVerifiedAt?: string | null;
    lastError?: string | null;
  }): PlatformBindingRecord {
    const now = new Date().toISOString();
    const existing = this.getPlatformBinding(input.personaId, input.platform);
    if (!existing) {
      const id = randomUUID();
      const defaultMode: BindingMode = input.platform === "x" ? "cursor_cli" : input.platform === "wechat_oa" ? "wechat_mcp" : "xhs_mcp";
      this.db
        .prepare(`
          INSERT INTO platform_bindings (
            id, persona_id, platform, mode, handle, display_name, auth_status,
            config_json, last_verified_at, last_error, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          input.personaId,
          input.platform,
          input.mode ?? defaultMode,
          input.handle ?? "",
          input.displayName ?? "",
          input.authStatus ?? "disconnected",
          JSON.stringify(input.config ?? {}),
          input.lastVerifiedAt ?? null,
          input.lastError ?? null,
          now,
          now,
        );
      return this.getPlatformBinding(input.personaId, input.platform)!;
    }

    const mergedConfig = input.config ? { ...existing.config, ...input.config } : existing.config;
    this.db
      .prepare(`
        UPDATE platform_bindings
        SET mode = ?, handle = ?, display_name = ?, auth_status = ?, config_json = ?,
            last_verified_at = ?, last_error = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        input.mode ?? existing.mode,
        input.handle ?? existing.handle,
        input.displayName ?? existing.displayName,
        input.authStatus ?? existing.authStatus,
        JSON.stringify(mergedConfig),
        input.lastVerifiedAt === undefined ? existing.lastVerifiedAt : input.lastVerifiedAt,
        input.lastError === undefined ? existing.lastError : input.lastError,
        now,
        existing.id,
      );
    return this.getPlatformBinding(input.personaId, input.platform)!;
  }

  // ---------------- Drafts ----------------

  listDrafts(filter: { personaId?: string; platform?: PlatformId; status?: DraftStatus; limit?: number } = {}): DraftRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.personaId) {
      clauses.push("persona_id = ?");
      params.push(filter.personaId);
    }
    if (filter.platform) {
      clauses.push("platform = ?");
      params.push(filter.platform);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM drafts ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToDraft);
  }

  getDraft(id: string): DraftRecord | undefined {
    const row = this.db.prepare("SELECT * FROM drafts WHERE id = ? LIMIT 1").get(id) as Record<string, unknown> | undefined;
    return row ? rowToDraft(row) : undefined;
  }

  createDraft(input: {
    id?: string;
    personaId: string;
    projectSlug: string;
    platform: PlatformId;
    contentType: DraftContentType;
    title?: string;
    body: string;
    summary?: string;
    tags?: string[];
    mediaPaths?: string[];
    renderedHtmlPath?: string | null;
    theme?: string | null;
    outputDir?: string | null;
    qualityReport?: QualityReport | null;
    status?: DraftStatus;
  }): DraftRecord {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    this.db
      .prepare(`
        INSERT INTO drafts (
          id, persona_id, project_slug, platform, content_type, title, body, summary,
          tags_json, media_paths_json, rendered_html_path, theme, output_dir, quality_report_json,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.personaId,
        input.projectSlug,
        input.platform,
        input.contentType,
        input.title ?? "",
        input.body,
        input.summary ?? "",
        JSON.stringify(input.tags ?? []),
        JSON.stringify(input.mediaPaths ?? []),
        input.renderedHtmlPath ?? null,
        input.theme ?? null,
        input.outputDir ?? null,
        input.qualityReport ? JSON.stringify(input.qualityReport) : null,
        input.status ?? "ready_for_approval",
        now,
        now,
      );
    return this.getDraft(id)!;
  }

  updateDraft(
    id: string,
    patch: Partial<{
      projectSlug: string;
      contentType: DraftContentType;
      title: string;
      body: string;
      summary: string;
      tags: string[];
      mediaPaths: string[];
      renderedHtmlPath: string | null;
      theme: string | null;
      outputDir: string | null;
      qualityReport: QualityReport | null;
      status: DraftStatus;
      publishedUrl: string | null;
      platformReceipt: Record<string, unknown> | null;
      errorMessage: string | null;
      publishedAt: string | null;
    }>,
  ): DraftRecord | undefined {
    const current = this.getDraft(id);
    if (!current) return undefined;
    const now = new Date().toISOString();
    if (current.platform === "x" && (current.status === "publishing" || current.status === "published" || current.platformReceipt?.uncertain)
        && !(current.status === "publishing" && (patch.status === "failed" || patch.status === "published"))) {
      throw new Error("稿件已有发布记录，无法覆盖。");
    }
    this.db
      .prepare(`
        UPDATE drafts
        SET project_slug = ?, content_type = ?, title = ?, body = ?, summary = ?,
            tags_json = ?, media_paths_json = ?, rendered_html_path = ?, theme = ?, output_dir = ?,
            quality_report_json = ?, status = ?, published_url = ?, platform_receipt_json = ?,
            error_message = ?, published_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.projectSlug ?? current.projectSlug,
        patch.contentType ?? current.contentType,
        patch.title ?? current.title,
        patch.body ?? current.body,
        patch.summary ?? current.summary,
        JSON.stringify(patch.tags ?? current.tags),
        JSON.stringify(patch.mediaPaths ?? current.mediaPaths),
        patch.renderedHtmlPath === undefined ? current.renderedHtmlPath : patch.renderedHtmlPath,
        patch.theme === undefined ? current.theme : patch.theme,
        patch.outputDir === undefined ? current.outputDir : patch.outputDir,
        patch.qualityReport === undefined
          ? (current.qualityReport ? JSON.stringify(current.qualityReport) : null)
          : (patch.qualityReport ? JSON.stringify(patch.qualityReport) : null),
        patch.status ?? current.status,
        patch.publishedUrl === undefined ? current.publishedUrl : patch.publishedUrl,
        patch.platformReceipt === undefined
          ? (current.platformReceipt ? JSON.stringify(current.platformReceipt) : null)
          : (patch.platformReceipt ? JSON.stringify(patch.platformReceipt) : null),
        patch.errorMessage === undefined ? current.errorMessage : patch.errorMessage,
        patch.publishedAt === undefined ? current.publishedAt : patch.publishedAt,
        now,
        id,
      );
    return this.getDraft(id);
  }

  deleteDraft(id: string): boolean {
    return this.db.prepare("DELETE FROM drafts WHERE id = ?").run(id).changes > 0;
  }

  // ---------------- Publish Logs ----------------

  insertPublishLog(input: {
    draftId: string;
    personaId: string;
    platform: PlatformId;
    mode: string;
    status: PublishLogRecord["status"];
    receipt?: Record<string, unknown> | null;
    errorMessage?: string | null;
  }): PublishLogRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO publish_logs (id, draft_id, persona_id, platform, mode, status, receipt_json, error_message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.draftId,
        input.personaId,
        input.platform,
        input.mode,
        input.status,
        input.receipt ? JSON.stringify(input.receipt) : null,
        input.errorMessage ?? null,
        now,
      );
    return {
      id,
      draftId: input.draftId,
      personaId: input.personaId,
      platform: input.platform,
      mode: input.mode,
      status: input.status,
      receipt: input.receipt ?? null,
      errorMessage: input.errorMessage ?? null,
      createdAt: now,
    };
  }

  listPublishLogs(draftId?: string, limit = 30): PublishLogRecord[] {
    const rows = draftId
      ? (this.db.prepare("SELECT * FROM publish_logs WHERE draft_id = ? ORDER BY created_at DESC LIMIT ?").all(draftId, limit) as Array<Record<string, unknown>>)
      : (this.db.prepare("SELECT * FROM publish_logs ORDER BY created_at DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>);
    return rows.map((row) => ({
      id: String(row.id),
      draftId: String(row.draft_id),
      personaId: String(row.persona_id),
      platform: row.platform as PlatformId,
      mode: String(row.mode),
      status: row.status as PublishLogRecord["status"],
      receipt: parseJsonObject(row.receipt_json),
      errorMessage: row.error_message == null ? null : String(row.error_message),
      createdAt: String(row.created_at),
    }));
  }

  // ---------------- Metrics ----------------

  insertAccountMetrics(input: {
    personaId: string;
    platform: PlatformId;
    followers?: number | null;
    following?: number | null;
    postsCount?: number | null;
    readsOrLikes?: number | null;
    payload: Record<string, unknown>;
  }): AccountMetricsRecord {
    const id = randomUUID();
    const fetchedAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO account_metrics (id, persona_id, platform, followers, following, posts_count, reads_or_likes, payload_json, fetched_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.personaId,
        input.platform,
        input.followers ?? null,
        input.following ?? null,
        input.postsCount ?? null,
        input.readsOrLikes ?? null,
        JSON.stringify(input.payload),
        fetchedAt,
      );
    return {
      id,
      personaId: input.personaId,
      platform: input.platform,
      followers: input.followers ?? null,
      following: input.following ?? null,
      postsCount: input.postsCount ?? null,
      readsOrLikes: input.readsOrLikes ?? null,
      payload: input.payload,
      fetchedAt,
    };
  }

  listLatestMetrics(personaId: string): AccountMetricsRecord[] {
    const platforms: PlatformId[] = ["x", "wechat_oa", "xiaohongshu"];
    const result: AccountMetricsRecord[] = [];
    for (const platform of platforms) {
      const row = this.db
        .prepare("SELECT * FROM account_metrics WHERE persona_id = ? AND platform = ? ORDER BY fetched_at DESC LIMIT 1")
        .get(personaId, platform) as Record<string, unknown> | undefined;
      if (row) {
        result.push({
          id: String(row.id),
          personaId: String(row.persona_id),
          platform: row.platform as PlatformId,
          followers: row.followers == null ? null : Number(row.followers),
          following: row.following == null ? null : Number(row.following),
          postsCount: row.posts_count == null ? null : Number(row.posts_count),
          readsOrLikes: row.reads_or_likes == null ? null : Number(row.reads_or_likes),
          payload: parseJsonObject(row.payload_json) ?? {},
          fetchedAt: String(row.fetched_at),
        });
      }
    }
    return result;
  }

  // ---------------- Chats ----------------

  listChats(personaId?: string, limit = 50): ChatRecord[] {
    const rows = personaId
      ? (this.db.prepare("SELECT id, persona_id, title, status, error, created_at, updated_at FROM chat_sessions WHERE persona_id = ? ORDER BY updated_at DESC LIMIT ?").all(personaId, limit) as Array<Record<string, unknown>>)
      : (this.db.prepare("SELECT id, persona_id, title, status, error, created_at, updated_at FROM chat_sessions ORDER BY updated_at DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>);
    return rows.map(rowToChat);
  }

  createChat(personaId: string, title = "新创作会话", creation?: CreationSession): StoredChat {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO chat_sessions (id, persona_id, title, status, error, messages_json, compaction_json, creation_json, created_at, updated_at) VALUES (?, ?, ?, 'idle', NULL, '[]', NULL, ?, ?, ?)")
      .run(id, personaId, title, creation ? JSON.stringify(creation) : null, now, now);
    return this.getChat(id)!;
  }

  getChat(id: string): StoredChat | undefined {
    const row = this.db.prepare("SELECT * FROM chat_sessions WHERE id = ? LIMIT 1").get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const base = rowToChat(row);
    const messages = parseJsonArray(row.messages_json);
    const compaction = parseJsonObject(row.compaction_json) as ChatCompactionState | null;
    return { ...base, messages, compaction: compaction ?? undefined, creation: parseJsonObject(row.creation_json) as CreationSession | null };
  }

  findLeadChat(personaId: string, storyId: string, url: string): StoredChat | undefined {
    const row = this.db.prepare(`SELECT id FROM chat_sessions
      WHERE persona_id = ? AND json_extract(creation_json, '$.story.id') = ?
        AND json_extract(creation_json, '$.story.url') = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(personaId, storyId, url);
    return row ? this.getChat(String(row.id)) : undefined;
  }

  archiveChatVersion(chat: StoredChat, turn: number): void {
    this.db.prepare(`INSERT INTO chat_versions (id, chat_id, turn, messages_json, creation_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(randomUUID(), chat.id, turn, JSON.stringify(chat.messages.slice(turn)),
        chat.creation ? JSON.stringify(chat.creation) : null, new Date().toISOString());
  }

  listChatVersions(chatId: string): ChatVersion[] {
    return this.db.prepare(`SELECT id, turn, created_at AS createdAt FROM chat_versions
      WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC`).all(chatId) as unknown as ChatVersion[];
  }

  getChatVersion(chatId: string, id: string) {
    const row = this.db.prepare(`SELECT turn, messages_json, creation_json FROM chat_versions
      WHERE chat_id = ? AND id = ?`).get(chatId, id);
    return row && {
      turn: Number(row.turn),
      messages: parseJsonArray(row.messages_json),
      creation: parseJsonObject(row.creation_json) as CreationSession | null,
    };
  }

  saveChatCreation(id: string, creation: CreationSession): void {
    this.db.prepare("UPDATE chat_sessions SET creation_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(creation), new Date().toISOString(), id);
  }

  getAppSetting<T>(key: string): T | undefined {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key);
    return row ? JSON.parse(String(row.value)) as T : undefined;
  }

  setAppSetting(key: string, value: unknown): void {
    this.db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
  }

  saveChatState(id: string, patch: { title?: string; status?: string; error?: string | null; messages?: unknown[] }): void {
    const current = this.getChat(id);
    if (!current) return;
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE chat_sessions SET title = ?, status = ?, error = ?, messages_json = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.title ?? current.title,
        patch.status ?? current.status,
        patch.error === undefined ? current.error : patch.error,
        JSON.stringify(patch.messages ?? current.messages),
        now,
        id,
      );
  }

  setChatCompaction(id: string, checkpoint: ChatCompactionState | undefined): void {
    this.db
      .prepare("UPDATE chat_sessions SET compaction_json = ?, updated_at = ? WHERE id = ?")
      .run(checkpoint ? JSON.stringify(checkpoint) : null, new Date().toISOString(), id);
  }

  deleteChat(id: string): boolean {
    return this.db.prepare("DELETE FROM chat_sessions WHERE id = ?").run(id).changes > 0;
  }

  // ---------------- MCP Servers ----------------

  listMcpServers(): McpServerRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM mcp_servers ORDER BY system DESC, created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToMcpServer);
  }

  getMcpServer(id: string): McpServerRecord | undefined {
    const row = this.db.prepare("SELECT * FROM mcp_servers WHERE id = ? LIMIT 1").get(id) as Record<string, unknown> | undefined;
    return row ? rowToMcpServer(row) : undefined;
  }

  insertMcpServer(input: {
    id?: string;
    name: string;
    transport: McpTransportType;
    endpoint?: string;
    command?: string | null;
    args?: string[];
    env?: Record<string, string>;
    enabled?: boolean;
    readOnly?: boolean;
    bearerToken?: string | null;
    authQueryParam?: string | null;
    description?: string;
  }): McpServerRecord {
    const id = input.id ?? `mcp-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO mcp_servers (
          id, name, transport, endpoint, command, args_json, env_json,
          enabled, read_only, bearer_token, auth_query_param, description, system, tools_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?, ?)
      `)
      .run(
        id,
        input.name,
        input.transport,
        input.endpoint ?? "",
        input.command ?? null,
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.env ?? {}),
        input.enabled === false ? 0 : 1,
        input.readOnly === false ? 0 : 1,
        input.bearerToken ?? null,
        input.authQueryParam ?? null,
        input.description ?? "",
        now,
        now,
      );
    return this.getMcpServer(id)!;
  }

  updateMcpServer(
    id: string,
    patch: Partial<{
      name: string;
      transport: McpTransportType;
      endpoint: string;
      command: string | null;
      args: string[];
      env: Record<string, string>;
      enabled: boolean;
      readOnly: boolean;
      bearerToken: string | null;
      authQueryParam: string | null;
      description: string;
      tools: McpToolRecord[];
      lastError: string | null;
    }>,
  ): McpServerRecord | undefined {
    const current = this.getMcpServer(id);
    if (!current) return undefined;
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE mcp_servers
        SET name = ?, transport = ?, endpoint = ?, command = ?, args_json = ?, env_json = ?,
            enabled = ?, read_only = ?, bearer_token = ?, auth_query_param = ?, description = ?,
            tools_json = ?, last_error = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.name ?? current.name,
        patch.transport ?? current.transport,
        patch.endpoint ?? current.endpoint,
        patch.command === undefined ? current.command : patch.command,
        JSON.stringify(patch.args ?? current.args),
        JSON.stringify(patch.env ?? current.env),
        patch.enabled === undefined ? (current.enabled ? 1 : 0) : (patch.enabled ? 1 : 0),
        patch.readOnly === undefined ? (current.readOnly ? 1 : 0) : (patch.readOnly ? 1 : 0),
        patch.bearerToken === undefined ? current.bearerToken : patch.bearerToken,
        patch.authQueryParam === undefined ? current.authQueryParam : patch.authQueryParam,
        patch.description ?? current.description,
        JSON.stringify(patch.tools ?? current.tools),
        patch.lastError === undefined ? current.lastError : patch.lastError,
        now,
        id,
      );
    return this.getMcpServer(id);
  }

  deleteMcpServer(id: string): boolean {
    return this.db.prepare("DELETE FROM mcp_servers WHERE id = ? AND system = 0").run(id).changes > 0;
  }
}

function rowToPersona(row: Record<string, unknown>): PersonaRecord {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description ?? ""),
    isDefault: Number(row.is_default) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToBinding(row: Record<string, unknown>): PlatformBindingRecord {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    platform: row.platform as PlatformId,
    mode: row.mode as BindingMode,
    handle: String(row.handle ?? ""),
    displayName: String(row.display_name ?? ""),
    authStatus: (row.auth_status as PlatformBindingRecord["authStatus"]) ?? "disconnected",
    config: parseJsonObject(row.config_json) ?? {},
    lastVerifiedAt: row.last_verified_at == null ? null : String(row.last_verified_at),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToDraft(row: Record<string, unknown>): DraftRecord {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    projectSlug: String(row.project_slug),
    platform: row.platform as PlatformId,
    contentType: row.content_type as DraftContentType,
    title: String(row.title ?? ""),
    body: String(row.body ?? ""),
    summary: String(row.summary ?? ""),
    tags: parseStringArray(row.tags_json),
    mediaPaths: parseStringArray(row.media_paths_json),
    renderedHtmlPath: row.rendered_html_path == null ? null : String(row.rendered_html_path),
    theme: row.theme == null ? null : String(row.theme),
    outputDir: row.output_dir == null ? null : String(row.output_dir),
    qualityReport: parseJsonObject(row.quality_report_json) as QualityReport | null,
    status: row.status as DraftStatus,
    publishedUrl: row.published_url == null ? null : String(row.published_url),
    platformReceipt: parseJsonObject(row.platform_receipt_json),
    errorMessage: row.error_message == null ? null : String(row.error_message),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    publishedAt: row.published_at == null ? null : String(row.published_at),
  };
}

function rowToChat(row: Record<string, unknown>): ChatRecord {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    title: String(row.title),
    status: String(row.status),
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToMcpServer(row: Record<string, unknown>): McpServerRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    transport: (row.transport as McpTransportType) ?? "http",
    endpoint: String(row.endpoint ?? ""),
    command: row.command == null ? null : String(row.command),
    args: parseStringArray(row.args_json),
    env: (parseJsonObject(row.env_json) as Record<string, string> | null) ?? {},
    enabled: Number(row.enabled) === 1,
    readOnly: Number(row.read_only) === 1,
    bearerToken: row.bearer_token == null ? null : String(row.bearer_token),
    authQueryParam: row.auth_query_param == null ? null : String(row.auth_query_param),
    description: String(row.description ?? ""),
    system: Number(row.system) === 1,
    tools: (parseJsonArray(row.tools_json) as McpToolRecord[]),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function parseJsonArray(raw: unknown): unknown[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseStringArray(raw: unknown): string[] {
  return parseJsonArray(raw).filter((item): item is string => typeof item === "string");
}
