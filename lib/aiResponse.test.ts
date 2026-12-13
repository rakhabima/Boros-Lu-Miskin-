import { test } from "node:test";
import assert from "node:assert/strict";
import { readCompletion, AiError } from "./aiResponse.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("plain JSON completion", async () => {
  const res = json({ model: "parse-struk", choices: [{ message: { content: '{"total":6000}' } }] });
  assert.equal(await readCompletion(res), '{"total":6000}');
});

test("SSE completion joins delta.content and ignores [DONE]", async () => {
  const sse = [
    'data: {"id":"1","model":"parse-struk","choices":[{"delta":{"role":"assistant"}}]}',
    'data: {"id":"1","choices":[{"delta":{"content":"{\\"total\\":"}}]}',
    "",
    'data: {"id":"1","choices":[{"delta":{"content":"6000}"}}]}',
    "data: [DONE]",
    ""
  ].join("\n");
  // No event-stream content-type: the "data:" prefix alone must be enough.
  const res = new Response(sse, { headers: { "content-type": "application/json" } });
  assert.equal(await readCompletion(res), '{"total":6000}');
});

test("model-unavailable notice is an upstream error", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const res = json({
    choices: [{ message: { content: "Gemini 3.5 Flash is no longer available. Please switch to ..." } }]
  });
  await assert.rejects(readCompletion(res), (e: AiError) => e.code === "model_unavailable");
  assert.match(String(log.mock.calls[0].arguments[0]), /^\[AI\] upstream model unavailable: Gemini/);
});

test("garbage body logs status, model and a 300-char excerpt", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const raw = '<html>"model":"kiro-x"' + "x".repeat(1000);
  await assert.rejects(readCompletion(new Response(raw, { status: 200 })), (e: AiError) => e.code === "bad_body");
  const msg = String(log.mock.calls[0].arguments[0]);
  assert.match(msg, /status=200 model=kiro-x body=<html>/);
  assert.ok(msg.length < 400);
});
