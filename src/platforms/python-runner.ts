import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { projectRoot, socialScriptsDirectory } from "../project-paths.js";

export interface PythonRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export function scriptPath(filename: string): string {
  return path.join(socialScriptsDirectory, filename);
}

export function buildPythonEnv(config: AppConfig, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    SWIFTPOST_WORKSPACE: projectRoot,
    PYTHONUNBUFFERED: "1",
    ...(config.proxyUrl ? { SWIFTPOST_PROXY: config.proxyUrl } : {}),
    ...extra,
  };
}

export function runPythonScript(
  config: AppConfig,
  filename: string,
  args: string[],
  options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<PythonRunResult> {
  const fullScript = scriptPath(filename);
  return new Promise((resolve, reject) => {
    execFile(
      config.socialPythonExecutable,
      [fullScript, ...args],
      {
        cwd: projectRoot,
        env: buildPythonEnv(config, options.env),
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error && !("code" in error)) {
          reject(error);
          return;
        }
        const exitCode = error && typeof (error as { code?: unknown }).code === "number"
          ? ((error as { code: number }).code)
          : error
            ? 1
            : 0;
        resolve({ stdout: stdout ?? "", stderr: stderr ?? "", exitCode });
      },
    );
  });
}

export function spawnPythonBackground(
  config: AppConfig,
  filename: string,
  args: string[],
  options: { env?: Record<string, string> } = {},
): ChildProcess {
  const fullScript = scriptPath(filename);
  const child = spawn(config.socialPythonExecutable, [fullScript, ...args], {
    cwd: projectRoot,
    env: buildPythonEnv(config, options.env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return child;
}

export function parseLastJsonObject<T = Record<string, unknown>>(stdout: string): T | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (!line.startsWith("{")) continue;
    try {
      return JSON.parse(line) as T;
    } catch {
      continue;
    }
  }
  const trimmed = stdout.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return null;
    }
  }
  return null;
}

export async function checkSocialPythonEnvironment(config: AppConfig): Promise<{
  pythonExecutable: string;
  pythonExists: boolean;
  playwrightInstalled: boolean;
  chromiumAvailable: boolean;
  detail: string;
}> {
  const executable = config.socialPythonExecutable;
  const pythonExists = executable === "python3" || existsSync(executable);
  if (!pythonExists) {
    return {
      pythonExecutable: executable,
      pythonExists: false,
      playwrightInstalled: false,
      chromiumAvailable: false,
      detail: "尚未初始化 .venv-social，可运行 npm run setup:social 安装 Playwright 与 Chromium。",
    };
  }
  return new Promise((resolve) => {
    execFile(
      executable,
      [
        "-c",
        "import json, importlib.util; print(json.dumps({'pw': all(importlib.util.find_spec(name) is not None for name in ('playwright', 'PIL', 'requests'))}))",
      ],
      { timeout: 10_000 },
      (error, stdout) => {
        if (error) {
          resolve({
            pythonExecutable: executable,
            pythonExists: true,
            playwrightInstalled: false,
            chromiumAvailable: false,
            detail: `Python 检查失败：${error.message}`,
          });
          return;
        }
        let pw = false;
        try {
          pw = Boolean(JSON.parse(stdout.trim()).pw);
        } catch {
          pw = false;
        }
        resolve({
          pythonExecutable: executable,
          pythonExists: true,
          playwrightInstalled: pw,
          chromiumAvailable: pw,
          detail: pw
            ? "Python + Playwright 运行环境已就绪。"
            : "社媒 Python 依赖不完整，请运行 npm run setup:social。",
        });
      },
    );
  });
}
