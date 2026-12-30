import type { DraftContentType, PlatformId, QualityCheckIssue, QualityReport } from "../storage/database.js";

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const EN_WORD_RE = /[A-Za-z]+(?:['-][A-Za-z]+)*/g;
const NUM_GROUP_RE = /\d+(?:[.,]\d+)*/g;
const URL_RE = /https?:\/\/[^\s]+/gi;

const XHS_RISKY_PHRASES = [
  "加微信",
  "加我微信",
  "加v",
  "加V",
  "私信领",
  "私信获取",
  "点击链接",
  "全网第一",
  "绝对有效",
  "100%有效",
  "包治",
  "稳赚不赔",
];

const AI_CLICHES = [
  "在当今快速发展的时代",
  "随着人工智能的普及",
  "总而言之",
  "综上所述",
  "值得注意的是",
  "让我们拭目以待",
  "生态闭环",
  "降本增效",
  "颠覆性革命",
];

export interface WordStats {
  cjkChars: number;
  enWords: number;
  numGroups: number;
  totalChars: number;
  noSpaceChars: number;
  socialCount: number;
}

export function countWords(text: string): WordStats {
  const cjkChars = (text.match(CJK_RE) ?? []).length;
  const enWords = (text.match(EN_WORD_RE) ?? []).length;
  const numGroups = (text.match(NUM_GROUP_RE) ?? []).length;
  const totalChars = text.length;
  const noSpaceChars = text.replace(/\s+/g, "").length;
  const stripped = text.replace(/[\s0-9A-Za-z\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, "");
  const socialCount = cjkChars + enWords + numGroups + stripped.length;
  return { cjkChars, enWords, numGroups, totalChars, noSpaceChars, socialCount };
}

/**
 * X（Twitter）官方加权字符计算：
 * - 任意 URL 固定计 23 字符
 * - CJK / 非 ASCII 宽字符计 2，ASCII 计 1
 */
export function xWeightedLength(text: string): number {
  const urls = text.match(URL_RE) ?? [];
  const withoutUrls = text.replace(URL_RE, "");
  let weight = urls.length * 23;
  for (const ch of withoutUrls) {
    const code = ch.codePointAt(0) ?? 0;
    weight += code > 0x10ff ? 2 : 1;
  }
  return weight;
}

/**
 * 小红书标题长度算法（与 xhs_publish.py / xiaohongshu-mcp 对齐）：
 * UTF-16 码元非 ASCII 计 2，ASCII 计 1，向上取整除 2（上限 20）。
 */
export function xhsTitleLength(title: string): number {
  let bytes = 0;
  for (let i = 0; i < title.length; i += 1) {
    bytes += title.charCodeAt(i) > 127 ? 2 : 1;
  }
  return Math.ceil(bytes / 2);
}

export function splitXThread(body: string): string[] {
  return body
    .split(/\n\s*---\s*\n/g)
    .map((part) => part.trim())
    .filter(Boolean);
}

export interface QualityCheckInput {
  platform: PlatformId;
  contentType?: DraftContentType;
  title?: string;
  body: string;
  summary?: string;
  tags?: string[];
  mediaPaths?: string[];
  renderedHtmlPath?: string | null;
}

export function runQualityGate(input: QualityCheckInput): QualityReport {
  const issues: QualityCheckIssue[] = [];
  const title = (input.title ?? "").trim();
  const body = input.body.trim();
  const summary = (input.summary ?? "").trim();
  const tags = input.tags ?? [];
  const mediaPaths = input.mediaPaths ?? [];
  const stats = countWords(body);
  const metrics: Record<string, number | string | boolean> = {
    socialCount: stats.socialCount,
    cjkChars: stats.cjkChars,
    totalChars: stats.totalChars,
    mediaCount: mediaPaths.length,
    tagCount: tags.length,
  };

  if (!body) {
    issues.push({ severity: "blocker", code: "EMPTY_BODY", message: "正文内容为空。" });
  }

  // AI cliché check across all platforms
  const hitCliches = AI_CLICHES.filter((phrase) => body.includes(phrase) || title.includes(phrase));
  if (hitCliches.length >= 2) {
    issues.push({
      severity: "warning",
      code: "AI_CLICHE_DENSITY",
      message: `命中多处常见 AI 套话（${hitCliches.join("、")}），建议改写为更自然的个人口吻。`,
    });
  }

  if (input.platform === "x") {
    const contentType = input.contentType ?? (body.includes("\n---\n") ? "thread" : "post");
    const tweets = contentType === "thread" ? splitXThread(body) : [body];
    const maxWeighted = tweets.reduce((max, item) => Math.max(max, xWeightedLength(item)), 0);
    const urls = body.match(URL_RE) ?? [];
    metrics.tweetCount = tweets.length;
    metrics.maxWeightedChars = maxWeighted;
    metrics.urlCount = urls.length;

    if (contentType !== "article") {
      tweets.forEach((tweet, index) => {
        const len = xWeightedLength(tweet);
        if (len > 280) {
          issues.push({
            severity: "blocker",
            code: "X_CHAR_LIMIT",
            message: `第 ${index + 1} 条推文加权长度为 ${len}，超过 X 官方 280 字符上限（CJK 字符计 2）。`,
          });
        }
      });
      if (mediaPaths.length > 4) {
        issues.push({
          severity: "blocker",
          code: "X_MEDIA_LIMIT",
          message: `X 单条推文最多附带 4 张图片，当前为 ${mediaPaths.length} 张。`,
        });
      }
      if (urls.length > 0) {
        issues.push({
          severity: "warning",
          code: "X_URL_COST_AND_REACH",
          message: `正文包含 ${urls.length} 个外链，请核对链接和预览。`,
        });
      }
    } else if (!title) {
      issues.push({
        severity: "blocker",
        code: "X_ARTICLE_NO_TITLE",
        message: "X Article 长文必须填写标题。",
      });
    }
  } else if (input.platform === "wechat_oa") {
    metrics.titleChars = title.length;
    metrics.summaryChars = summary.length;
    metrics.hasRenderedHtml = Boolean(input.renderedHtmlPath);

    if (!title) {
      issues.push({ severity: "blocker", code: "WECHAT_NO_TITLE", message: "微信公众号文章必须有标题。" });
    } else if (title.length > 32) {
      issues.push({ severity: "blocker", code: "WECHAT_TITLE_LIMIT", message: `公众号标题长度为 ${title.length}，超过公众号 MCP 的 32 字符上限。` });
    }
    if (summary.length > 120) {
      issues.push({ severity: "blocker", code: "WECHAT_SUMMARY_LIMIT", message: `公众号摘要长度为 ${summary.length}，超过 120 字符上限。` });
    }
    if (mediaPaths.length === 0) {
      issues.push({
        severity: "warning",
        code: "WECHAT_NO_COVER",
        message: "送入公众号草稿箱前，请在稿件中选择一张封面图。",
      });
    }
    if (!input.renderedHtmlPath) {
      issues.push({
        severity: "info",
        code: "WECHAT_HTML_NOT_PRE_RENDERED",
        message: "尚未生成内联样式 HTML 预览；推送草稿箱时将自动使用默认主题（refined-blue）转换。",
      });
    }
  } else if (input.platform === "xiaohongshu") {
    const tLen = xhsTitleLength(title);
    metrics.xhsTitleLength = tLen;

    if (!title) {
      issues.push({ severity: "blocker", code: "XHS_NO_TITLE", message: "小红书笔记必须填写标题。" });
    } else if (tLen > 20) {
      issues.push({
        severity: "blocker",
        code: "XHS_TITLE_LIMIT",
        message: `小红书标题长度为 ${tLen}（全角口径），超过官方 20 字上限。`,
      });
    }
    if (body.length > 1000) {
      issues.push({
        severity: "blocker",
        code: "XHS_BODY_LIMIT",
        message: `小红书正文长度为 ${body.length}，超过 1000 字上限。`,
      });
    }
    if (mediaPaths.length === 0) {
      issues.push({
        severity: "blocker",
        code: "XHS_NO_IMAGES",
        message: "小红书图文笔记至少需要 1 张配图（推荐用 render_xhs_cards 生成 3:4 竖版卡片图组）。",
      });
    } else if (mediaPaths.length > 9) {
      issues.push({
        severity: "blocker",
        code: "XHS_IMAGE_LIMIT",
        message: `小红书图文最多上传 9 张图片，当前为 ${mediaPaths.length} 张。`,
      });
    }
    const lowerCombined = `${title}\n${body}`.toLowerCase();
    const riskyHits = XHS_RISKY_PHRASES.filter((phrase) => lowerCombined.includes(phrase.toLowerCase()));
    if (riskyHits.length > 0) {
      issues.push({
        severity: "warning",
        code: "XHS_RISK_PHRASES",
        message: `检出小红书高风险/导流词汇（${riskyHits.join("、")}），易触发限流或审不过，请改写。`,
      });
    }
    if (tags.length === 0) {
      issues.push({
        severity: "info",
        code: "XHS_NO_TAGS",
        message: "未设置话题标签，建议补充 3–8 个精准话题提升搜索曝光。",
      });
    }
  }

  const passed = !issues.some((issue) => issue.severity === "blocker");
  return {
    passed,
    platform: input.platform,
    checkedAt: new Date().toISOString(),
    metrics,
    issues,
  };
}
