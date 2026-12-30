import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const workspace = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const releaseDirectory = path.join(workspace, "release", "macos.noindex");
export const builtApp = path.join(releaseDirectory, "SwiftPost.app");

export function run(command, args) {
  const result = spawnSync(command, args, { cwd: workspace, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${path.basename(command)} 执行失败（${result.status ?? result.signal}）`);
}

// Stage on the destination volume so a failed build or copy leaves the previous bundle usable.
export async function replaceApp(destination, stage) {
  const directory = path.dirname(destination);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(path.join(directory, ".swiftpost-"));
  const next = path.join(staging, "SwiftPost.app");
  const previous = path.join(staging, "previous.app");
  let keepBackup = false;
  try {
    await stage(next, staging);
    run("/usr/bin/codesign", ["--verify", "--deep", "--strict", next]);
    let movedPrevious = false;
    try {
      await rename(destination, previous);
      movedPrevious = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      await rename(next, destination);
    } catch (error) {
      if (movedPrevious) {
        try {
          await rename(previous, destination);
        } catch (restoreError) {
          keepBackup = true;
          throw new AggregateError([error, restoreError], `无法替换应用。上一版保存在 ${previous}`);
        }
      }
      throw error;
    }
  } finally {
    if (!keepBackup) await rm(staging, { recursive: true, force: true });
  }
}
