/**
 * Fingerprint collection for the env-guard plugin.
 *
 * Scans process.env, .env files, SSH private keys, and shell rc files to build
 * a set of known secret values. These are matched against outgoing payloads and
 * tool arguments so raw secret values never leave the machine in a provider
 * request.
 *
 * All collected values stay in process memory only — nothing is written to disk.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type FingerprintSource = "env" | "dotenv" | "ssh" | "rc";

export interface Fingerprint {
  /** The raw secret value to match and replace. */
  value: string;
  /** Display name used in the placeholder label (var name, file name, etc.). */
  name: string;
  /** Where this fingerprint was sourced from. */
  source: FingerprintSource;
}

/**
 * Infrastructure env var names that are never treated as secrets. Their values
 * (paths, terminals, locale) are not confidential and redacting them would
 * corrupt context without adding safety.
 */
export const ENV_ALLOWLIST: Record<string, true> = {
  PATH: true,
  HOME: true,
  SHELL: true,
  TERM: true,
  TERM_PROGRAM: true,
  TERM_PROGRAM_VERSION: true,
  TERM_SESSION_ID: true,
  LANG: true,
  LC_ALL: true,
  LC_CTYPE: true,
  TMPDIR: true,
  TMP: true,
  TEMP: true,
  USER: true,
  USERNAME: true,
  LOGNAME: true,
  PWD: true,
  OLDPWD: true,
  SHLVL: true,
  _: true,
  COLUMNS: true,
  LINES: true,
  EDITOR: true,
  VISUAL: true,
  COLORTERM: true,
  XPC_SERVICE_NAME: true,
  XPC_CURRENT_TOKEN: true,
  __CFBundleIdentifier: true,
  __CF_USER_TEXT_ENCODING: true,
  SECURITYSESSIONID: true,
  COMMAND_MODE: true,
  Apple_PubSub_Socket_Render: true,
  SSH_AUTH_SOCK: true,
};

/** Name prefixes for tool/runtime internals, never secrets (NODE_*, XDG_*, ...). */
export const ENV_PREFIX_ALLOWLIST: readonly string[] = [
  "NODE_",
  "BUN_",
  "npm_",
  "NPM_",
  "XDG_",
];

/** Minimum value length to be considered a secret. */
export const MIN_SECRET_LEN = 8;

/** Name patterns suggesting a variable holds a secret (for dotenv/rc scans). */
const SECRET_NAME_RE =
  /(key|secret|token|passw?ord|auth|credential|private|oauth|api[_-]?key|bearer|passwd|connection[_-]?string)/i;

/** Matches `export NAME=value`, `NAME=value`, or quoted `NAME="value"`. */
const ASSIGN_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(["']?)([\s\S]+?)\2\s*(?:#.*)?$/;

export interface FingerprintOptions {
  /** Working directory for project-local .env files. Defaults to process.cwd(). */
  cwd?: string;
  /** Home directory override (for testing). Defaults to os.homedir(). */
  homeDir?: string;
  /** Environment map to scan. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** Explicit .env file paths. Defaults to cwd/.env, cwd/.env.local, home/.env. */
  dotenvPaths?: string[];
  /** SSH directory override. Defaults to ~/.ssh. */
  sshDir?: string;
  /** Explicit rc file paths. Defaults to standard shell rc files in home. */
  rcPaths?: string[];
  /** Minimum value length to fingerprint. Defaults to MIN_SECRET_LEN. */
  minLen?: number;
}

/**
 * Build the fingerprint set for the current machine/session.
 *
 * Sources, in order: process.env, .env files, SSH private keys, shell rc files.
 * Duplicates (same value from multiple sources) are deduplicated by value.
 */
export function buildFingerprintSet(opts: FingerprintOptions = {}): Fingerprint[] {
  const home = opts.homeDir ?? homedir();
  const cwd = opts.cwd ?? process.cwd();
  const env = opts.env ?? process.env;
  const minLen = opts.minLen ?? MIN_SECRET_LEN;

  const seen = new Set<string>();
  const fps: Fingerprint[] = [];

  const add = (value: string, name: string, source: FingerprintSource): void => {
    const v = value.trim();
    if (v.length < minLen) return;
    if (seen.has(v)) return;
    seen.add(v);
    fps.push({ value: v, name, source });
  };

  // 1. Process environment — everything except the infra allowlist.
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (ENV_ALLOWLIST[k] === true) continue;
    if (ENV_PREFIX_ALLOWLIST.some((p) => k.startsWith(p))) continue;
    add(v, k, "env");
  }

  // 2. .env files (project + home). Only secret-named keys are collected.
  const dotenvPaths =
    opts.dotenvPaths ??
    [join(cwd, ".env"), join(cwd, ".env.local"), join(home, ".env")];
  for (const p of dotenvPaths) {
    for (const [name, value] of parseDotEnv(readFileSafe(p))) {
      if (!SECRET_NAME_RE.test(name)) continue;
      add(value, name, "dotenv");
    }
  }

  // 3. SSH private keys — fingerprint each base64 body line individually.
  const sshDir = opts.sshDir ?? join(home, ".ssh");
  for (const fname of ["id_ed25519", "id_ecdsa", "id_ecdsa_sk", "id_dsa", "id_rsa"]) {
    for (const fp of parseSshKey(readFileSafe(join(sshDir, fname)), fname)) {
      add(fp.value, fp.name, "ssh");
    }
  }

  // 4. Shell rc files — only secret-named assignments.
  const rcPaths =
    opts.rcPaths ??
    [
      join(home, ".zshrc"),
      join(home, ".bashrc"),
      join(home, ".bash_profile"),
      join(home, ".profile"),
    ];
  for (const p of rcPaths) {
    for (const [name, value] of parseRcAssignments(readFileSafe(p))) {
      if (!SECRET_NAME_RE.test(name)) continue;
      add(value, name, "rc");
    }
  }

  return fps;
}

/** Read a text file, returning "" when missing or unreadable (all sources are optional). */
function readFileSafe(p: string): string {
  try {
    return readFileSync(p, "utf-8");
  } catch {
    return "";
  }
}

/** Parse KEY=VALUE lines from a dotenv-style file. */
export function parseDotEnv(text: string): [string, string][] {
  const out: [string, string][] = [];
  if (!text) return out;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(ASSIGN_RE);
    if (!m) continue;
    const name = m[1];
    const value = (m[3] ?? "").trim();
    if (name && value) out.push([name, value]);
  }
  return out;
}

/** Parse `export NAME=value` / `NAME=value` assignments from a shell rc file. */
export function parseRcAssignments(text: string): [string, string][] {
  const out: [string, string][] = [];
  if (!text) return out;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(ASSIGN_RE);
    if (!m) continue;
    const name = m[1];
    const value = (m[3] ?? "").trim();
    if (name && value) out.push([name, value]);
  }
  return out;
}

/** Extract fingerprintable base64 lines from SSH private key content. */
function parseSshKey(text: string, fileName: string): Fingerprint[] {
  const out: Fingerprint[] = [];
  if (!text) return out;
  const blockRe =
    /-----BEGIN [A-Z ]*PRIVATE KEY-----([\s\S]*?)-----END [A-Z ]*PRIVATE KEY-----/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text)) !== null) {
    const body = m[1] ?? "";
    for (const line of body.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length >= MIN_SECRET_LEN && /^[A-Za-z0-9+/=]+$/.test(trimmed)) {
        out.push({ value: trimmed, name: `${fileName}:${trimmed.slice(0, 8)}`, source: "ssh" });
      }
    }
  }
  return out;
}
