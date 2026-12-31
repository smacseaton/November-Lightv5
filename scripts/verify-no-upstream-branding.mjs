/**
 * Build guard (CAPA-007): fail the build if upstream OpenHands branding
 * would ship on a customer-visible surface.
 *
 * WHY THIS EXISTS
 * The v3.1.1 installer rebranded the surface (exe name, window, icons) but
 * leaked upstream names through locale files, theme labels, error strings
 * and asset filenames. This guard makes sure those surfaces stay clean —
 * a rebrand is not done until every externally visible surface is checked.
 *
 * WHAT IT CHECKS (customer-visible surfaces only)
 *   1. No packaged file or directory NAME may contain "openhands"
 *      (locale JSONs, asset chunks — filesystem-visible).
 *   2. No locale JSON VALUE may contain upstream-brand text — including
 *      non-Latin transliterations that ASCII greps miss (ar/ja/ko/zh/uk).
 *   3. No exact known-leak string (denylist below) may appear in any
 *      packaged text file.
 *   4. No GENERIC upstream-brand match in .html/.svg/.css — file types
 *      that never carry contract identifiers, so a broad pattern is safe.
 *      (.licenses/ + notice.html exempt: MIT-mandated verbatim notice.)
 *
 * WHAT IT DELIBERATELY DOES NOT CHECK
 * Generic "openhands" inside JS bundle CONTENT. The bundled code contains
 * hundreds of internal identifiers (e.g. `agent_kind: "openhands"`,
 * `@openhands/*` imports) that never render — the dormant layer accepted
 * by the audit. Matching the generic word there only produces noise
 * (CAPA standing rule 2: match real values, never shapes).
 *
 * USAGE
 * Runs at the end of `npm run build:desktop` alongside the secrets guard.
 * To run alone:
 *     node scripts/verify-no-upstream-branding.mjs
 * Exit code 1 means a leak was found and the build must not be published.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const nlightRoot = resolve(repoRoot, "..");

const PACKAGE_ROOTS = [
  join(repoRoot, "dist-electron"),
  join(repoRoot, "build"),
];

/**
 * Exact strings that must never reach packaged text files.
 * Extend this list whenever a new rendered-surface leak is found and fixed;
 * keep entries exact (never regex) so dormant identifiers cannot trip it.
 */
const DENYLIST = [
  "OpenHands-DeepSea",
  "OpenHands-Neutral",
  "OpenHands-Neo",
  "contact@openhands.dev",
  "docs.openhands.dev",
  "app.all-hands.dev",
  "openhands@all-hands.dev",
  "all-hands.dev/settings",
];

/** Text-file extensions scanned for denylist strings. */
const TEXT_EXTENSIONS = new Set([".js", ".json", ".html", ".svg", ".css", ".txt", ".xml"]);

/**
 * Subset of text extensions where "openhands" can only be rendered content —
 * these file types never carry contract identifiers (@openhands/* imports,
 * agent_kind values, config keys live in .js/.json), so a GENERIC pattern is
 * safe here without producing identifier false-positives.
 */
const BROAD_SCAN_EXTENSIONS = new Set([".html", ".svg", ".css"]);
const BROAD_BRAND_PATTERN = /openhands|opendevin|all-hands\.dev/i;

/** Files inside the package whose upstream mentions are legal/intentional. */
const BROAD_SCAN_EXEMPT_FILES = new Set([
  // electron/notice.html renders the MIT license strip verbatim.
  "notice.html",
]);

/**
 * Upstream-brand text in locale VALUES. Keys are internal identifiers and
 * are skipped by design — only the rendered value is checked.
 * Includes the non-Latin transliterations found in the Phase-1 audit.
 */
const LOCALE_VALUE_PATTERNS = [
  /openhands/i,
  /opendevin/i,
  /all-hands\.dev/i,
  /أوبنهاندس|أوبنديفين/, // Arabic
  /オープンハンズ|オープンデヴィン|オープンデビン/, // Japanese
  /오픈핸즈|오픈데빈/, // Korean
  /开放手|開放手/, // Chinese
  /ОпенГендс|ОпенДевін|Опенхендс/i, // Ukrainian/Russian
];

const MAX_SCAN_BYTES = 256 * 1024 * 1024;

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

function checkLocaleValues(file, shown, problems) {
  if (!/nlight\.json$/.test(file)) return;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") continue;
    for (const pattern of LOCALE_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        problems.push(`upstream brand in locale value ${key} (${shown})`);
      }
    }
  }
}

const problems = [];
let scanned = 0;
let localeFiles = 0;

for (const root of PACKAGE_ROOTS) {
  if (!existsSync(root)) continue;
  walk(root, (file) => {
    const shown = relative(nlightRoot, file);

    // Check 1: no file/dir name INSIDE the package may contain "openhands".
    // Segments are taken relative to the package root so the source folder
    // name itself (openhands-v1.18.0, on the dev machine only) cannot trip it.
    // Exception: paths under a `vendor/` segment are the Phase-G vendored
    // upstream packages (openhands-sdk/-tools/-agent-server/-workspace) —
    // their module names are internal identifiers we cannot rename without
    // breaking Python imports, and they never render on a customer surface
    // (same dormant-layer doctrine that exempts `agent_kind: "openhands"`
    // inside bundle content).
    // `.licenses/` is likewise exempt: the MIT license texts shipped there
    // are legally mandated verbatim reproductions — renaming the files to
    // hide the licensor's name would defeat the notice's entire purpose.
    const segments = relative(root, file).split(/[\\/]/);
    if (!segments.includes("vendor") && !segments.includes(".licenses")) {
      for (const segment of segments) {
        if (/openhands/i.test(segment)) {
          problems.push(`upstream brand in packaged path: ${shown}`);
          break;
        }
      }
    }

    const ext = file.slice(file.lastIndexOf("."));
    if (!TEXT_EXTENSIONS.has(ext)) return;
    let size;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    if (size > MAX_SCAN_BYTES) return;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return;
    }
    scanned += 1;

    // Check 2: locale JSON values.
    if (/nlight\.json$/.test(file)) {
      localeFiles += 1;
      checkLocaleValues(file, shown, problems);
    }

    // Check 3: exact denylist strings.
    for (const needle of DENYLIST) {
      if (text.includes(needle)) {
        problems.push(`known upstream string "${needle}" found in ${shown}`);
      }
    }

    // Check 4: generic brand pattern on renderable-only file types
    // (.html/.svg/.css — surfaces that never carry contract identifiers,
    // so a broad match cannot be a false positive on a dormant identifier).
    // Skips .licenses/ content and notice.html: both carry the upstream
    // copyright line on purpose (MIT-mandated verbatim notice).
    if (BROAD_SCAN_EXTENSIONS.has(ext)) {
      const base = file.slice(file.replace(/[\\/]/g, "/").lastIndexOf("/") + 1);
      if (!segments.includes(".licenses") && !BROAD_SCAN_EXEMPT_FILES.has(base)) {
        if (BROAD_BRAND_PATTERN.test(text)) {
          problems.push(`upstream brand in renderable file ${shown}`);
        }
      }
    }
  });
}

console.log(
  `[brand-guard] scanned ${scanned} packaged text file(s), ` +
    `${localeFiles} locale file(s) checked by value.`,
);

if (problems.length > 0) {
  console.error("\n[brand-guard] FAILED - the build would ship upstream branding:\n");
  for (const p of problems) console.error("  - " + p);
  console.error(
    "\nDo not publish this build. Fix the source surface (never dist-electron/) " +
      "and rebuild. See CAPA-007 / TASK-PLAN Phase F.\n",
  );
  process.exit(1);
}

console.log("[brand-guard] OK - no upstream brand on packaged visible surfaces.");
