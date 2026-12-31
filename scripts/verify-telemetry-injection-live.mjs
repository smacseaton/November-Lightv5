/**
 * End-to-end check: serve the REAL packaged frontend with the isolation
 * environment and confirm the hard-disable global is injected into the HTML
 * that a browser would receive. Uses a real HTTP server, not a mock.
 *
 * Run: node scripts/verify-telemetry-injection-live.mjs
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { applyTelemetryIsolation } from "../electron/lib/nlight-telemetry-isolation.mjs";

const BUILD_DIR = "dist-electron/win-unpacked/resources/app/build";
const PORT = 3199;
const GLOBAL = "__AGENT_CANVAS_DO_NOT_TRACK__";

const env = applyTelemetryIsolation({
  ...process.env,
  VITE_BASE_PATH: "/",
});

const child = spawn(
  process.execPath,
  ["scripts/static-server.mjs", "--dir", BUILD_DIR, "--port", String(PORT)],
  { env, stdio: ["ignore", "pipe", "pipe"] },
);

let log = "";
child.stdout.on("data", (d) => {
  log += d.toString();
});
child.stderr.on("data", (d) => {
  log += d.toString();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`);
      if (res.ok) return res;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error(`static-server never came up. Log:\n${log}`);
}

let failed = 0;
function check(label, cond, detail = "") {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${label}${cond || !detail ? "" : ` - ${detail}`}`);
  if (!cond) failed += 1;
}

try {
  const res = await waitForServer();
  const html = await res.text();
  check("served page is the real NLight app", html.length > 1000, `${html.length} bytes`);
  check(
    "isolation global is present in the served HTML",
    html.includes(GLOBAL),
    html.slice(0, 200),
  );
  check(
    "isolation global is set to true",
    /__AGENT_CANVAS_DO_NOT_TRACK__\s*=\s*!0|__AGENT_CANVAS_DO_NOT_TRACK__\s*=\s*true/.test(
      html,
    ),
  );
} catch (err) {
  console.error(String(err.message || err));
  failed += 1;
} finally {
  child.kill();
}

console.log(`\n${failed === 0 ? "all checks passed" : `${failed} check(s) failed`}`);
process.exit(failed === 0 ? 0 : 1);
