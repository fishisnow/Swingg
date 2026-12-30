import { cursorCommand } from "./agent/cursor-provider.js";
import type { CursorCommand } from "./agent/cursor-protocol.js";

const command = process.argv[2] as CursorCommand | undefined;
if (!command || !["login", "logout", "status", "models"].includes(command)) {
  console.error("Usage: npm run cursor -- <login|logout|status|models>");
  process.exit(1);
}

const output = await cursorCommand(command);
console.log(output);
