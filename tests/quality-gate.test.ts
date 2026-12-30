import { describe, expect, it } from "vitest";
import { countWords, runQualityGate, splitXThread, xhsTitleLength, xWeightedLength } from "../src/social/quality-gate.js";

describe("quality-gate deterministic rules", () => {
  it("computes X weighted length with CJK=2 and URL=23", () => {
    expect(xWeightedLength("hello")).toBe(5);
    expect(xWeightedLength("你好世界")).toBe(8);
    expect(xWeightedLength("Check https://example.com/very/long/path/that/exceeds/twenty/three")).toBe(6 + 23);
  });

  it("blocks over-limit X post and warns on URL cost", () => {
    const over = "中".repeat(141);
    const report = runQualityGate({ platform: "x", body: over });
    expect(report.passed).toBe(false);
    expect(report.issues.some((i) => i.code === "X_CHAR_LIMIT" && i.severity === "blocker")).toBe(true);

    const withUrl = runQualityGate({ platform: "x", body: "分享一个本地 Agent 工具 https://example.com/swiftpost" });
    expect(withUrl.passed).toBe(true);
    expect(withUrl.issues.some((i) => i.code === "X_URL_COST_AND_REACH" && i.severity === "warning")).toBe(true);
  });

  it("splits X threads cleanly by --- separator", () => {
    const body = "第一条推文\n---\n第二条推文\n---\n第三条推文";
    expect(splitXThread(body)).toEqual(["第一条推文", "第二条推文", "第三条推文"]);
    const report = runQualityGate({ platform: "x", contentType: "thread", body });
    expect(report.passed).toBe(true);
    expect(report.metrics.tweetCount).toBe(3);
  });

  it("enforces Xiaohongshu UTF-16 title <= 20, image required, and flags risky phrases", () => {
    expect(xhsTitleLength("这是一个刚好二十个字的标题测试内容一二三")).toBe(20);
    expect(xhsTitleLength("AI工具实测2026")).toBe(7);

    const bad = runQualityGate({
      platform: "xiaohongshu",
      title: "这个标题故意写得非常非常长一定会超过二十个全角字符的限制",
      body: "干货分享，加微信私信领全套资料！",
      mediaPaths: [],
    });
    expect(bad.passed).toBe(false);
    expect(bad.issues.some((i) => i.code === "XHS_TITLE_LIMIT")).toBe(true);
    expect(bad.issues.some((i) => i.code === "XHS_NO_IMAGES")).toBe(true);
    expect(bad.issues.some((i) => i.code === "XHS_RISK_PHRASES")).toBe(true);
  });

  it("validates WeChat OA title/summary limits and counts mixed words", () => {
    const stats = countWords("我有 3 只猫 and 2 dogs");
    expect(stats.cjkChars).toBe(4);
    expect(stats.enWords).toBe(2);
    expect(stats.numGroups).toBe(2);

    const ok = runQualityGate({
      platform: "wechat_oa",
      title: "为什么我把个人社媒运营 Agent 做轻了",
      summary: "基于 Pi Agent Core 与 macOS 本机脚本的实践笔记。",
      body: "这是一篇面向独立开发者的真实工程复盘。",
      mediaPaths: ["/tmp/cover.png"],
    });
    expect(ok.passed).toBe(true);
  });
});
