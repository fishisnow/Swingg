import { fileURLToPath } from "node:url";
import path from "node:path";

const srcDirectory = path.dirname(fileURLToPath(import.meta.url));

// Application resources are read-only inside a future macOS .app; user data lives in workspace.
export const resourceRoot = path.resolve(process.env.SWIFTPOST_RESOURCE_ROOT || path.join(srcDirectory, ".."));
export const projectRoot = path.resolve(process.env.SWIFTPOST_WORKSPACE || resourceRoot);
export const projectEnvPath = path.join(projectRoot, ".env");
export const systemPromptPath = path.join(resourceRoot, "prompts", "SYSTEM.md");
export const dataDirectory = path.join(projectRoot, "data");
export const runtimeDirectory = path.join(dataDirectory, "runtime");
export const databasePath = path.join(dataDirectory, "swiftpost.db");
export const browserProfilesDirectory = path.join(dataDirectory, "browser-profiles");
export const accountsDirectory = path.join(projectRoot, "accounts");
export const outputsDirectory = path.join(projectRoot, "outputs");
export const loginOutputDirectory = path.join(outputsDirectory, "_login");
export const socialVenvDirectory = path.join(projectRoot, ".venv-social");
export const socialVenvPython = path.join(socialVenvDirectory, "bin", "python");
export const socialScriptsDirectory = path.join(resourceRoot, "scripts", "social");
export const webDirectory = path.join(resourceRoot, "web");
export const siteDirectory = path.join(resourceRoot, "site");
export const projectSkillsDirectory = path.join(projectRoot, "skills");
export const bundledSkillsDirectory = path.join(resourceRoot, "skills");

export function nodeEntrypointArguments(filename: string): string[] {
  if (import.meta.url.endsWith(".js")) {
    return [path.join(resourceRoot, "src", filename.replace(/\.ts$/, ".js"))];
  }
  return ["--import", "tsx", path.join(resourceRoot, "src", filename)];
}
