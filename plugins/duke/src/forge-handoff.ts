/**
 * Forge handoff receipt (slice B19.2).
 *
 * The daemon never trusts prose: a dispatch is "accepted" only when the managed session's
 * `forge_dispatch` tool result carried a structured issue number (`details.issue`), as fixed
 * by ADR-0004 and its 2026-12-14 addendum. Everything else is classified: a tool error goes
 * through `classifyRefusal`, and an accepted-looking result without the structured issue is
 * uncertain (never assumed successful, never retried automatically).
 */

import { classifyRefusal, type ForgeRefusalCode, type Refusal } from "./forge-bridge.ts";

/** A verified handoff: the runtime accepted the dispatch for one issue. */
export interface HandoffReceipt {
  outcome: "accepted";
  request_id: string;
  operation_id: string;
  project_id: string;
  issue_number: number;
  profile: string;
  dispatch_host_id: string;
}

/** The dispatch outcome could not be verified; never retried automatically. */
export interface UncertainHandoff {
  outcome: "uncertain";
  code: "ADMISSION_UNKNOWN";
}

/** The result of observing one `forge_dispatch` tool outcome. */
export type HandoffOutcome = HandoffReceipt | Refusal | UncertainHandoff;

/** Host/policy facts that gate a dispatch before the tool is even called. */
export interface DispatchPolicy {
  /** Host id configured as the dispatch host for the project. */
  configuredDispatchHostId: string;
  /** Host id that received the request. */
  requesterHostId: string;
  /** Whether the issue is already `In progress` on the board. */
  alreadyInProgress: boolean;
}

/** One observed tool outcome, as the plugin's event stream reports it. */
export interface ObservedDispatch {
  requestId: string;
  operationId: string;
  projectId: string;
  profile: string;
  dispatchHostId: string;
  /** Tool result text when the tool reported an error. */
  errorText?: string;
  /** Structured `details` payload the tool returned. */
  details?: { issue?: unknown };
}

/**
 * Gate a dispatch on the two policies Forge does not enforce itself.
 *
 * Returns a refusal, or `null` when the dispatch may proceed.
 */
export function checkDispatchPolicy(policy: DispatchPolicy): Refusal | null {
  if (policy.requesterHostId !== policy.configuredDispatchHostId) {
    return {
      outcome: "refused",
      code: "FORGE_WRONG_DISPATCH_HOST",
      detail: "request did not arrive at the configured dispatch host",
    };
  }
  if (policy.alreadyInProgress) {
    return {
      outcome: "refused",
      code: "FORGE_ALREADY_IN_PROGRESS",
      detail: "issue is already in progress",
    };
  }
  return null;
}

/**
 * Convert one observed `forge_dispatch` outcome into a typed handoff result.
 *
 * Accepted requires the structured issue number; a refusal keeps its classified code; a
 * success-shaped result without the structured field is uncertain.
 */
export function observeDispatch(observed: ObservedDispatch): HandoffOutcome {
  if (observed.errorText !== undefined) {
    return classifyRefusal(observed.errorText);
  }
  const issue = observed.details?.issue;
  if (typeof issue !== "number" || !Number.isInteger(issue) || issue <= 0) {
    return { outcome: "uncertain", code: "ADMISSION_UNKNOWN" };
  }
  return {
    outcome: "accepted",
    request_id: observed.requestId,
    operation_id: observed.operationId,
    project_id: observed.projectId,
    issue_number: issue,
    profile: observed.profile,
    dispatch_host_id: observed.dispatchHostId,
  };
}

/** Whether a code is a stable Forge refusal code (used by callers that only hold a string). */
export function isRefusalCode(value: string): value is ForgeRefusalCode {
  return value.startsWith("FORGE_");
}
