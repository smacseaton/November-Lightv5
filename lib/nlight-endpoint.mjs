/**
 * Which LiteLLM proxy the desktop app talks to, and how that choice was made.
 *
 * A packaged client holds only a NLight *virtual* key. That key is minted by —
 * and only meaningful to — NLight's central proxy; DeepSeek has never heard of
 * it. So a shipped app must resolve to the central proxy, while a developer
 * running this repo needs the local docker proxy on localhost:4000.
 *
 * The endpoint used to be a hardcoded `http://localhost:4000`. That made the
 * packaged case impossible: every customer request went to a proxy on the
 * customer's own machine, presenting a key only the central proxy accepts, so
 * nothing could be served. It also meant no usage was ever recorded centrally,
 * which billing depends on.
 *
 * Resolution is therefore explicit, ordered, and announced — so a misconfigured
 * build fails loudly at boot instead of silently serving nothing. Callers use
 * `startLocalProxy` to decide whether to bring up the local docker stack at all.
 */

export const LOCAL_PROXY_URL = "http://localhost:4000";

/** Build-time override. Read by main.mjs; the canonical way to point a release at NLight. */
export const PROXY_ENV_VAR = "NLIGHT_LITELLM_BASE_URL";

/** Runtime override, beside the app's other userData files. No rebuild needed. */
export const PROXY_CONFIG_FILENAME = "nlight-endpoint.json";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PROXY_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Canonical form of a proxy base URL, or null if it cannot be used.
 * Trailing slashes are stripped so appending a path never yields `//`.
 */
export function normalizeBaseUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (!PROXY_PROTOCOLS.has(url.protocol)) return null;
  if (!url.hostname) return null;

  return url.href.replace(/\/+$/, "");
}

/** True when the URL points at a proxy on this same machine. */
export function isLoopbackBaseUrl(baseUrl) {
  try {
    return LOOPBACK_HOSTNAMES.has(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

function unusableValue(source, value) {
  return new Error(
    `${source} is set to ${JSON.stringify(value)}, which is not a usable http(s) URL. ` +
      `Fix it or remove it — falling back silently would hide the mistake.`,
  );
}

/**
 * Resolve the proxy endpoint.
 *
 * Order: environment → userData config file → (packaged ? central : localhost).
 * An explicitly set but unusable value throws rather than falling through.
 *
 * @returns {{
 *   baseUrl: string, mode: "local" | "central", from: string,
 *   isLocal: boolean, startLocalProxy: boolean, insecureTransport: boolean,
 *   chatCompletionsUrl: string, modelsUrl: string,
 * }}
 */
export function resolveProxyEndpoint({
  env = {},
  config = null,
  isPackaged = false,
  defaultCentralUrl = "",
} = {}) {
  let baseUrl = null;
  let from = null;

  const envValue = env[PROXY_ENV_VAR];
  if (typeof envValue === "string" && envValue.trim()) {
    baseUrl = normalizeBaseUrl(envValue);
    if (!baseUrl) throw unusableValue(`$${PROXY_ENV_VAR}`, envValue);
    from = "env";
  }

  if (!baseUrl) {
    const configValue = config?.liteLLMBaseUrl;
    if (typeof configValue === "string" && configValue.trim()) {
      baseUrl = normalizeBaseUrl(configValue);
      if (!baseUrl) {
        throw unusableValue(`${PROXY_CONFIG_FILENAME} liteLLMBaseUrl`, configValue);
      }
      from = "config";
    }
  }

  if (!baseUrl) {
    if (isPackaged) {
      baseUrl = normalizeBaseUrl(defaultCentralUrl);
      if (!baseUrl) {
        throw new Error(
          "No NLight proxy endpoint is configured for this build, so it cannot serve requests. " +
            `Set ${PROXY_ENV_VAR} when building, or write ${PROXY_CONFIG_FILENAME} ` +
            `with a "liteLLMBaseUrl" value before launch.`,
        );
      }
      from = "default-central";
    } else {
      baseUrl = LOCAL_PROXY_URL;
      from = "dev-default";
    }
  }

  const isLocal = isLoopbackBaseUrl(baseUrl);

  return {
    baseUrl,
    from,
    isLocal,
    mode: isLocal ? "local" : "central",
    startLocalProxy: isLocal,
    insecureTransport: !isLocal && new URL(baseUrl).protocol === "http:",
    chatCompletionsUrl: `${baseUrl}/v1/chat/completions`,
    modelsUrl: `${baseUrl}/v1/models`,
  };
}
