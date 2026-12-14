/**
 * duke companion plugin: registers the local TUI session with the duke daemon.
 *
 * One main session per process registers; subagent sessions (`ctx.agent.kind !== "main"`)
 * never connect, so a task-tool fan-out does not create phantom sessions in the daemon.
 * Every handler is non-blocking: the bridge owns its own queue and reconnect loop.
 */

import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

import { DukeRegistration, type SessionIdentity } from "./registration";
import type { SessionState } from "./protocol";

/** One registration per extension host: the main session's bridge. */
export default function duke(pi: ExtensionAPI): void {
  const registration = new DukeRegistration({
    onStatus: (status, detail) => {
      pi.logger?.debug?.(`[duke] ${status}${detail ? `: ${detail}` : ""}`);
    },
    onReject: code => {
      pi.logger?.warn?.(`[duke] daemon rejected registration: ${code}`);
    },
  });

  const identityFor = (ctx: ExtensionContext): SessionIdentity => ({
    kind: ctx.agent.kind,
    projectPath: ctx.cwd,
    ...(ctx.model?.id !== undefined ? { model: ctx.model.id } : {}),
    state: (): SessionState => (ctx.isIdle() ? "Idle" : "Working"),
    settled: (): boolean | null => ctx.isIdle(),
  });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return;
    registration.start(identityFor(ctx));
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return;
    registration.stop();
  });

  pi.setLabel("duke");
}
