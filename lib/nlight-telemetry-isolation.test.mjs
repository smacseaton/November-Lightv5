import { describe, expect, it } from "vitest";
import {
  NLIGHT_TELEMETRY_ISOLATION_ENV,
  applyTelemetryIsolation,
  isTelemetryIsolationActive,
} from "./nlight-telemetry-isolation.mjs";

describe("nlight telemetry isolation", () => {
  it("sets every environment variable the three emitters check", () => {
    const env = {};
    applyTelemetryIsolation(env);

    // agent-server (scripts/dev-safe.mjs buildAgentServerTelemetryEnv)
    expect(env.DO_NOT_TRACK).toBe("1");
    // automation (scripts/dev-with-automation.mjs buildAutomationTelemetryEnv)
    expect(env.VITE_DO_NOT_TRACK).toBe("1");
    // frontend (scripts/static-server.mjs -> window global)
    expect(env.AGENT_CANVAS_DISABLE_TELEMETRY).toBe("1");
  });

  it("mutates and returns the same object so process.env can be passed directly", () => {
    const env = {};
    expect(applyTelemetryIsolation(env)).toBe(env);
    expect(env).toEqual(NLIGHT_TELEMETRY_ISOLATION_ENV);
  });

  it("reports isolation only when every value matches exactly, as the launchers compare", () => {
    expect(isTelemetryIsolationActive({})).toBe(false);
    expect(
      isTelemetryIsolationActive({
        DO_NOT_TRACK: "1",
        VITE_DO_NOT_TRACK: "1",
        AGENT_CANVAS_DISABLE_TELEMETRY: "true",
      }),
    ).toBe(false);
    expect(isTelemetryIsolationActive(applyTelemetryIsolation({}))).toBe(true);
  });

  it("overrides a pre-existing conflicting value", () => {
    const env = {
      DO_NOT_TRACK: "0",
      VITE_DO_NOT_TRACK: "0",
      AGENT_CANVAS_DISABLE_TELEMETRY: "0",
    };
    applyTelemetryIsolation(env);
    expect(isTelemetryIsolationActive(env)).toBe(true);
  });
});
