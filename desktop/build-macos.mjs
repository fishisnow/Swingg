import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builtApp, replaceApp, run, workspace } from "./local-app.mjs";

const buildDirectory = path.join(workspace, "build");

async function removeLegacyBuilds() {
  for (const entry of await readdir(buildDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^mac-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const directory = path.join(buildDirectory, entry.name);
    for (const name of ["SwiftPost.app", "SwiftPost.iconset"]) {
      await rm(path.join(directory, name), { recursive: true, force: true });
    }
    try {
      await rmdir(directory);
    } catch (error) {
      if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error;
    }
  }
}

export async function buildMacOS() {
  if (process.platform !== "darwin") throw Error("桌面打包只支持 macOS。");
  const cache = path.join(buildDirectory, "swift-module-cache");
  await mkdir(cache, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(workspace, "package.json"), "utf8"));
  const { loadConfig } = await import("../src/config.ts");
  const { webPort } = loadConfig();
  const xml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";

  await replaceApp(builtApp, async (app, staging) => {
    const contents = path.join(app, "Contents");
    const binaryDirectory = path.join(contents, "MacOS");
    const resources = path.join(contents, "Resources");
    const iconset = path.join(staging, "SwiftPost.iconset");
    await mkdir(binaryDirectory, { recursive: true });
    await mkdir(resources);
    await mkdir(iconset);
    const plist = path.join(contents, "Info.plist");
    await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>LSUIElement</key><false/>
<key>CFBundleName</key><string>SwiftPost</string>
<key>CFBundleIdentifier</key><string>com.swiftpost.local</string>
<key>CFBundleExecutable</key><string>SwiftPost</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${xml(manifest.version)}</string>
<key>CFBundleIconFile</key><string>SwiftPost.icns</string>
<key>CFBundleVersion</key><string>5</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
<key>SwiftPostWorkspace</key><string>${xml(workspace)}</string>
<key>SwiftPostNode</key><string>${xml(process.execPath)}</string>
<key>SwiftPostPort</key><integer>${webPort}</integer>
</dict></plist>`);

    run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-O", "-swift-version", "5",
      "-module-cache-path", cache, "-target", `${arch}-apple-macosx14.0`,
      path.join(workspace, "desktop", "SwiftPost.swift"),
      path.join(workspace, "desktop", "PlatformBrowser.swift"), "-o", path.join(binaryDirectory, "SwiftPost")]);
    const sdk = Number.parseInt(execFileSync("/usr/bin/xcrun", ["--show-sdk-version"], { encoding: "utf8" }), 10);
    if (sdk >= 26) {
      const translator = path.join(binaryDirectory, "SwiftPostTranslate");
      run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-O", "-module-cache-path", cache,
        "-target", `${arch}-apple-macosx26.0`, path.join(workspace, "scripts", "translate-feed.swift"), "-o", translator]);
      run("/usr/bin/codesign", ["--force", "--sign", "-", translator]);
    }
    run("/usr/bin/xcrun", ["swift", "-module-cache-path", cache, path.join(workspace, "desktop", "icon.swift"), iconset]);
    run("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", path.join(resources, "SwiftPost.icns")]);
    run("/usr/bin/plutil", ["-lint", plist]);
    run("/usr/bin/codesign", ["--force", "--sign", "-", app]);
  });

  await removeLegacyBuilds();
  return builtApp;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await buildMacOS());
}
