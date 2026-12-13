// Reads an OpenAI-compatible chat completion reply. Pure, so `node --test` can load it.
// 9router streams SSE unless told otherwise, and upstream sometimes answers 200
// with a "model retired" notice instead of a real reply; both are handled here.

export class AiError extends Error {
  // Explicit field: node --experimental-strip-types rejects parameter properties.
  code: "bad_body" | "empty_reply" | "model_unavailable";
  constructor(code: AiError["code"]) {
    super(code);
    this.code = code;
  }
}

const UNAVAILABLE = /no longer (available|supported)|please switch to/i;

/** Joins choices[].delta.content from "data:" lines, skipping [DONE]. */
function parseSse(raw: string): string {
  let text = "";
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    for (const c of JSON.parse(data).choices ?? []) text += c?.delta?.content ?? "";
  }
  return text;
}

/** Returns the reply text; throws AiError after logging status, model and a body excerpt. */
export async function readCompletion(res: Response): Promise<string> {
  const raw = await res.text();
  const fail = (code: "bad_body" | "empty_reply"): never => {
    const model = raw.match(/"model"\s*:\s*"([^"]*)"/)?.[1] ?? "?";
    console.error(`[AI] parse failed (${code}) status=${res.status} model=${model} body=${raw.slice(0, 300)}`);
    throw new AiError(code);
  };

  let text: unknown;
  try {
    const sse =
      (res.headers.get("content-type") || "").includes("text/event-stream") ||
      raw.trimStart().startsWith("data:");
    text = sse ? parseSse(raw) : JSON.parse(raw)?.choices?.[0]?.message?.content;
  } catch {
    fail("bad_body");
  }
  if (typeof text !== "string" || !text.trim()) fail("empty_reply");

  if (UNAVAILABLE.test(text as string)) {
    console.error(`[AI] upstream model unavailable: ${(text as string).slice(0, 300)}`);
    throw new AiError("model_unavailable");
  }
  return text as string;
}
