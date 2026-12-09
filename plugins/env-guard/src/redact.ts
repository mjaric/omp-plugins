/**
 * Scrub/restore engine for env-guard.
 *
 * Two directions:
 * - scrub: replace known secret values (and pattern-detected credentials) with
 *   placeholders before a payload leaves the machine (provider request, tool
 *   result). This is the guarantee: raw values never cross the boundary.
 * - restore: map placeholders back to real values in model-authored tool
 *   arguments, so tools keep working with the real value while the model never
 *   sees it.
 *
 * Scrubbing is idempotent: existing placeholders are protected from
 * re-processing, so scrubbing an already-scrubbed string is a no-op.
 */

import { createHash } from "node:crypto";
import type { Fingerprint } from "./fingerprints";

export interface ScrubPattern {
  /** Label used in the placeholder. */
  name: string;
  /** Global regex detecting a credential not in the known fingerprint set. */
  regex: RegExp;
}

/** Credential shapes for values we have not pre-fingerprinted. */
export const CREDENTIAL_PATTERNS: readonly ScrubPattern[] = [
  { name: "aws-key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "openai-key", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: "github-token", regex: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { name: "slack-token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "google-key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
];

/** Recognizes any placeholder produced by this engine. */
export const PLACEHOLDER_RE = /\$\$EG:[^$]+\$\$/g;

export interface ScrubEngine {
  fingerprints: readonly Fingerprint[];
  /** placeholder -> raw value, for restore. */
  placeholderMap: Map<string, string>;
  /** Known values sorted longest-first with their placeholder. */
  sortedValues: { value: string; placeholder: string }[];
  patterns: readonly ScrubPattern[];
}

/**
 * Build the engine from a fingerprint set. Known values are mapped to stable
 * placeholders (`$$EG:<source>:<name>$$`, suffixed `#n` on collision); sorting
 * is longest-first so a longer value containing a shorter one wins.
 */
export function createEngine(
  fingerprints: readonly Fingerprint[],
  patterns: readonly ScrubPattern[] = CREDENTIAL_PATTERNS,
): ScrubEngine {
  const placeholderMap = new Map<string, string>();
  const counterByName = new Map<string, number>();
  const sortedValues: { value: string; placeholder: string }[] = [];

  for (const fp of fingerprints) {
    const base = `EG:${fp.source}:${fp.name}`;
    const n = (counterByName.get(base) ?? 0) + 1;
    counterByName.set(base, n);
    const placeholder =
      n === 1 ? `$$${base}$$` : `$$${base}#${n}$$`;
    placeholderMap.set(placeholder, fp.value);
    sortedValues.push({ value: fp.value, placeholder });
  }

  sortedValues.sort((a, b) => b.value.length - a.value.length);

  return { fingerprints, placeholderMap, sortedValues, patterns };
}

/**
 * Replace all known secret values and pattern-detected credentials in `text`
 * with placeholders. Idempotent: pre-existing placeholders survive untouched.
 */
export function scrubText(text: string, engine: ScrubEngine): string {
  if (text.length < 2) return text;
  if (engine.sortedValues.length === 0 && engine.patterns.length === 0) return text;

  // 1. Protect existing placeholders so they are never re-matched or split.
  const protectedSpans: [string, string][] = [];
  let s = text.replace(PLACEHOLDER_RE, (m) => {
    const sentinel = `\u0000${protectedSpans.length}\u0000`;
    protectedSpans.push([sentinel, m]);
    return sentinel;
  });

  // 2. Known values, longest-first. Literal replace: no regex escaping needed.
  for (const { value, placeholder } of engine.sortedValues) {
    if (s.length < value.length) continue;
    if (s.includes(value)) {
      s = s.split(value).join(placeholder);
    }
  }

  // 3. Pattern-based detection for credentials we never pre-fingerprinted.
  for (const pattern of engine.patterns) {
    if (!pattern.regex.test(s)) continue;
    pattern.regex.lastIndex = 0;
    s = s.replace(pattern.regex, (match) => {
      const digest = createHash("sha256").update(match).digest("hex").slice(0, 8);
      const placeholder = `$$EG:pattern:${pattern.name}:${digest}$$`;
      engine.placeholderMap.set(placeholder, match);
      return placeholder;
    });
    pattern.regex.lastIndex = 0;
  }

  // 4. Restore protected placeholders.
  if (protectedSpans.length > 0) {
    // oxlint-disable-next-line no-control-regex — NUL sentinel can never occur in JSON payload text
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, idx) => protectedSpans[Number(idx)]?.[1] ?? _m);
  }

  return s;
}

/** Replace placeholders in `text` with their raw values (restore direction). */
export function restoreText(text: string, engine: ScrubEngine): string {
  if (engine.placeholderMap.size === 0 || !PLACEHOLDER_RE.test(text)) return text;
  PLACEHOLDER_RE.lastIndex = 0;
  return text.replace(PLACEHOLDER_RE, (m) => engine.placeholderMap.get(m) ?? m);
}

/** Deep-walk any JSON-like value, scrubbing every string. Returns original reference when nothing changed. */
function scrubValue(value: unknown, engine: ScrubEngine): unknown {
  if (typeof value === "string") {
    return scrubText(value, engine);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const result = scrubValue(item, engine);
      if (result !== item) changed = true;
      return result;
    });
    return changed ? out : value;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      const result = scrubValue(v, engine);
      if (result !== v) changed = true;
      out[k] = result;
    }
    return changed ? out : value;
  }
  return value;
}

/**
 * Deep-walk any JSON-like value, scrubbing every string; returns the same
 * shape as the input (original reference when nothing changed).
 */
export function scrubDeep<T>(value: T, engine: ScrubEngine): T {
  // Unchecked cast is safe: the walk preserves structure exactly — every
  // branch returns either the original node or a rebuilt node with the same
  // keys/elements, only string contents differ.
  return scrubValue(value, engine) as T;
}

/** Deep-walk any JSON-like value, restoring placeholders. Returns original reference when nothing changed. */
function restoreValue(value: unknown, engine: ScrubEngine): unknown {
  if (typeof value === "string") {
    return restoreText(value, engine);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const result = restoreValue(item, engine);
      if (result !== item) changed = true;
      return result;
    });
    return changed ? out : value;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      const result = restoreValue(v, engine);
      if (result !== v) changed = true;
      out[k] = result;
    }
    return changed ? out : value;
  }
  return value;
}

/**
 * Deep-walk any JSON-like value, restoring placeholders; returns the same
 * shape as the input (original reference when nothing changed).
 */
export function restoreDeep<T>(value: T, engine: ScrubEngine): T {
  // Unchecked cast is safe: the walk preserves structure exactly.
  return restoreValue(value, engine) as T;
}
