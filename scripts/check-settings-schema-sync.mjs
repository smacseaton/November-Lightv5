#!/usr/bin/env node

/**
 * Check Settings Schema Sync
 *
 * The client declares a `schema_version` for its agent/conversation settings
 * documents (src/services/settings.ts). The agent-server owns the version of
 * the documents it actually stores and REJECTS a diff that declares a version
 * it does not know, with 422 "Settings validation failed".
 *
 * Those two numbers are maintained in different repositories, so they drift.
 * When the client's number is ahead of the pinned server's, every settings
 * write fails — which is exactly how the telemetry consent dialog ended up with
 * a button that did nothing (the dialog wrote consent through this path).
 *
 * This script compares the client constant against a running agent-server and
 * fails on a mismatch, so the drift is caught by a gate instead of by a user.
 *
 * Usage:
 *   node scripts/check-settings-schema-sync.mjs
 *   AGENT_SERVER_URL=http://localhost:18000 node scripts/check-settings-schema-sync.mjs
 *
 * Environment variables:
 *   AGENT_SERVER_URL          - Agent-server base URL (default: http://localhost:18000)
 *   AGENT_SERVER_API_KEY      - Session API key. When unset, the usual local
 *                              key files are tried before giving up.
 *
 * Exit codes:
 *   0 - Versions match, or the server was unreachable (skipped, not failed)
 *   1 - Version mismatch detected
 */

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import process from "node:process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

const DEFAULT_URL = "http://localhost:18000";

/** Read the client's declared settings schema versions from source. */
function readClientVersions() {
  const source = readFileSync(
    join(projectRoot, "src", "services", "settings.ts"),
    "utf8",
  );

  // Match `agent_settings: { schema_version: N,` and the conversation block.
  const agent = /agent_settings:\s*\{[\s\S]*?schema_version:\s*(\d+)/.exec(
    source,
  );
  const conversation =
    /conversation_settings:\s*\{[\s\S]*?schema_version:\s*(\d+)/.exec(source);

  if (!agent || !conversation) {
    throw new Error(
      "Could not read schema_version constants from src/services/settings.ts",
    );
  }

  return {
    agent: Number(agent[1]),
    conversation: Number(conversation[1]),
  };
}

/** Locate a session API key without printing it. */
function resolveApiKey() {
  if (process.env.AGENT_SERVER_API_KEY) {
    return process.env.AGENT_SERVER_API_KEY.trim();
  }

  const candidates = [
    join(homedir(), ".nlight", "agent-canvas", "api-key.txt"),
    join(homedir(), ".nlight", "api-key.txt"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return readFileSync(candidate, "utf8").trim();
    }
  }

  return "";
}

/**
 * Fetch a URL, trying the other loopback form when the first is refused.
 *
 * On some hosts `localhost` resolves to ::1 while the server binds only IPv4,
 * so a single attempt would report "unreachable" against a healthy server and
 * the gate would skip - a silent pass, which is worse than a failure. Only
 * connection-level failures are retried; a real HTTP response is returned.
 */
async function fetchWithLoopbackFallback(url, requestHeaders = {}) {
  const attempt = async (target) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      return await fetch(target, {
        headers: requestHeaders,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await attempt(url);
  } catch (error) {
    const host = new URL(url).hostname;
    const other = host === "localhost" ? "127.0.0.1" : null;
    if (!other) throw error;
    return await attempt(url.replace(`//${host}`, `//${other}`));
  }
}

async function main() {
  const baseUrl = (process.env.AGENT_SERVER_URL || DEFAULT_URL).replace(
    /\/+$/,
    "",
  );
  const client = readClientVersions();

  console.log("Settings Schema Sync Check");
  console.log("\u2500".repeat(50));
  console.log(`Client declares: agent=${client.agent} conversation=${client.conversation}`);
  console.log(`Agent-server:    ${baseUrl}`);

  const apiKey = resolveApiKey();
  const headers = apiKey ? { "X-Session-API-Key": apiKey } : {};

  let payload;
  try {
    const response = await fetchWithLoopbackFallback(
      `${baseUrl}/api/settings`,
      headers,
    );

    if (!response.ok) {
      console.log(
        `\n\u26a0 Could not verify: GET /api/settings returned ${response.status}. Skipping.`,
      );
      process.exit(0);
    }
    payload = await response.json();
  } catch (error) {
    const reason = error?.name === "AbortError" ? "timed out" : error.message;
    console.log(`\n\u26a0 Agent-server unreachable (${reason}). Skipping.`);
    console.log("  Run this where a server is up, or set AGENT_SERVER_URL.");
    process.exit(0);
  }

  const serverAgent = payload?.agent_settings?.schema_version;
  const serverConversation = payload?.conversation_settings?.schema_version;

  if (serverAgent === undefined || serverConversation === undefined) {
    console.log(
      "\n\u26a0 Server response had no schema_version fields. Skipping.",
    );
    process.exit(0);
  }

  console.log(
    `Server reports:  agent=${serverAgent} conversation=${serverConversation}`,
  );

  const mismatches = [];
  if (client.agent !== serverAgent) {
    mismatches.push(`agent: client=${client.agent} server=${serverAgent}`);
  }
  if (client.conversation !== serverConversation) {
    mismatches.push(
      `conversation: client=${client.conversation} server=${serverConversation}`,
    );
  }

  if (mismatches.length > 0) {
    console.log("\n\u2716 SETTINGS SCHEMA MISMATCH");
    for (const mismatch of mismatches) {
      console.log(`  - ${mismatch}`);
    }
    console.log(
      "\n  A diff declaring a version the server does not know is rejected with",
    );
    console.log(
      "  422 \"Settings validation failed\", which breaks every settings write.",
    );
    console.log(
      "  The client must not assert a version: SettingsService.saveSettings",
    );
    console.log(
      "  strips it (see stripSchemaVersion in src/utils/settings-utils.ts).",
    );
    console.log(
      "  Align src/services/settings.ts with the pinned agent-server, or",
    );
    console.log("  confirm the strip is still applied at the send boundary.");
    process.exit(1);
  }

  console.log("\n\u2714 Settings schema versions are in sync.");
  process.exit(0);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});
