import { createRequire } from "node:module";

// Stable MCP server identity (independent of the npm package's scope/name).
export const SERVER_NAME = "gitbook-mcp";

// Version is read from package.json at runtime so it never drifts from the
// published manifest. dist/version.js → ../package.json resolves both in-repo
// (dist/ sibling of package.json) and when installed (package root).
const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

export const SERVER_VERSION = pkg.version;
