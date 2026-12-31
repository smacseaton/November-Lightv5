/**
 * One-time profile migration: `~/.openhands` → `~/.nlight`.
 *
 * G5 of the `.openhands → .nlight` rename. Every runtime that reads/writes
 * agent state (Electron, dev launchers, docker entrypoint) must run this
 * before touching `~/.nlight`, or upgrading customers silently lose their
 * settings, secrets, workspaces, and conversation history.
 *
 * Semantics:
 *   - `~/.openhands` absent            → no-op.
 *   - `~/.nlight` absent               → atomic rename of the whole tree.
 *   - Both exist (e.g. the new version already auto-created defaults) →
 *     recursive merge where `.openhands` WINS on file conflicts — the old
 *     tree holds real user data, the new tree holds fresh defaults — then
 *     the emptied `.openhands` is renamed to `.openhands.migrated-<ts>` so
 *     nothing is destroyed (LDD: auditable, reversible).
 *   - `~/.cache/openhands` → `~/.cache/nlight` gets the same treatment —
 *     rename if free, merge otherwise (build cache is disposable anyway).
 *   - CONTENT pass: migrated state still references `.openhands` paths
 *     (every dev_conversations/<id>/base_state.json has an absolute
 *     `persistence_dir` under the old root — resuming would recreate
 *     `.openhands` and split state). Text files under `~/.nlight` get
 *     `.openhands` → `.nlight`, excluding `agent-canvas/workspaces/**`
 *     (user repo trees — a cloned project may legitimately carry a
 *     committed `.openhands/` convention dir; never rewrite user code)
 *     and `agent-canvas/tmux`. `.openhands.<alnum>` (domains like
 *     `.openhands.dev`) and `.openhands-x` names are preserved.
 *     Runs once per machine — a `.nlight-path-rewrite-v1` marker gates it,
 *     which also repairs profiles migrated before this pass existed.
 *
 * Idempotent: after a successful run `~/.openhands` no longer exists, so
 * subsequent launches are no-ops; the rewrite pass is marker-gated.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Recursively move `src` into `dst`. Files from `src` overwrite `dst` on
 * conflict (real user state beats freshly-created defaults); directories
 * merge. Entries that fail (type conflicts, locks) are skipped and logged —
 * they stay behind in `src` and are preserved in the backup. `src` is left
 * as a skeleton afterwards.
 */
function mergeTree(src, dst, log) {
  for (const name of readdirSync(src)) {
    const from = join(src, name);
    const to = join(dst, name);
    try {
      if (!existsSync(to)) {
        mkdirSync(dirname(to), { recursive: true });
        renameSync(from, to);
        continue;
      }
      if (statSync(from).isDirectory() && statSync(to).isDirectory()) {
        mergeTree(from, to, log);
        continue;
      }
      renameSync(from, to); // overwrite: old profile data wins
    } catch (err) {
      log(
        `[NLight]   skipping unmergeable entry ${from} ` +
          `(${err.code || err.message}) — preserved in backup`,
      );
    }
  }
}

function migrateDir(src, dst, backupName, log) {
  if (!existsSync(src)) return false;
  if (!existsSync(dst)) {
    renameSync(src, dst);
    log(`[NLight] Migrated state ${src} → ${dst}`);
    return true;
  }
  mergeTree(src, dst, log);
  renameSync(src, backupName);
  log(`[NLight] Merged ${src} into ${dst}; old tree kept at ${backupName}`);
  return true;
}

// `.openhands` path references — rewritten to `.nlight`. The lookahead keeps
// `.openhands.<alnum>` (e.g. docs.openhands.dev, telemetry hosts) and
// `.openhands-…` / `.openhands_…` names (e.g. `.openhands.migrated-<ts>`
// backups) untouched.
const STALE_PATH_RE = /\.openhands(?![\w-]|\.[A-Za-z0-9])/g;

// Marker written once the content pass completes. Its absence on an existing
// `.nlight` means either the profile predates this pass or a previous run was
// interrupted — either way, scan again.
const REWRITE_MARKER = ".nlight-path-rewrite-v1";

// Subtrees under agent-canvas that must NOT be content-rewritten:
//   workspaces — user project trees; a cloned repo may legitimately carry a
//     committed `.openhands/` convention dir, and rewriting user code is out
//     of scope. tmux — socket/control-plane data.
const SKIP_SUBTREES = ["workspaces", "tmux"];

const MAX_REWRITE_BYTES = 32 * 1024 * 1024;

function looksBinary(buf) {
  const head = buf.subarray(0, 8192);
  return head.includes(0);
}

function rewriteStalePathsInFile(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > MAX_REWRITE_BYTES) return false;
  const buf = readFileSync(file);
  if (looksBinary(buf)) return false;
  const text = buf.toString("utf8");
  if (!text.includes(".openhands")) return false;
  const out = text.replace(STALE_PATH_RE, ".nlight");
  if (out === text) return false;
  const tmp = file + ".rewrite-tmp";
  writeFileSync(tmp, out);
  renameSync(tmp, file); // same-volume atomic replace
  return true;
}

function rewriteStalePaths(root, log) {
  let touched = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        const rel = relative(root, p).split(sep).join("/");
        if (SKIP_SUBTREES.some((s) => rel.endsWith("/" + s) || rel === s)) {
          continue;
        }
        walk(p);
      } else {
        try {
          if (rewriteStalePathsInFile(p)) touched++;
        } catch (err) {
          log(
            `[NLight]   could not rewrite ${relOrName(root, p)} ` +
              `(${err.code || err.message})`,
          );
        }
      }
    }
  };
  walk(root);
  writeFileSync(join(root, REWRITE_MARKER), "v1\n");
  if (touched > 0) {
    log(`[NLight] Rewrote stale .openhands paths in ${touched} file(s)`);
  }
}

function relOrName(root, p) {
  try {
    return relative(root, p);
  } catch {
    return p;
  }
}

export function migrateNLightState({
  home = homedir(),
  log = console.log,
} = {}) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    migrateDir(
      join(home, ".openhands"),
      join(home, ".nlight"),
      join(home, `.openhands.migrated-${stamp}`),
      log,
    );
    migrateDir(
      join(home, ".cache", "openhands"),
      join(home, ".cache", "nlight"),
      join(home, ".cache", `openhands.migrated-${stamp}`),
      log,
    );

    // Content pass — repairs stale .openhands path references inside the
    // migrated state itself (e.g. persistence_dir in conversation
    // base_state.json). Marker-gated; also covers profiles migrated before
    // this pass existed.
    const nlightDir = join(home, ".nlight");
    if (existsSync(nlightDir) && !existsSync(join(nlightDir, REWRITE_MARKER))) {
      rewriteStalePaths(nlightDir, log);
    }
  } catch (err) {
    // Never block launch over a migration failure — the app falls back to a
    // fresh profile rather than refusing to start.
    log(`[NLight] State migration failed (non-fatal): ${err.message}`);
  }
}

// CLI entry: docker/entrypoint.sh invokes this file directly via node.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  migrateNLightState();
}
