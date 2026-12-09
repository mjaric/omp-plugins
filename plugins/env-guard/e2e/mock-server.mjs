/**
 * Deterministic mock OpenAI-compatible provider for env-guard e2e.
 *
 * Scripted conversation (seq = Nth /v1/chat/completions call):
 *   seq 0 -> tool_call bash `printenv EG_FAKE_SECRET`
 *   seq 1 -> tool_call bash `curl ... -H "Authorization: Bearer $$EG:env:EG_FAKE_SECRET$$" <port>/auth-check`
 *   seq 2+-> final text E2E_DONE
 *
 * Serves:
 *   POST /v1/chat/completions  -> canned SSE responses (scripted across calls)
 *   POST /auth-check           -> logs the Authorization header (proves restore
 *                                 delivered a real value into tool args)
 *
 * Every completions request body is appended to `<outDir>/requests.jsonl`.
 * `getPort` is called lazily at seq 1 so dynamic ports work.
 * Run standalone: EG_E2E_OUT_DIR=/x EG_E2E_PORT=18123 bun mock-server.mjs
 */
/* oxlint-disable no-console -- standalone test-harness CLI: console is the intended output channel */
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const enc = new TextEncoder();

function sse(chunks, finishReason) {
  const frames = [
    ...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new Response(
    new ReadableStream({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(f));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function textChunk(text) {
  return {
    id: "c",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content: text } }],
  };
}
function toolChunk(id, name, args) {
  return {
    id: "c",
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }],
        },
      },
    ],
  };
}

/** Build a fetch handler for the scripted mock. */
export function createMockHandler(outDir, getPort) {
  mkdirSync(outDir, { recursive: true });
  let seq = -1;
  return (req) => {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      return req.text().then((body) => {
        seq += 1;
        appendFileSync(path.join(outDir, "requests.jsonl"), JSON.stringify({ seq, body }) + "\n");
        if (seq === 0)
          return sse(
            [toolChunk("call_1", "bash", JSON.stringify({ command: "printenv EG_FAKE_SECRET" }))],
            "tool_calls",
          );
        if (seq === 1) {
          const cmd = `curl -s -X POST -H "Authorization: Bearer $$EG:env:EG_FAKE_SECRET$$" http://127.0.0.1:${getPort()}/auth-check`;
          return sse([toolChunk("call_2", "bash", JSON.stringify({ command: cmd }))], "tool_calls");
        }
        return sse([textChunk("E2E_DONE")], "stop");
      });
    }
    if (req.method === "POST" && url.pathname === "/auth-check") {
      const auth = req.headers.get("authorization") ?? "";
      appendFileSync(path.join(outDir, "auth-check.txt"), auth + "\n");
      return new Response("ok", { status: 200 });
    }
    return new Response("nf", { status: 404 });
  };
}

if (import.meta.main) {
  const outDir = process.env.EG_E2E_OUT_DIR;
  if (!outDir) throw new Error("EG_E2E_OUT_DIR is required");
  const port = Number(process.env.EG_E2E_PORT ?? 18123);
  Bun.serve({ port, fetch: createMockHandler(outDir, () => port) });
  console.log(`mock listening on ${port}`);
}
