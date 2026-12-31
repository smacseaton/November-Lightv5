/**
 * Validate a customer's NLight virtual key against the LiteLLM proxy.
 *
 * The check this replaces posted `max_tokens: 1` and treated any HTTP 200 as
 * success. Both halves are wrong for the models NLight actually serves:
 * `deepseek-flash` and `GLM-4.6V-Flash` are *reasoning* models, so a tiny budget
 * is consumed entirely by reasoning and the reply arrives as HTTP 200 with an
 * EMPTY `content`. The old check therefore accepted a key it had never really
 * exercised - and, worse, reported a broken completion path as healthy.
 *
 * So: give the model room to answer, and require an actual reply body before
 * declaring success. `reasoning_content` counts as a reply, because a reasoning
 * model may legitimately spend its whole visible budget before emitting prose.
 */

/** Enough budget for a reasoning model to finish thinking and answer. */
export const KEY_CHECK_MAX_TOKENS = 256;

export const KEY_CHECK_TIMEOUT_MS = 15_000;

/** Pull the reply body out of a chat-completion payload. */
export function extractReplyText(payload) {
  const message = payload?.choices?.[0]?.message ?? {};
  const content = typeof message.content === "string" ? message.content.trim() : "";
  const reasoning =
    typeof message.reasoning_content === "string"
      ? message.reasoning_content.trim()
      : "";
  return { content, reasoning, isEmpty: !content && !reasoning };
}

/**
 * Verify a virtual key by making one real completion request.
 *
 * @returns {{ ok: boolean, code: string, error?: string }}
 *   `code` is one of: ok, invalid_key, empty_reply, http_error, bad_response,
 *   unreachable, no_endpoint.
 */
export async function verifyVirtualKey({
  chatCompletionsUrl,
  key,
  model,
  fetchImpl = globalThis.fetch,
  timeoutMs = KEY_CHECK_TIMEOUT_MS,
  maxTokens = KEY_CHECK_MAX_TOKENS,
} = {}) {
  if (!chatCompletionsUrl) {
    return { ok: false, code: "no_endpoint", error: "No NLight proxy endpoint is configured." };
  }
  if (!key || !String(key).trim()) {
    return { ok: false, code: "invalid_key", error: "Enter your NLight license key." };
  }

  let res;
  try {
    res = await fetchImpl(chatCompletionsUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      code: "unreachable",
      error: `Cannot reach the NLight proxy: ${err.message}`,
    };
  }

  if (res.status === 401 || res.status === 403) {
    return { ok: false, code: "invalid_key", error: "Invalid key. Please check your license key." };
  }
  if (res.status !== 200) {
    return { ok: false, code: "http_error", error: `The NLight proxy returned status ${res.status}.` };
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    return { ok: false, code: "bad_response", error: "The NLight proxy returned an unreadable response." };
  }

  if (extractReplyText(payload).isEmpty) {
    return {
      ok: false,
      code: "empty_reply",
      error: "The model returned an empty reply, so the key could not be verified. Please try again.",
    };
  }

  return { ok: true, code: "ok" };
}
