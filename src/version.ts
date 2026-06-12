import { createRequire } from "node:module";

// Read name/version from package.json at runtime so they never drift from the
// published manifest. dist/version.js → ../package.json resolves both in-repo
// (dist/ sibling of package.json) and when installed (package root).
const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { name: string; version: string };

export const SERVER_NAME = pkg.name;
export const SERVER_VERSION = pkg.version;
