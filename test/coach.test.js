import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { coach, coachClient, coachMiddleware } from "../server/coach.js";

/** Call the middleware with a fake request; resolves { status, body } or "next". */
function call(middleware, { method = "POST", url = "/api/coach", body = "" } = {}) {
  return new Promise((resolve) => {
    const req = Readable.from([body]);
    Object.assign(req, { method, url });
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(data) { resolve({ status: this.statusCode, body: JSON.parse(data) }); },
    };
    middleware(req, res, () => resolve("next"));
  });
}

test("the coach is off without a key, and other routes pass through", async () => {
  assert.equal(coachClient({}), null);
  const mw = coachMiddleware({});
  assert.equal(await call(mw, { url: "/songs/index.json" }), "next");
  assert.equal((await call(mw, { method: "GET" })).status, 405);
  const off = await call(mw, { body: "{}" });
  assert.equal(off.status, 503);
});

test("with a key it builds a Bedrock client on the gateway's /v2 path", () => {
  const api = coachClient({ HUIT_BEDROCK_API_KEY: "k", HUIT_BEDROCK_BASE_URL: "https://example.test/llm/", HUIT_BEDROCK_MODEL: "m" });
  assert.equal(api.model, "m");
  assert.equal(api.client.baseURL, "https://example.test/llm/v2");
});

test("coach returns the text, and null on a refusal", async () => {
  const fake = (response) => ({ model: "m", client: { messages: { create: async () => response } } });
  const req = { title: "Twinkle", score: 70 };
  assert.equal(await coach(fake({ stop_reason: "end_turn", content: [{ type: "text", text: " Nice work. " }] }), req), "Nice work.");
  assert.equal(await coach(fake({ stop_reason: "refusal", content: [] }), req), null);
});
