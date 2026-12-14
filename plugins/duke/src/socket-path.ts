/**
 * Resolve the duke daemon IPC socket path (BACKEND-SPEC "TUI plugin and IPC v1":
 * runtime directory `<state_dir>/run`, socket `plugin.sock`, owner-only).
 *
 * Pure and dependency-injected so it is testable without touching the real
 * filesystem or environment. `DUKE_SOCKET` overrides everything.
 */

export interface SocketPathEnv {
  /** `process.platform` value: "darwin" | "linux" | ... */
  platform: string;
  /** User home directory (`os.homedir()` equivalent). */
  home: string;
  /** `XDG_STATE_HOME` when set (Linux); undefined when unset. */
  xdgStateHome?: string;
  /** `DUKE_SOCKET` override when set. */
  dukeSocket?: string;
}

/** Runtime directory name under the state dir. */
const RUN_DIR = "run";
/** Socket file name inside the runtime directory. */
const SOCKET_NAME = "plugin.sock";

/**
 * Compute the plugin socket path for the current user.
 *
 * - `DUKE_SOCKET` set  -> used verbatim (explicit operator override).
 * - darwin             -> `~/Library/Application Support/duke/run/plugin.sock`
 * - linux/other        -> `$XDG_STATE_HOME/duke/run/plugin.sock`, falling back to
 *   `~/.local/state/duke/run/plugin.sock` when `XDG_STATE_HOME` is unset.
 *
 * The path is returned as-is; the caller is responsible for existence checks.
 * The daemon creates the state/run dirs 0700 and the socket 0600.
 */
export function resolveSocketPath(env: SocketPathEnv): string {
  const override = env.dukeSocket;
  if (typeof override === "string" && override.length > 0) {
    return override;
  }

  if (env.platform === "darwin") {
    return `${env.home}/Library/Application Support/duke/${RUN_DIR}/${SOCKET_NAME}`;
  }

  const stateHome =
    typeof env.xdgStateHome === "string" && env.xdgStateHome.length > 0
      ? env.xdgStateHome
      : `${env.home}/.local/state`;
  return `${stateHome}/duke/${RUN_DIR}/${SOCKET_NAME}`;
}