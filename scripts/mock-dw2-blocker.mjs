/**
 * End-to-end mock: drive the real endpoint resolution against a fake proxy
 * server, for a packaged client and a dev checkout.
 *
 * The fake proxy binds to a NON-loopback local interface address, because the
 * resolver classifies an endpoint by whether it is loopback — a central proxy
 * reached via 127.0.0.1 would, correctly, be treated as the local docker proxy.
 *
 * Run: node scripts/mock-dw2-blocker.mjs
 */
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";

import { resolveProxyEndpoint } from "../electron/lib/nlight-endpoint.mjs";

const VIRTUAL_KEY = "sk-virtual-customer-key";
const received = [];

function nonLoopbackIPv4() {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return null;
}

const host = nonLoopbackIPv4();
if (!host) {
  console.log("SKIP: no non-loopback IPv4 interface is available on this machine.");
  process.exit(0);
}

const proxy = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    received.push({
      path: req.url,
      authorization: req.headers.authorization,
      model: (() => {
        try {
          return JSON.parse(body).model;
        } catch {
          return null;
        }
      })(),
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }));
  });
});

await new Promise((r) => proxy.listen(0, host, r));
const centralUrl = `http://${host}:${proxy.address().port}`;

let failures = 0;
const check = (label, ok, detail = "") => {
  console.log(`  ${ok ? "[PASS]" : "[FAIL]"} ${label}${detail ? " - " + detail : ""}`);
  if (!ok) failures += 1;
};

/** Mirrors the patched main.mjs: resolve, then decide what local work to skip. */
function bootApp({ isPackaged, defaultCentralUrl, env = {} }) {
  const endpoint = resolveProxyEndpoint({ isPackaged, defaultCentralUrl, env });
  const actions = [];
  actions.push(endpoint.startLocalProxy ? "docker compose up -d" : "skipped local docker");
  if (!endpoint.isLocal) actions.push("skipped docker config seeding");
  return { endpoint, actions };
}

/** Mirrors verifyLiteLLMKey: probe the resolved endpoint with the virtual key. */
async function verifyKey(endpoint, key) {
  const res = await fetch(endpoint.chatCompletionsUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "NLight-flash", messages: [{ role: "user", content: "ping" }] }),
  });
  return res.status;
}

console.log(`fake central proxy bound to ${host} (non-loopback)\n`);

console.log("=== MODE 1: packaged customer client (central proxy) ===");
const packaged = bootApp({ isPackaged: true, defaultCentralUrl: centralUrl });
check("resolves to the central proxy", packaged.endpoint.baseUrl === centralUrl, packaged.endpoint.baseUrl);
check("mode is 'central'", packaged.endpoint.mode === "central", packaged.endpoint.mode);
check("does NOT start the local docker stack", !packaged.actions.includes("docker compose up -d"));
check("skips docker config seeding", packaged.actions.includes("skipped docker config seeding"));

const status = await verifyKey(packaged.endpoint, VIRTUAL_KEY);
check("key verification reaches the proxy", status === 200, `HTTP ${status}`);
check("proxy received exactly one call", received.length === 1, `count=${received.length}`);
check(
  "the virtual key was presented to the proxy",
  received[0]?.authorization === `Bearer ${VIRTUAL_KEY}`,
  received[0]?.authorization ? "present" : "missing",
);
check("the pinned model was requested", received[0]?.model === "NLight-flash", received[0]?.model);
check("no provider key was involved anywhere", !JSON.stringify(received).includes("deepseek"));

console.log("\n=== MODE 2: developer checkout (local proxy) ===");
const dev = bootApp({ isPackaged: false });
check("resolves to localhost:4000", dev.endpoint.baseUrl === "http://localhost:4000", dev.endpoint.baseUrl);
check("mode is 'local'", dev.endpoint.mode === "local");
check("DOES start the local docker stack", dev.actions.includes("docker compose up -d"));

console.log("\n=== MODE 3: a build with no endpoint must refuse to start ===");
let refused = false;
let message = "";
try {
  bootApp({ isPackaged: true, defaultCentralUrl: "" });
} catch (err) {
  refused = true;
  message = err.message;
}
check("throws instead of silently serving nothing", refused, message.slice(0, 58));
check("the message says how to fix it", /NLIGHT_LITELLM_BASE_URL|nlight-endpoint\.json/.test(message));

console.log("\n=== MODE 4: TLS warning for plain http to a remote host ===");
const insecure = bootApp({ isPackaged: true, defaultCentralUrl: "http://203.0.113.9:4000" });
check("flags insecure transport", insecure.endpoint.insecureTransport === true);

console.log("\n=== MODE 5: env override wins over a configured default ===");
const overridden = bootApp({
  isPackaged: true,
  defaultCentralUrl: "https://ignored.nlight.test",
  env: { NLIGHT_LITELLM_BASE_URL: "https://staging.nlight.test" },
});
check("env override applied", overridden.endpoint.baseUrl === "https://staging.nlight.test");
check("reported source is 'env'", overridden.endpoint.from === "env", overridden.endpoint.from);

proxy.close();
console.log(`\nRESULT: ${failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED"}`);
process.exit(failures === 0 ? 0 : 1);
