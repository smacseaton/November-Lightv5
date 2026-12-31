/**
 * Build guard (DW-2): fail the build if a secret would ship.
 *
 * WHY THIS EXISTS
 * The packaged app once contained `docker/.env` with the real DEEPSEEK_API_KEY,
 * NLIGHT_MASTER_KEY and LITELLM_DB_PASSWORD, because electron-builder copied
 * the whole `electron/docker/` directory. Excluding `.env` fixes today; this
 * guard makes sure it cannot come back through another route.
 *
 * HOW IT CHECKS
 * Two tests, in order of reliability:
 *   1. No `.env` file may exist anywhere under the packaged app resources.
 *   2. No real secret VALUE (read from the local secret files) may appear in
 *      any packaged file.
 *
 * Test 2 matches actual values, not a pattern like `sk-...`. A pattern match is
 * useless here: it produced false positives on Electron binaries, `uv.exe` and
 * desktop DLLs, which contain random bytes that happen to look like keys.
 *
 * USAGE
 * Runs automatically at the end of `npm run build:desktop`. To run it alone:
 *     node scripts/verify-no-secrets-in-build.mjs
 * Exit code 1 means a leak was found and the build must not be published.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const nlightRoot = resolve(repoRoot, "..");

/** Directories that end up (or could end up) in the shipped application. */
const PACKAGE_ROOTS = [
  join(repoRoot, "dist-electron"),
  join(repoRoot, "build"),
];

/** Local files that hold real secrets. None of these are committed. */
const SECRET_SOURCES = [
  join(nlightRoot, ".env"),
  join(repoRoot, "electron", "docker", ".env"),
  join(repoRoot, ".env"),
  join(nlightRoot, "credentials.local.md"),
  join(repoRoot, "credentials.local.md"),
];

/** Above this size we skip content scanning (bundled runtimes, installers). */
const MAX_SCAN_BYTES = 256 * 1024 * 1024;

function collectSecrets() {
  const secrets = new Map();
  for (const file of SECRET_SOURCES) {
    if (!existsSync(file)) continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const value = line.slice(line.indexOf("=") + 1).trim();
      if (value.length >= 8 && !secrets.has(value)) {
        secrets.set(value, relative(nlightRoot, file));
      }
    }
  }
  return secrets;
}

function walk(dir, onFile) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      walk(full, onFile);
    } else if (entry.isFile()) {
      onFile(full);
    }
  }
}

const secrets = collectSecrets();
const problems = [];
let scanned = 0;

for (const root of PACKAGE_ROOTS) {
  if (!existsSync(root)) continue;
  walk(root, (file) => {
    const shown = relative(nlightRoot, file);

    // Test 1: a .env must never be packaged.
    if (/(^|[\\/])\.env$/.test(file)) {
      problems.push(`packaged .env file: ${shown}`);
    }

    // Test 2: no real secret value may appear in any packaged file.
    if (secrets.size === 0) return;
    let size;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    if (size > MAX_SCAN_BYTES) return;
    let blob;
    try {
      blob = readFileSync(file);
    } catch {
      return;
    }
    scanned += 1;
    for (const [value, source] of secrets.entries()) {
      if (blob.includes(value)) {
        problems.push(`secret value from ${source} found in ${shown}`);
      }
    }
  });
}

console.log(
  `[build-guard] scanned ${scanned} packaged file(s); ` +
    `${secrets.size} secret value(s) loaded from ${SECRET_SOURCES.length} candidate source(s).`,
);

if (problems.length > 0) {
  console.error("\n[build-guard] FAILED - the build would ship secrets:\n");
  for (const p of problems) console.error("  - " + p);
  console.error(
    "\nDo not publish this build. Fix the packaging filter in " +
      "electron-builder.config.mjs.\n",
  );
  process.exit(1);
}

console.log("[build-guard] OK - no packaged .env and no live secret value found.");
