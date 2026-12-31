import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMacOS } from "./build-macos.mjs";
import { builtApp, replaceApp, run, workspace } from "./local-app.mjs";

function quitSwingg(installedApp) {
  run("/usr/bin/osascript", ["-l", "JavaScript", "-e", `
  ObjC.import('AppKit');
  function run([installed, packaged, oldBuilds]) {
    const copies = [];
    for (const id of ['com.swingg.local', 'com.swiftpost.local']) {
      const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
      for (let index = 0; index < running.count; index++) {
        const application = running.objectAtIndex(index);
        const bundlePath = ObjC.unwrap(application.bundleURL.path);
        if (id === 'com.swiftpost.local' || bundlePath === installed || bundlePath === packaged ||
            (typeof bundlePath === 'string' && bundlePath.startsWith(oldBuilds))) {
          copies.push(application);
          application.terminate;
        }
      }
    }
    for (let attempt = 0; attempt < 40; attempt++) {
      if (copies.every(app => app.terminated)) return;
      $.NSThread.sleepForTimeInterval(0.25);
    }
    throw Error('Swingg 尚未退出。请退出应用后重新运行更新命令。');
  }
  `, installedApp, builtApp, path.join(workspace, "build") + "/mac-"]);
}

export async function updateLocal(installedApp, { open = true } = {}) {
  if (process.platform !== "darwin") throw Error("桌面更新只支持 macOS。");
  console.log("正在退出 Swingg…");
  quitSwingg(installedApp);
  console.log("正在打包 Swingg…");
  await buildMacOS();
  console.log(`正在安装到 ${installedApp}…`);
  await replaceApp(installedApp, (next) => run("/usr/bin/ditto", [builtApp, next]));
  if (open) run("/usr/bin/open", [installedApp]);
  console.log(`Swingg 已更新：${installedApp}`);
  console.log(`最新构建包：${builtApp}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await updateLocal(path.join(homedir(), "Applications", "Swingg.app"), { open: !process.argv.includes("--no-open") });
}
