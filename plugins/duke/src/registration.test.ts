/**
 * Lifecycle tests for the duke registration bridge.
 *
 * A real Unix-socket server stands in for the daemon: the plugin's frames are parsed and
 * answered exactly as the daemon's IPC v1 contract specifies, so these tests fail when the
 * plugin's frame shape or ordering drifts from the protocol.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DukeRegistration, type SessionIdentity } from "./registration";

interface FakeDaemon {
  server: Server;
  socketPath: string;
  frames: Array<Record<string, unknown>>;
  sockets: Socket[];
  welcome: boolean;
  rejectCode: string | null;
}

let dir: string;
let daemon: FakeDaemon | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "duke-plugin-"));
});

afterEach(() => {
  for (const socket of daemon?.sockets ?? []) socket.destroy();
  daemon?.server.close();
  daemon = null;
  rmSync(dir, { recursive: true, force: true });
});

async function startDaemon(opts: { welcome?: boolean; rejectCode?: string } = {}): Promise<FakeDaemon> {
  const socketPath = join(dir, "plugin.sock");
  const frames: Array<Record<string, unknown>> = [];
  const sockets: Socket[] = [];
  const server = createServer(socket => {
    sockets.push(socket);
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (line.trim() === "") continue;
        const frame = JSON.parse(line) as Record<string, unknown>;
        frames.push(frame);
        if (frame["type"] === "hello") {
          if (opts.rejectCode !== undefined) {
            socket.write(`${JSON.stringify({ v: 1, type: "reject", code: opts.rejectCode })}\n`);
          } else if (opts.welcome !== false) {
            socket.write(
              `${JSON.stringify({
                v: 1,
                type: "welcome",
                session_id: frame["session_id"],
                generation: frame["generation"],
              })}\n`,
            );
          }
        }
      }
    });
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  server.listen(socketPath, resolve);
  await promise;
  daemon = { server, socketPath, frames, sockets, welcome: opts.welcome !== false, rejectCode: opts.rejectCode ?? null };
  return daemon;
}

function mainIdentity(): SessionIdentity {
  return {
    kind: "main",
    projectPath: dir,
    state: () => "Idle",
    settled: () => true,
  };
}

/**
 * Yield to the event loop so pending socket callbacks run. Integration tests here exercise
 * real Unix sockets, which cannot be driven by fake timers.
 */
async function yieldToSockets(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  await promise;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not reached in time");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

describe("DukeRegistration", () => {
  test("a main session sends hello and adopts the daemon generation", async () => {
    const fake = await startDaemon();
    const registration = new DukeRegistration({ socketPath: fake.socketPath });
    registration.start(mainIdentity());
    await waitFor(() => registration.isRegistered);

    expect(fake.frames.length).toBeGreaterThanOrEqual(1);
    const hello = fake.frames[0]!;
    expect(hello["type"]).toBe("hello");
    expect(hello["v"]).toBe(1);
    expect(hello["generation"]).toBe(1);
    expect(typeof hello["session_id"]).toBe("string");
    expect(hello["project_path"]).toBe(dir);
    expect(registration.generation).toBe(1);
    registration.stop();
  });

  test("a subagent identity never connects", async () => {
    const fake = await startDaemon();
    const registration = new DukeRegistration({ socketPath: fake.socketPath });
    registration.start({ ...mainIdentity(), kind: "sub" });
    await yieldToSockets();
    await yieldToSockets();
    expect(fake.frames.length).toBe(0);
    expect(registration.status).toBe("idle");
  });

  test("stop sends bye and closes the connection", async () => {
    const fake = await startDaemon();
    const registration = new DukeRegistration({ socketPath: fake.socketPath });
    registration.start(mainIdentity());
    await waitFor(() => registration.isRegistered);
    registration.stop();
    await waitFor(() => fake.frames.some(frame => frame["type"] === "bye"));
    expect(registration.isRegistered).toBe(false);
  });

  test("a reject disables reconnection for the session", async () => {
    const fake = await startDaemon({ rejectCode: "UNKNOWN_PROJECT" });
    const registration = new DukeRegistration({ socketPath: fake.socketPath });
    registration.start(mainIdentity());
    await waitFor(() => registration.status === "rejected");
    const hellos = fake.frames.filter(frame => frame["type"] === "hello").length;
    for (let i = 0; i < 8; i += 1) await yieldToSockets();
    const after = fake.frames.filter(frame => frame["type"] === "hello").length;
    expect(after).toBe(hellos);
    expect(registration.isRegistered).toBe(false);
  });

  test("heartbeats carry the session id and generation", async () => {
    const fake = await startDaemon();
    const registration = new DukeRegistration({
      socketPath: fake.socketPath,
      heartbeatIntervalMs: 20,
    });
    registration.start(mainIdentity());
    await waitFor(() => fake.frames.some(frame => frame["type"] === "heartbeat"));
    const heartbeat = fake.frames.find(frame => frame["type"] === "heartbeat")!;
    expect(heartbeat["generation"]).toBe(1);
    expect(typeof heartbeat["session_id"]).toBe("string");
    registration.stop();
  });
});
