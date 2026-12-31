/**
 * Proves NLight telemetry isolation severs all three OpenHands emitters.
 *
 * Exercises the REAL exported builders the stack actually uses - no mocks:
 *   - scripts/static-server.mjs            parseArgs()            (frontend)
 *   - scripts/dev-safe.mjs                 buildAgentServerTelemetryEnv()
 *   - scripts/dev-with-automation.mjs      buildAutomationTelemetryEnv()
 *
 * Each is run twice: with a clean environment (control - must EMIT the
 * OpenHands key, proving the check can fail) and with NLight isolation applied
 * (must emit nothing). Run: node scripts/verify-nlight-telemetry-isolation.mjs
 */
import { buildAgentServerTelemetryEnv } from "./dev-safe.mjs";
import { buildAutomationTelemetryEnv } from "./dev-with-automation.mjs";
import { parseArgs } from "./static-server.mjs";
import { applyTelemetryIsolation } from "../electron/lib/nlight-telemetry-isolation.mjs";

const OPENHANDS_KEY = "phc_kBtz5nKmxVRRQ7HtPwr2QX9eMC5j65zE86QKocVNwb4U";

let passed = 0;
let failed = 0;

function check(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ""}`);
  }
}

/** True if the object carries any OpenHands telemetry key. */
const carriesOpenHandsKey = (obj) =>
  JSON.stringify(obj).includes(OPENHANDS_KEY);

console.log("\nControl: an EXPLICITLY configured environment must still reach OpenHands");
// NLight ships no upstream PostHog key (config/defaults.json), so the controls
// supply one explicitly. This is what keeps the check able to fail: if the
// builders could not emit a key even when handed one, these would go red.
const cleanEnv = {};
const explicitEnv = { VITE_POSTHOG_API_KEY: OPENHANDS_KEY };
const cleanAgentEnv = buildAgentServerTelemetryEnv(explicitEnv);
const cleanAutomationEnv = buildAutomationTelemetryEnv(explicitEnv);
check(
  "agent-server emits an explicit PostHog key when not isolated",
  carriesOpenHandsKey(cleanAgentEnv),
  JSON.stringify(cleanAgentEnv),
);
check(
  "automation emits an explicit PostHog key when not isolated",
  carriesOpenHandsKey(cleanAutomationEnv),
  JSON.stringify(cleanAutomationEnv),
);
check(
  "frontend serves telemetry by default",
  parseArgs([], cleanEnv).disableTelemetry === false,
);

console.log("\nShipped defaults: an NLight build must carry no upstream key");
// The product's own defaults must not reach OpenHands even with NO isolation
// applied, because the key is no longer shipped at all.
const defaultAgentEnv = buildAgentServerTelemetryEnv(cleanEnv);
const defaultAutomationEnv = buildAutomationTelemetryEnv(cleanEnv);
check(
  "agent-server ships no PostHog key by default",
  !carriesOpenHandsKey(defaultAgentEnv) &&
    !defaultAgentEnv.OH_TELEMETRY_POSTHOG_API_KEY,
  JSON.stringify(defaultAgentEnv),
);
check(
  "automation ships no PostHog key by default",
  !carriesOpenHandsKey(defaultAutomationEnv) &&
    !defaultAutomationEnv.AUTOMATION_POSTHOG_API_KEY,
  JSON.stringify(defaultAutomationEnv),
);

console.log("\nIsolated: an NLight build must reach nobody");
const isolatedEnv = applyTelemetryIsolation({});
const isolatedAgentEnv = buildAgentServerTelemetryEnv(isolatedEnv);
const isolatedAutomationEnv = buildAutomationTelemetryEnv(isolatedEnv);

check(
  "agent-server enables no exporter",
  !isolatedAgentEnv.OH_TELEMETRY_EXPORTER &&
    !isolatedAgentEnv.OH_TELEMETRY_POSTHOG_API_KEY,
  JSON.stringify(isolatedAgentEnv),
);
check(
  "agent-server no longer carries the OpenHands key",
  !carriesOpenHandsKey(isolatedAgentEnv),
);
check(
  "automation telemetry env is empty",
  Object.keys(isolatedAutomationEnv).length === 0,
  JSON.stringify(isolatedAutomationEnv),
);
check(
  "automation no longer carries the OpenHands key",
  !carriesOpenHandsKey(isolatedAutomationEnv),
);
check(
  "frontend injects the hard-disable window global",
  parseArgs([], isolatedEnv).disableTelemetry === true,
);
check(
  "agent-server child is told DO_NOT_TRACK",
  isolatedEnv.DO_NOT_TRACK === "1",
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
