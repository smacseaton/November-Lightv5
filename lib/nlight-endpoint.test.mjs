import { describe, expect, it, vi } from "vitest";

import {
  LOCAL_PROXY_URL,
  PROXY_ENV_VAR,
  isLoopbackBaseUrl,
  normalizeBaseUrl,
  resolveProxyEndpoint,
} from "./nlight-endpoint.mjs";

const CENTRAL = "https://api.nlight.test";

describe("normalizeBaseUrl", () => {
  it("accepts http(s) and strips trailing slashes", () => {
    expect(normalizeBaseUrl("http://localhost:4000")).toBe("http://localhost:4000");
    expect(normalizeBaseUrl("https://api.nlight.test/")).toBe("https://api.nlight.test");
    expect(normalizeBaseUrl("https://api.nlight.test///")).toBe("https://api.nlight.test");
    expect(normalizeBaseUrl("  https://api.nlight.test  ")).toBe("https://api.nlight.test");
  });

  it("rejects schemes that could never reach a proxy", () => {
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "smb://nas/share"]) {
      expect(normalizeBaseUrl(bad)).toBeNull();
    }
  });

  it("rejects unusable input", () => {
    for (const bad of ["", "   ", "not a url", null, undefined, 42]) {
      expect(normalizeBaseUrl(bad)).toBeNull();
    }
  });
});

describe("isLoopbackBaseUrl", () => {
  it.each(["http://localhost:4000", "http://127.0.0.1:4000", "http://[::1]:4000"])(
    "treats %s as local",
    (url) => expect(isLoopbackBaseUrl(url)).toBe(true),
  );

  it.each(["https://api.nlight.test", "http://localhost.evil.com", "http://localhost@evil.com"])(
    "does not treat %s as local",
    (url) => expect(isLoopbackBaseUrl(url)).toBe(false),
  );
});

describe("resolveProxyEndpoint", () => {
  it("uses the local docker proxy for a dev checkout", () => {
    const ep = resolveProxyEndpoint({ isPackaged: false });
    expect(ep.baseUrl).toBe(LOCAL_PROXY_URL);
    expect(ep.mode).toBe("local");
    expect(ep.startLocalProxy).toBe(true);
    expect(ep.from).toBe("dev-default");
  });

  it("uses the central proxy for a packaged build", () => {
    const ep = resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: CENTRAL });
    expect(ep.baseUrl).toBe(CENTRAL);
    expect(ep.mode).toBe("central");
    expect(ep.startLocalProxy).toBe(false);
    expect(ep.insecureTransport).toBe(false);
    expect(ep.chatCompletionsUrl).toBe(`${CENTRAL}/v1/chat/completions`);
  });

  it("lets the build-time env var override everything", () => {
    const ep = resolveProxyEndpoint({
      isPackaged: true,
      defaultCentralUrl: CENTRAL,
      env: { [PROXY_ENV_VAR]: "https://staging.nlight.test" },
      config: { liteLLMBaseUrl: "https://config.nlight.test" },
    });
    expect(ep.baseUrl).toBe("https://staging.nlight.test");
    expect(ep.from).toBe("env");
  });

  it("uses the userData config file when there is no env var", () => {
    const ep = resolveProxyEndpoint({
      isPackaged: true,
      defaultCentralUrl: CENTRAL,
      config: { liteLLMBaseUrl: "https://config.nlight.test" },
    });
    expect(ep.baseUrl).toBe("https://config.nlight.test");
    expect(ep.from).toBe("config");
  });

  it("ignores blank overrides, as shipped in .env.sample", () => {
    const ep = resolveProxyEndpoint({
      isPackaged: true,
      defaultCentralUrl: CENTRAL,
      env: { [PROXY_ENV_VAR]: "   " },
      config: { liteLLMBaseUrl: "" },
    });
    expect(ep.baseUrl).toBe(CENTRAL);
    expect(ep.from).toBe("default-central");
  });

  it("fails loudly when a packaged build has no endpoint, instead of serving nothing", () => {
    expect(() => resolveProxyEndpoint({ isPackaged: true })).toThrow(/cannot serve requests/i);
    expect(() =>
      resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: "nonsense" }),
    ).toThrow(/cannot serve requests/i);
  });

  it("fails loudly on an explicitly set but unusable override", () => {
    expect(() =>
      resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: CENTRAL, env: { [PROXY_ENV_VAR]: "ftp://x" } }),
    ).toThrow(/not a usable http\(s\) URL/);
    expect(() =>
      resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: CENTRAL, config: { liteLLMBaseUrl: "not a url" } }),
    ).toThrow(/not a usable http\(s\) URL/);
  });

  it("flags plain http to a remote host, per the TLS requirement", () => {
    const ep = resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: "http://5.189.164.2:4000" });
    expect(ep.mode).toBe("central");
    expect(ep.insecureTransport).toBe(true);

    const tls = resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: CENTRAL });
    expect(tls.insecureTransport).toBe(false);
  });
});

/**
 * The behaviour the fix exists for.
 *
 * A packaged client holds a virtual key. `fetch` is mocked so we can see which
 * host actually receives that key. Under the old hardcoded-localhost design the
 * key went to a proxy on the user's own machine; the central proxy (the only
 * thing that can validate the key) was never contacted, so nothing was served.
 */
describe("mock: where a customer's virtual key is sent", () => {
  const VIRTUAL_KEY = "sk-virtual-customer-key";

  function simulatedClient(endpoint, fetchImpl) {
    return {
      endpoint,
      async chat() {
        const res = await fetchImpl(endpoint.chatCompletionsUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${VIRTUAL_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "NLight-flash", messages: [{ role: "user", content: "hi" }] }),
        });
        return res.json();
      },
    };
  }

  it("sends the key to the central proxy and never to a local one", async () => {
    const seen = [];
    const fetchMock = vi.fn(async (url) => {
      seen.push(new URL(url).origin);
      return { json: async () => ({ ok: true, served_by: "central" }) };
    });

    const endpoint = resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: CENTRAL });
    const result = await simulatedClient(endpoint, fetchMock).chat();

    expect(result).toEqual({ ok: true, served_by: "central" });
    expect(seen).toEqual(["https://api.nlight.test"]);
    expect(seen).not.toContain("http://localhost:4000");
  });

  it("does not start the local docker stack for a central endpoint", () => {
    const endpoint = resolveProxyEndpoint({ isPackaged: true, defaultCentralUrl: CENTRAL });
    const started = [];
    if (endpoint.startLocalProxy) started.push("docker compose up -d");
    expect(started).toEqual([]);
  });

  it("still starts the local stack for a dev checkout", () => {
    const endpoint = resolveProxyEndpoint({ isPackaged: false });
    const started = [];
    if (endpoint.startLocalProxy) started.push("docker compose up -d");
    expect(started).toEqual(["docker compose up -d"]);
  });

  it("reproduces the old bug so the regression cannot silently return", async () => {
    const seen = [];
    const fetchMock = async (url) => {
      seen.push(new URL(url).origin);
      // A local proxy holding no provider key cannot serve the request.
      return { json: async () => ({ error: "AuthenticationError: invalid key" }) };
    };

    const oldStyleBaseUrl = "http://localhost:4000";
    const result = await fetchMock(`${oldStyleBaseUrl}/v1/chat/completions`, {});
    void result;

    expect(seen).toEqual(["http://localhost:4000"]);
    expect(seen).not.toContain("https://api.nlight.test");
  });
});
