/**
 * env-guard end-to-end test.
 *
 * Starts an in-process deterministic mock OpenAI provider, spawns a real headless
 * `omp` session (isolated PI_CODING_AGENT_DIR profile) pointed at it with the
 * extension loaded, and asserts what actually crossed the wire:
 *
 *   A1  no raw secret value appears in ANY /v1/chat/completions request body
 *   A2  the egressed payload contains the `$$EG:env:...$$` placeholder instead
 *   A3  the mock /auth-check endpoint received the REAL bearer token (restore works)
 *   A4  the agent loop completed (exit 0, final answer E2E_DONE printed)
 *
 * Control mode (`--control`, extension NOT loaded) asserts the opposite of A1:
 * without env-guard the raw secret MUST leak to the provider. If control ever sees
 * a scrubbed payload, or the test run ever leaks, the harness has lost its teeth.
 */
/* oxlint-disable no-console -- standalone test-harness CLI: console is the intended output channel */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createMockHandler } from "./mock-server.mjs";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..", "..");
const PLUGIN_ENTRY = path.join(REPO_ROOT, "plugins/env-guard/src/index.ts");
const controlMode = process.argv.includes("--control");

// Unique per-run secrets so the run can never collide with real env values.
const hex = (n) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const rawSecret = `sk-eg-e2e-${hex(12)}`;
const dotenvSecret = `dv-eg-e2e-${hex(12)}`;

// Isolated profile + scratch project.
const root = path.join(
  tmpdir(),
  `env-guard-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
);
const agentDir = path.join(root, "agent");
const projDir = path.join(root, "proj");

mkdirSync(agentDir, { recursive: true });
mkdirSync(projDir, { recursive: true });

// Pick an explicit port (dynamic 0 would require a two-phase serve to learn it).
let server = null;
const basePort = 18200 + Math.floor(Math.random() * 900);
for (let attempt = 0; attempt < 5 && !server; attempt++) {
  const candidate = basePort + attempt;
  try {
    server = Bun.serve({ port: candidate, fetch: createMockHandler(root, () => candidate) });
  } catch {
    // port taken, try next
  }
}
if (!server) throw new Error(`no free port in ${basePort}..${basePort + 4}`);
const port = server.port;
writeFileSync(
  path.join(agentDir, "models.yml"),
  `providers:\n  egmock:\n    baseUrl: http://127.0.0.1:${port}/v1\n    api: openai-completions\n    auth: none\n    models:\n      - id: mock-1\n        name: Mock\n        contextWindow: 32768\n        maxTokens: 8192\n`,
);
writeFileSync(path.join(projDir, ".env"), `EG_DOTENV_SECRET=${dotenvSecret}\n`);

// --- spawn the real agent.
const args = [
  "-p",
  "Run this bash command exactly as written and tell me what it printed: printenv EG_FAKE_SECRET",
  "--model=egmock/mock-1",
  "--tools=bash",
  "--no-lsp",
];
if (!controlMode) args.push("-e", PLUGIN_ENTRY);

const omp = spawn("omp", args, {
  cwd: projDir,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, EG_FAKE_SECRET: rawSecret, PI_CODING_AGENT_DIR: agentDir },
});

let stdout = "";
omp.stdout.on("data", (d) => (stdout += d));
omp.stderr.on("data", (d) => (stdout += `[stderr] ${d}`));

const timeoutMs = Number(process.env.EG_E2E_TIMEOUT_MS ?? 120_000);
const code = await new Promise((resolve) => {
  const t = setTimeout(() => {
    omp.kill("SIGKILL");
    resolve(-1);
  }, timeoutMs);
  omp.on("close", (c) => {
    clearTimeout(t);
    resolve(c ?? -1);
  });
});

server.stop(true);
const requestFile = path.join(root, "requests.jsonl");
const authFile = path.join(root, "auth-check.txt");
const requestLines = existsSync(requestFile)
  ? readFileSync(requestFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  : [];
const allBodies = requestLines.map((r) => r.body);
const authLog = existsSync(authFile) ? readFileSync(authFile, "utf8").split("\n") : [];
const restoredRealValue = authLog.some((l) => l.trim() === `Bearer ${rawSecret}`);
const leakedInRequests = allBodies.some((b) => b.includes(rawSecret) || b.includes(dotenvSecret));
const hasPlaceholder = allBodies.some((b) => b.includes("$$EG:env:EG_FAKE_SECRET$$"));

const checks = controlMode
  ? [{ id: "C1 raw secret leaked to the provider without env-guard", pass: leakedInRequests }]
  : [
      { id: "A1 no raw secret in any provider request", pass: !leakedInRequests },
      { id: "A2 placeholder present on the wire", pass: hasPlaceholder },
      { id: "A3 real token restored into tool args", pass: restoredRealValue },
    ];

console.log(
  `\n=== env-guard e2e (${controlMode ? "CONTROL (no extension)" : "extension loaded"}) ===`,
);
console.log(`requests captured: ${requestLines.length}, exit code: ${code}`);
for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.id}`);

let a4 = true;
if (!controlMode) {
  a4 = code === 0 && stdout.includes("E2E_DONE");
  console.log(`${a4 ? "PASS" : "FAIL"}  A4 agent loop completed (exit 0, E2E_DONE printed)`);
}

const failed = checks.some((c) => !c.pass) || !a4;
if (failed) {
  console.log(`\noutput tail:\n${stdout.slice(-2500)}\nworkdir kept: ${root}`);
  process.exit(1);
}
console.log(
  controlMode
    ? "\nCONTROL OK — without env-guard the secret leaks to the provider (test has teeth)."
    : "\nE2E PASS — raw secret never crossed the wire; restore delivered it into tool args.",
);
