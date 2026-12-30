import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(process.env.SWIFTPOST_WORKSPACE || root);
const venvDir = path.join(workspace, ".venv-social");
const pythonBin = path.join(venvDir, "bin", "python");

function run(command, args, options = {}) {
  console.log(`> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} 执行失败（退出码 ${result.status}）`);
  }
}

const uvCheck = spawnSync("/usr/bin/which", ["uv"], { encoding: "utf8" });
const uv = uvCheck.status === 0 ? uvCheck.stdout.trim() : null;

if (!existsSync(pythonBin)) {
  if (uv) {
    run(uv, ["venv", "--python", "3.12", venvDir]);
  } else {
    run("python3", ["-m", "venv", venvDir]);
  }
}

if (uv) {
  run(uv, ["pip", "install", "--python", pythonBin, "playwright", "pillow", "requests"]);
} else {
  run(pythonBin, ["-m", "pip", "install", "--upgrade", "playwright", "pillow", "requests"]);
}

run(pythonBin, ["-m", "playwright", "install", "chromium"]);
console.log(`\n✅ SwiftPost 社媒 Python 环境就绪：${pythonBin}`);
