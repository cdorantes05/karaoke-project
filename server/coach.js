// The AI vocal coach behind POST /api/coach, run by the Vite dev server (see vite.config.js) so
// the API key stays on this machine and never reaches the browser. The browser sends only the
// run's numbers and lyric lines (coachRequest in src/melody/results.js); this asks Claude, through
// Harvard's HUIT Bedrock gateway, for 2-3 sentences of tips and sends back { tips }.

import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";
import { coachPrompt } from "../src/melody/results.js";

const MAX_BODY = 8 * 1024; // the request is a few hundred bytes; anything bigger isn't ours

/** The coach's client, or null when .env has no HUIT Bedrock key. */
export function coachClient(env) {
  const key = env.HUIT_BEDROCK_API_KEY;
  const base = env.HUIT_BEDROCK_BASE_URL;
  if (!key || !base) return null;
  return {
    model: env.HUIT_BEDROCK_MODEL || "us.anthropic.claude-sonnet-4-6",
    // The gateway is a Bedrock runtime endpoint under /v2 that takes the portal key as a bearer token.
    client: new AnthropicBedrock({ baseURL: `${base.replace(/\/+$/, "")}/v2`, apiKey: key, maxRetries: 1, timeout: 20_000 }),
  };
}

/** Ask the coach. Returns the tips as plain text, or null if it declined or said nothing. */
export async function coach({ client, model }, request) {
  const response = await client.messages.create({
    model,
    max_tokens: 400,
    messages: [{ role: "user", content: coachPrompt(request) }],
  });
  if (response.stop_reason === "refusal") return null;
  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim();
  return text || null;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) reject(new Error("too large"));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}

/** Connect-style middleware for POST /api/coach. */
export function coachMiddleware(env) {
  const coachApi = coachClient(env);
  return async (req, res, next) => {
    if (req.url !== "/api/coach") return next();
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    if (!coachApi) return send(res, 503, { error: "No HUIT_BEDROCK_API_KEY in .env, so the coach is off." });
    let request;
    try {
      request = await readJson(req);
      if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("not an object");
    } catch {
      return send(res, 400, { error: "Expected a JSON object." });
    }
    try {
      const tips = await coach(coachApi, request);
      send(res, tips ? 200 : 502, tips ? { tips } : { error: "The coach had nothing to say." });
    } catch (err) {
      // Never log the request headers: they carry the key.
      console.warn(`[coach] request failed: ${err?.status ?? ""} ${err?.name ?? "Error"}`);
      send(res, 502, { error: "The coach couldn't be reached." });
    }
  };
}
