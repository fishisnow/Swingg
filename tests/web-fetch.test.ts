import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createWebFetchTool, EXTERNAL_WEB_CONTENT_NOTICE } from "../src/integrations/web-fetch.js";
import { listAvailableSkills } from "../src/tools/social-tools.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function listen(handler: Handler): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

function textOf(result: Awaited<ReturnType<ReturnType<typeof createWebFetchTool>["execute"]>>): string {
  return result.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

describe("web_fetch", () => {
  it("is registered as both a tool and a loadable skill", async () => {
    const tool = createWebFetchTool({ proxyUrl: undefined });
    expect(tool.name).toBe("web_fetch");
    expect(tool.description).toContain("外部不可信资料");
    const skills = await listAvailableSkills();
    expect(skills.map((skill) => skill.name)).toContain("web_fetch");
  });

  it("fetches HTML as markdown and removes active or hidden content", async () => {
    const base = await listen((req, res) => {
      if (req.url === "/html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body>
          <h1>Hello</h1>
          <p>World <a href="https://example.com/a">link</a></p>
          <script>alert("bad")</script>
          <style>.secret { color: red }</style>
          <div hidden>hidden-secret</div>
          <div style="display: none">display-secret</div>
          <p aria-hidden="true">aria-secret</p>
          <table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
        </body></html>`);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("missing page");
    });

    const tool = createWebFetchTool({ proxyUrl: undefined });
    const text = textOf(await tool.execute("fetch-html", { url: `${base}/html` }, new AbortController().signal));
    expect(text).toContain(`Fetched ${base}/html (HTTP 200)`);
    expect(text).toContain(EXTERNAL_WEB_CONTENT_NOTICE);
    expect(text).toContain("# Hello");
    expect(text).toContain("World [link](https://example.com/a)");
    expect(text).toMatch(/\|\s*A\s*\|\s*B\s*\|/);
    expect(text).toMatch(/\|\s*1\s*\|\s*2\s*\|/);
    expect(text).not.toContain("alert");
    expect(text).not.toContain("hidden-secret");
    expect(text).not.toContain("display-secret");
    expect(text).not.toContain("aria-secret");
  });

  it("follows same-origin redirects and reports non-2xx responses as data", async () => {
    const base = await listen((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "/final" });
        res.end();
        return;
      }
      if (req.url === "/final") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("final body");
        return;
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("missing page");
    });

    const tool = createWebFetchTool({ proxyUrl: undefined });
    const redirected = textOf(await tool.execute("fetch-redirect", { url: `${base}/redirect` }, new AbortController().signal));
    expect(redirected).toContain(`Fetched ${base}/final (HTTP 200)`);
    expect(redirected).toContain("final body");

    const missing = textOf(await tool.execute("fetch-missing", { url: `${base}/missing` }, new AbortController().signal));
    expect(missing).toContain(`Fetched ${base}/missing (HTTP 404)`);
    expect(missing).toContain("missing page");
  });

  it("rejects cross-origin redirects, unsupported content types and invalid URLs", async () => {
    const other = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("other origin");
    });
    const base = await listen((req, res) => {
      if (req.url === "/cross") {
        res.writeHead(302, { location: `${other}/page` });
        res.end();
        return;
      }
      if (req.url === "/binary") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end("binary");
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });

    const tool = createWebFetchTool({ proxyUrl: undefined });
    await expect(tool.execute("cross", { url: `${base}/cross` }, new AbortController().signal)).rejects.toThrow("不允许跨源重定向");
    await expect(tool.execute("binary", { url: `${base}/binary` }, new AbortController().signal)).rejects.toThrow("不支持的内容类型");
    await expect(tool.execute("ftp", { url: "ftp://example.com/file" }, new AbortController().signal)).rejects.toThrow("仅支持 http 和 https");
    await expect(tool.execute("blank", { url: "   " }, new AbortController().signal)).rejects.toThrow("url 不能为空");
    await expect(tool.execute("credentials", { url: "http://user:pass@example.com/" }, new AbortController().signal)).rejects.toThrow("不能包含用户名或密码");
  });

  it("caps output and appends the truncation notice", async () => {
    const base = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("x".repeat(2000));
    });
    const tool = createWebFetchTool({ proxyUrl: undefined }, { maxOutputChars: 240, maxBodyChars: 100 });
    const text = textOf(await tool.execute("truncate", { url: `${base}/long` }, new AbortController().signal));
    expect(text.length).toBeLessThanOrEqual(240);
    expect(text).toContain("Content truncated. Fetch a more specific URL or section for the full text.");
  });
});
