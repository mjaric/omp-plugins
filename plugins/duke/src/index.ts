/**
 * duke companion plugin: registers the local TUI session with the duke daemon.
 *
 * Only the main session registers; subagent sessions (`ctx.agent.kind !== "main"`) never
 * connect, so a task-tool fan-out does not create phantom sessions in the daemon. All
 * handlers are non-blocking: the bridge owns the bounded queue and the reconnect loop.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

import { installDukeWiring } from "./wiring.ts";

/** Extension entry point. */
export default function duke(pi: ExtensionAPI): void {
  installDukeWiring(pi);
}
