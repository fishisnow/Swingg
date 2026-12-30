import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AppConfig } from "../config.js";
import { projectRoot, runtimeDirectory } from "../project-paths.js";

interface XhsService {
  endpoint: string;
  token: string;
  child: ChildProcess;
}

const services = new Map<string, Promise<XhsService>>();
const children = new Set<ChildProcess>();
// Upstream processes share the browser download cache on first startup.
let startupQueue: Promise<unknown> = Promise.resolve();

export function xhsCookiesPath(personaId: string): string {
  return path.join(runtimeDirectory, "xiaohongshu", personaId, "cookies.json");
}

async function freePort(): Promise<number> {
  const reservation = createServer();
  return new Promise((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => {
      const address = reservation.address();
      reservation.close((error) => {
        if (error) reject(error);
        else if (!address || typeof address === "string") reject(new Error("无法分配小红书本地服务端口。"));
        else resolve(address.port);
      });
    });
  });
}

async function startService(config: AppConfig, personaId: string): Promise<XhsService> {
  const cookies = xhsCookiesPath(personaId);
  const cwd = path.dirname(cookies);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}`;
  const token = randomUUID();
  const binary = config.xhsMcpBinary
    ? path.resolve(projectRoot, config.xhsMcpBinary)
    : path.join(runtimeDirectory, "bin", "xiaohongshu-mcp");
  const child = spawn(binary, ["-port", `127.0.0.1:${port}`], {
    cwd,
    env: { ...process.env, COOKIES_PATH: cookies, AUTH_TOKEN: token },
    stdio: "ignore",
  });
  const service = { endpoint, token, child };
  let startupError: NodeJS.ErrnoException | undefined;
  children.add(child);
  child.once("error", (error) => { startupError = error; });
  child.once("close", () => {
    children.delete(child);
    void services.get(personaId)?.then((current) => {
      if (current.child === child) services.delete(personaId);
    }, () => {});
  });

  // Allow the upstream ten-minute browser download and subsequent installation.
  const deadline = Date.now() + 11 * 60_000;
  while (!startupError && child.exitCode === null && child.signalCode === null && !child.killed && Date.now() < deadline) {
    const response = await fetch(endpoint + "/health", {
      signal: AbortSignal.timeout(1_000),
      redirect: "error",
    }).catch(() => null);
    if (response?.ok && !child.killed) {
      await response.body?.cancel();
      return service;
    }
    await response?.body?.cancel();
    await delay(400);
  }
  child.kill();
  if (startupError?.code === "ENOENT" || startupError?.code === "EACCES") {
    throw new Error("小红书 MCP 组件不可执行。请运行 npm run setup:xhs，或检查 SWIFTPOST_XHS_MCP_BIN。");
  }
  throw new Error("小红书 MCP 启动失败。首次启动需下载浏览器，请检查网络后重试。");
}

export function getXhsService(config: AppConfig, personaId: string): Promise<XhsService> {
  const existing = services.get(personaId);
  if (existing) return existing;
  const starting = startupQueue.then(() => {
    if (services.get(personaId) !== starting) throw new Error("小红书 MCP 启动已取消。");
    return startService(config, personaId);
  }).catch((error) => {
    if (services.get(personaId) === starting) services.delete(personaId);
    throw error;
  });
  services.set(personaId, starting);
  startupQueue = starting.catch(() => {});
  return starting;
}

export function stopXhsService(personaId: string): void {
  const service = services.get(personaId);
  services.delete(personaId);
  void service?.then(({ child }) => child.kill(), () => {});
}

export function stopXhsServices(): void {
  for (const personaId of services.keys()) stopXhsService(personaId);
  for (const child of children) child.kill();
}

export class XhsMcpResponseError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function requestXhs(
  service: XhsService,
  endpoint: "/login/qrcode" | "/login/status" | "/publish",
  options: { body?: Record<string, unknown>; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const response = await fetch(service.endpoint + "/api/v1" + endpoint, {
    headers: { Authorization: `Bearer ${service.token}`, "Content-Type": "application/json" },
    method: options.body ? "POST" : "GET",
    body: options.body ? JSON.stringify(options.body) : null,
    redirect: "error",
    signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
  });
  const payload = await response.json();
  if (!response.ok || payload?.success !== true) {
    const message = typeof payload?.message === "string" ? payload.message : "小红书 MCP 请求失败。";
    throw new XhsMcpResponseError(response.status, message);
  }
  if (!payload.data || typeof payload.data !== "object" || Array.isArray(payload.data)) {
    throw new Error("小红书 MCP 返回了无法识别的数据。");
  }
  return payload.data;
}
