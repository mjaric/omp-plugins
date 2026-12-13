/**
 * Readiness policy — when a ticket may be dispatched.
 *
 * Two workflows share this plugin:
 *
 * - **Spec-upfront**: acceptance criteria are written at decompose time, so a
 *   ticket is ready once its blockers clear and its `## Acceptance` is written.
 * - **Just-in-time**: tickets are created as thin placeholders and get their real
 *   plan only when someone picks them up, against the code as it exists then.
 *   Writing acceptance upfront would freeze assumptions the pickup step exists
 *   to correct, so readiness is carried by an explicit label instead.
 *
 * `readyLabel` in `.forge.toml` selects the second workflow. Without it the
 * original acceptance gate stands, unchanged.
 */

import type { AcceptanceStatus } from "./issue";

/** Why a ticket is or is not ready to dispatch. */
export interface ReadinessVerdict {
	ready: boolean;
	/** Human-readable reasons a ticket is held back; empty when ready. */
	missing: string[];
}

/** Label that marks a split parent: a tracker, never implementation work. */
export const TRACKER_LABEL = "tracker";

/** True when an issue's labels mark it as a tracker. */
export function isTracker(labels: readonly string[]): boolean {
	return labels.includes(TRACKER_LABEL);
}

/**
 * Decide readiness from acceptance and labels.
 *
 * A tracker parent is never ready — sync closes it when its children are done.
 * With `readyLabel` configured, the label is the gate and acceptance is not
 * consulted: a placeholder is deliberately unwritten until pickup. A human-only
 * label always holds the ticket back, whatever else is set.
 */
export function assessReadiness(
	acceptance: AcceptanceStatus,
	labels: string[],
	readyLabel?: string,
	humanLabel?: string,
): ReadinessVerdict {
	if (isTracker(labels)) {
		return { ready: false, missing: ["tracker — closes when its children are Done"] };
	}
	if (humanLabel !== undefined && labels.includes(humanLabel)) {
		return { ready: false, missing: [`labelled ${humanLabel} — a person must do this`] };
	}
	if (readyLabel === undefined) {
		return { ready: acceptance.complete, missing: acceptance.missing };
	}
	if (!labels.includes(readyLabel)) {
		return { ready: false, missing: [`not labelled ${readyLabel} — plan it at pickup first`] };
	}
	return { ready: true, missing: [] };
}
