/**
 * NLight telemetry isolation.
 *
 * NLight customers' activity must not be reported to OpenHands. Left alone, the
 * agent-canvas stack ships three independent emitters that all default to
 * OpenHands' PostHog project:
 *
 *   1. frontend      - `config/defaults.json` carries the upstream PostHog key,
 *                      so the built bundle reaches `z.openhands.dev` unless the
 *                      app hard-disables it at runtime.
 *   2. agent-server  - `buildAgentServerTelemetryEnv()` (scripts/dev-safe.mjs)
 *                      defaults `OH_TELEMETRY_EXPORTER=posthog` and points
 *                      `OH_TELEMETRY_POSTHOG_API_KEY` at the same key.
 *   3. automation    - `buildAutomationTelemetryEnv()`
 *                      (scripts/dev-with-automation.mjs) defaults
 *                      `AUTOMATION_POSTHOG_API_KEY` to the same key.
 *
 * Each honours the same documented opt-out, and every child process is spawned
 * with `{ ...process.env }`, so setting these three variables before the stack
 * starts disables all three from one place:
 *
 *   DO_NOT_TRACK=1                    -> agent-server telemetry env is empty
 *   VITE_DO_NOT_TRACK=1               -> automation telemetry env is empty
 *   AGENT_CANVAS_DISABLE_TELEMETRY=1  -> static-server injects
 *                                        `window.__AGENT_CANVAS_DO_NOT_TRACK__ = true`,
 *                                        which makes `isTelemetryHardDisabled()`
 *                                        true in `#/services/telemetry`, so the
 *                                        PostHog SDK is never initialized and
 *                                        even the pre-consent install event
 *                                        cannot be sent.
 *
 * Pure and dependency-free so it can be unit-tested without Electron.
 */

/** Environment variables that must be set to sever OpenHands telemetry. */
export const NLIGHT_TELEMETRY_ISOLATION_ENV = Object.freeze({
  DO_NOT_TRACK: "1",
  VITE_DO_NOT_TRACK: "1",
  AGENT_CANVAS_DISABLE_TELEMETRY: "1",
});

/**
 * Apply the telemetry isolation variables onto an environment object.
 *
 * Mutates and returns `env` so callers can pass `process.env` directly. The
 * caller decides whether isolation is wanted; see `main.mjs`.
 *
 * @param {Record<string, string | undefined>} [env] - Target environment (defaults to process.env).
 * @returns {Record<string, string | undefined>} The same object, for assertions.
 */
export function applyTelemetryIsolation(env = process.env) {
  Object.assign(env, NLIGHT_TELEMETRY_ISOLATION_ENV);
  return env;
}

/**
 * Whether an environment object already reflects full telemetry isolation.
 * Used by tests and diagnostics; every variable must be exactly "1", because
 * the launchers compare with strict equality (`=== "1"`).
 *
 * @param {Record<string, string | undefined>} [env] - Environment to inspect.
 * @returns {boolean}
 */
export function isTelemetryIsolationActive(env = process.env) {
  return Object.entries(NLIGHT_TELEMETRY_ISOLATION_ENV).every(
    ([key, value]) => env[key] === value,
  );
}
