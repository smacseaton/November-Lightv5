import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  KEY_CHECK_MAX_TOKENS,
  extractReplyText,
  verifyVirtualKey,
} from "./nlight-keycheck.mjs";

const VALID_KEY = "sk-virtual-customer-key";
const MODEL = "NLight-flash";

/** Requests the fake proxy saw, so we can assert the wire shape. */
const received = [];

/** Answer with prose; reject a model the proxy does not serve. */
const proseReply = (req, res, parsed) => {
  if (parsed?.model !== MODEL) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "no such model" } }));
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }));
};

let replyFor = (req, res, parsed) => {
  if (req.headers.authorization !== `Bearer ${VALID_KEY}`) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid key" } }));
    return;
  }
  proseReply(req, res, parsed);
};

/** Run `body` with a one-off reply handler, restoring the default afterwards. */
async function withReply(reply, body) {
  const previous = replyFor;
  replyFor = reply;
  try {
    return await body();
  } finally {
    replyFor = previous;
  }
}

/** A 200 reply whose body carries no usable text. */
function emptyReply(res, message = { content: "", reasoning_content: "" }) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message, finish_reason: "length" }] }));
}

/**
 * A real HTTP server standing in for LiteLLM. Not a mock: the module under test
 * makes a genuine fetch over a genuine socket, which is the only way to cover
 * the timeout, status-code and body-parsing paths together.
 */
let server;
let chatCompletionsUrl;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = null;
      }
      received.push({
        path: req.url,
        authorization: req.headers.authorization,
        model: parsed?.model,
        maxTokens: parsed?.max_tokens,
      });
      replyFor(req, res, parsed);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  chatCompletionsUrl = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

function verify(key = VALID_KEY, overrides = {}) {
  return verifyVirtualKey({ chatCompletionsUrl, key, model: MODEL, ...overrides });
}

describe("extractReplyText", () => {
  it("treats reasoning-only replies as non-empty", () => {
    const reply = extractReplyText({
      choices: [{ message: { content: "", reasoning_content: "thinking..." } }],
    });
    expect(reply.isEmpty).toBe(false);
    expect(reply.reasoning).toBe("thinking...");
  });

  it("reports an empty message as empty", () => {
    for (const payload of [
      { choices: [{ message: { content: "" } }] },
      { choices: [{ message: {} }] },
      { choices: [] },
      {},
      null,
    ]) {
      expect(extractReplyText(payload).isEmpty).toBe(true);
    }
  });

  it("ignores whitespace-only content", () => {
    expect(extractReplyText({ choices: [{ message: { content: "  \n " } }] }).isEmpty).toBe(true);
  });
});

describe("verifyVirtualKey", () => {
  it("accepts a valid key and a real reply", async () => {
    await expect(verify()).resolves.toMatchObject({ ok: true, code: "ok" });
  });

  it("sends a realistic token budget, not the one-token budget that broke this", async () => {
    received.length = 0;
    await verify();
    expect(received).toHaveLength(1);
    expect(received[0].path).toBe("/v1/chat/completions");
    expect(received[0].authorization).toBe(`Bearer ${VALID_KEY}`);
    expect(received[0].model).toBe(MODEL);
    expect(received[0].maxTokens).toBe(KEY_CHECK_MAX_TOKENS);
    expect(received[0].maxTokens).toBeGreaterThan(1);
  });

  it("rejects a wrong key", async () => {
    await expect(verify("sk-wrong")).resolves.toMatchObject({
      ok: false,
      code: "invalid_key",
    });
  });

  // The regression this module exists for: a reasoning model spends a tiny
  // budget thinking, and LiteLLM answers 200 with no content. That is not a
  // usable key check, so it must fail loudly instead of passing.
  it("rejects HTTP 200 with an empty reply instead of calling it success", async () => {
    await withReply((req, res) => emptyReply(res), async () => {
      const result = await verify();
      expect(result.ok).toBe(false);
      expect(result.code).toBe("empty_reply");
      expect(result.error).toMatch(/empty/i);
    });
  });

  it("accepts a reasoning-only reply, which is a legitimate answer", async () => {
    await withReply(
      (req, res) => emptyReply(res, { content: "", reasoning_content: "reasoned" }),
      async () => {
        await expect(verify()).resolves.toMatchObject({ ok: true, code: "ok" });
      },
    );
  });

  it("reports a server error as an http_error", async () => {
    await withReply(
      (req, res) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "boom" }));
      },
      async () => {
        await expect(verify()).resolves.toMatchObject({ ok: false, code: "http_error" });
      },
    );
  });

  it("reports an unreadable body rather than pretending success", async () => {
    await withReply(
      (req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>proxy error page</html>");
      },
      async () => {
        await expect(verify()).resolves.toMatchObject({ ok: false, code: "bad_response" });
      },
    );
  });

  it("reports an unreachable proxy", async () => {
    const result = await verifyVirtualKey({
      chatCompletionsUrl: "http://127.0.0.1:9/v1/chat/completions",
      key: VALID_KEY,
      model: MODEL,
      timeoutMs: 2000,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("unreachable");
  });

  it("times out instead of hanging on a stalled proxy", async () => {
    await withReply(
      () => {}, // accept the request and never answer
      async () => {
        const result = await verify(VALID_KEY, { timeoutMs: 300 });
        expect(result.ok).toBe(false);
        expect(result.code).toBe("unreachable");
      },
    );
  });

  it("rejects an empty key without calling the proxy", async () => {
    received.length = 0;
    await expect(verify("   ")).resolves.toMatchObject({ ok: false, code: "invalid_key" });
    expect(received).toHaveLength(0);
  });

  it("reports a missing endpoint", async () => {
    await expect(
      verifyVirtualKey({ chatCompletionsUrl: "", key: VALID_KEY, model: MODEL }),
    ).resolves.toMatchObject({ ok: false, code: "no_endpoint" });
  });
});
