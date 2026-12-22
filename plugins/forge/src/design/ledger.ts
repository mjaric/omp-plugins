/**
 * Design-topic ledger — `docs/design/topics.md`.
 *
 * One row per design topic (`T-NNN`). The ledger is the mandatory, repo-owned
 * register of design work: every design session reads it, and anything that
 * falls outside the current focus is parked here instead of derailing the
 * session. Every `/forge design` command ensures the file exists before it
 * touches anything.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Filesystem operations the ledger needs (injectable for tests). */
export interface LedgerFs {
	exists(path: string): boolean;
	read(path: string): string;
	write(path: string, content: string): void;
	mkdirp(dir: string): void;
}

const realFs: LedgerFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	write: (path, content) => writeFileSync(path, content),
	mkdirp: (dir) => {
		mkdirSync(dir, { recursive: true });
	},
};

export const DESIGN_DIR = "docs/design";
export const LEDGER_PATH = "docs/design/topics.md";

export const TOPIC_STATUSES = [
	"captured",
	"refining",
	"needs-decision",
	"parked",
	"ready-for-spec",
	"done",
] as const;

export type TopicStatus = (typeof TOPIC_STATUSES)[number];

const EMPTY_CELL = "—";

/** One design topic, as stored in the ledger row. */
export interface DesignTopic {
	id: string;
	title: string;
	status: TopicStatus;
	nextStep: string;
	blockedBy: string[];
	links: string[];
	/** Product-management fields (empty string when unset). */
	priority: string;
	owner: string;
	target: string;
}

/** Product-management ledger fields editable via `/forge design meta`. */
export const TOPIC_META_KEYS = ["priority", "owner", "target"] as const;

export type TopicMetaKey = (typeof TOPIC_META_KEYS)[number];

/** True when `value` names a meta field (priority, owner, target). */
export function isTopicMetaKey(value: string): value is TopicMetaKey {
	return (TOPIC_META_KEYS as readonly string[]).includes(value);
}

/** Normalize a meta value: collapse whitespace; `-`/`none`/empty clears it. */
export function normalizeMetaValue(raw: string): string {
	const clean = raw.trim().replace(/\s+/g, " ").replaceAll("|", "/");
	if (clean.length === 0 || clean === "-" || clean.toLowerCase() === "none") return "";
	return clean;
}

/** Ledger template used when the file does not exist yet. */
export const LEDGER_TEMPLATE = [
	"# Design topics",
	"",
	"One topic (`T-NNN`) per thread. Work exactly one topic per design session:",
	"`/forge design start T-NNN`. Anything outside the focus goes here as a",
	"`captured` row instead of derailing the session.",
	"",
	`Statuses: ${TOPIC_STATUSES.map((status) => `\`${status}\``).join(" · ")}`,
	"",
	"| ID | Topic | Status | Next step | Blocked by | Links | Priority | Owner | Target |",
	"| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
	"",
].join("\n");

/** True when `value` names a ledger status. */
export function isTopicStatus(value: string): value is TopicStatus {
	return (TOPIC_STATUSES as readonly string[]).includes(value);
}

/** Canonicalize `t-3` / `3` / `T-003` to `T-003`. */
export function normalizeTopicId(raw: string): string {
	const trimmed = raw.trim().toUpperCase();
	const match = /^T?-?(\d+)$/.exec(trimmed);
	if (match === null) return trimmed;
	const number = Number.parseInt(match[1] ?? "0", 10);
	return `T-${String(number).padStart(3, "0")}`;
}

/** Next free topic id (`max + 1`). */
export function nextTopicId(topics: readonly DesignTopic[]): string {
	let max = 0;
	for (const topic of topics) {
		const match = /^T-(\d+)$/.exec(topic.id);
		if (match === null) continue;
		const number = Number.parseInt(match[1] ?? "0", 10);
		if (number > max) max = number;
	}
	return `T-${String(max + 1).padStart(3, "0")}`;
}

/** Parse a markdown ledger table into topics. Throws on an unknown status. */
export function parseLedger(markdown: string): DesignTopic[] {
	const topics: DesignTopic[] = [];
	for (const raw of markdown.split("\n")) {
		const line = raw.trim();
		if (!line.startsWith("|")) continue;
		const inner = line.endsWith("|") ? line.slice(1, -1) : line.slice(1);
		const cells = inner.split("|").map((cell) => cell.trim());
		if (cells.length < 6) continue;
		const first = cells[0] ?? "";
		const separator = cells.every((cell) => /^:?-+:?$/.test(cell));
		if (first === "ID" || separator) continue;
		const id = normalizeTopicId(first);
		if (id.length === 0) continue;
		const statusRaw = (cells[2] ?? "").trim().toLowerCase();
		if (!isTopicStatus(statusRaw)) {
			const valid = TOPIC_STATUSES.join(", ");
			throw new Error(`unknown topic status "${cells[2]}" for ${id}; valid: ${valid}`);
		}
		topics.push({
			id,
			title: (cells[1] ?? "").trim(),
			status: statusRaw,
			nextStep: parseCell(cells[3] ?? ""),
			blockedBy: parseList(cells[4] ?? ""),
			links: parseList(cells[5] ?? ""),
			priority: parseCell(cells[6] ?? ""),
			owner: parseCell(cells[7] ?? ""),
			target: parseCell(cells[8] ?? ""),
		});
	}
	return topics;
}

function parseCell(value: string): string {
	const trimmed = value.trim();
	return trimmed === EMPTY_CELL || trimmed === "-" ? "" : trimmed;
}

function parseList(value: string): string[] {
	const parsed = parseCell(value);
	if (parsed.length === 0) return [];
	return parsed
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

/** Render the full ledger file from topics. */
export function renderLedger(topics: readonly DesignTopic[]): string {
	const cell = (value: string): string => {
		const clean = value.trim().replaceAll("|", "/");
		return clean.length === 0 ? EMPTY_CELL : clean;
	};
	const rows = topics.map((topic) => {
		const blockedBy = topic.blockedBy.length > 0 ? cell(topic.blockedBy.join(", ")) : EMPTY_CELL;
		const links = topic.links.length > 0 ? cell(topic.links.join(", ")) : EMPTY_CELL;
		const cells = [
			topic.id,
			cell(topic.title),
			topic.status,
			cell(topic.nextStep),
			blockedBy,
			links,
			cell(topic.priority),
			cell(topic.owner),
			cell(topic.target),
		];
		return `| ${cells.join(" | ")} |`;
	});
	const header = `${LEDGER_TEMPLATE.trimEnd()}\n`;
	return rows.length === 0 ? header : `${header}${rows.join("\n")}\n`;
}

/** Create `docs/design/topics.md` when missing; reports whether it was created. */
export function ensureLedger(
	cwd: string,
	fs: LedgerFs = realFs,
): { created: boolean; path: string } {
	const absolute = join(cwd, LEDGER_PATH);
	if (fs.exists(absolute)) return { created: false, path: LEDGER_PATH };
	fs.mkdirp(dirname(absolute));
	fs.write(absolute, LEDGER_TEMPLATE);
	return { created: true, path: LEDGER_PATH };
}

/** Ensure the ledger exists, then parse it. */
export function readTopics(cwd: string, fs: LedgerFs = realFs): DesignTopic[] {
	ensureLedger(cwd, fs);
	return parseLedger(fs.read(join(cwd, LEDGER_PATH)));
}

/** Persist topics to the ledger (ensuring the file exists first). */
export function writeTopics(
	cwd: string,
	topics: readonly DesignTopic[],
	fs: LedgerFs = realFs,
): void {
	ensureLedger(cwd, fs);
	fs.write(join(cwd, LEDGER_PATH), renderLedger(topics));
}

/** Find a topic by id, accepting `t-1`, `1`, or `T-001`. */
export function findTopic(topics: readonly DesignTopic[], rawId: string): DesignTopic | undefined {
	const id = normalizeTopicId(rawId);
	return topics.find((topic) => topic.id === id);
}

/** Find one topic in an existing ledger without creating one; throws when missing. */
export function requireTopic(cwd: string, rawId: string, fs: LedgerFs = realFs): DesignTopic {
	const message = `unknown topic "${rawId}" — add it with /forge design new <title>`;
	if (!fs.exists(join(cwd, LEDGER_PATH))) throw new Error(message);
	const topic = findTopic(readTopics(cwd, fs), rawId);
	if (topic === undefined) throw new Error(message);
	return topic;
}

/** Append a captured topic and persist it. */
export function addTopic(cwd: string, title: string, fs: LedgerFs = realFs): DesignTopic {
	const clean = title.trim().replaceAll("|", "/");
	if (clean.length === 0) throw new Error("design topic title is empty");
	const topics = readTopics(cwd, fs);
	const topic: DesignTopic = {
		id: nextTopicId(topics),
		title: clean,
		status: "captured",
		nextStep: "",
		blockedBy: [],
		links: [],
		priority: "",
		owner: "",
		target: "",
	};
	topics.push(topic);
	writeTopics(cwd, topics, fs);
	return topic;
}

/** Apply a partial update to one topic. Returns null when the id is unknown. */
export function updateTopic(
	cwd: string,
	rawId: string,
	patch: Partial<Omit<DesignTopic, "id">>,
	fs: LedgerFs = realFs,
): DesignTopic | null {
	const topics = readTopics(cwd, fs);
	const id = normalizeTopicId(rawId);
	const index = topics.findIndex((topic) => topic.id === id);
	const current = topics[index];
	if (index === -1 || current === undefined) return null;
	const updated: DesignTopic = {
		...current,
		title: patch.title ?? current.title,
		status: patch.status ?? current.status,
		nextStep: patch.nextStep ?? current.nextStep,
		blockedBy: patch.blockedBy ?? current.blockedBy,
		links: patch.links ?? current.links,
		priority: patch.priority ?? current.priority,
		owner: patch.owner ?? current.owner,
		target: patch.target ?? current.target,
	};
	topics[index] = updated;
	writeTopics(cwd, topics, fs);
	return updated;
}

/**
 * Set one product field (priority, owner, target) on a topic.
 * Throws on an unknown topic or key; `-`, `none`, or an empty value clears it.
 */
export function updateTopicMeta(
	cwd: string,
	rawId: string,
	rawKey: string,
	rawValue: string,
	fs: LedgerFs = realFs,
): { topic: DesignTopic; key: TopicMetaKey; value: string } {
	const key = rawKey.trim().toLowerCase();
	if (!isTopicMetaKey(key)) {
		throw new Error(`unknown meta field "${rawKey}"; valid: ${TOPIC_META_KEYS.join(", ")}`);
	}
	const topic = requireTopic(cwd, rawId, fs);
	const value = normalizeMetaValue(rawValue);
	const updated = updateTopic(cwd, topic.id, { [key]: value }, fs);
	if (updated === null) throw new Error(`unknown topic "${rawId}"`);
	return { topic: updated, key, value };
}

/** A `Blocked by` entry that still prevents its topic from starting. */
export interface OpenBlocker {
	id: string;
	status: TopicStatus | "missing";
}

/** Canonicalize a `Blocked by` reference (`t-2` -> `T-002`). */
export function normalizeBlockerId(raw: string): string {
	const trimmed = raw.trim();
	return /^T?-?\d+$/i.test(trimmed) ? normalizeTopicId(trimmed) : trimmed.toUpperCase();
}

/** Blocker entries whose referenced topic is not `done` (missing counts as open). */
export function openBlockers(
	topic: DesignTopic,
	topics: readonly DesignTopic[],
): OpenBlocker[] {
	const result: OpenBlocker[] = [];
	for (const ref of topic.blockedBy) {
		const trimmed = ref.trim();
		if (trimmed.length === 0) continue;
		const targetId = normalizeBlockerId(trimmed);
		const target = topics.find((candidate) => candidate.id === targetId);
		if (target === undefined) result.push({ id: targetId, status: "missing" });
		else if (target.status !== "done") result.push({ id: target.id, status: target.status });
	}
	return result;
}

/** True when any `Blocked by` entry is unresolved. */
export function isTopicBlocked(topic: DesignTopic, topics: readonly DesignTopic[]): boolean {
	return openBlockers(topic, topics).length > 0;
}

/** Render blockers like `T-001 (refining), T-999 (missing)`. */
export function formatOpenBlockers(blockers: readonly OpenBlocker[]): string {
	return blockers.map((blocker) => `${blocker.id} (${blocker.status})`).join(", ");
}

function findBlockCycles(
	topics: readonly DesignTopic[],
	byId: ReadonlyMap<string, DesignTopic>,
): string[] {
	const errors: string[] = [];
	const state = new Map<string, "visiting" | "done">();
	const stack: string[] = [];
	const seen = new Set<string>();
	const visit = (id: string): void => {
		state.set(id, "visiting");
		stack.push(id);
		for (const rawRef of byId.get(id)?.blockedBy ?? []) {
			const nextId = normalizeBlockerId(rawRef);
			if (nextId === id || !byId.has(nextId)) continue;
			const nextState = state.get(nextId);
			if (nextState === "visiting") {
				const start = stack.indexOf(nextId);
				const cycle = start === -1 ? [...stack, nextId] : [...stack.slice(start), nextId];
				const key = [...new Set(cycle)].sort().join("|");
				if (!seen.has(key)) {
					seen.add(key);
					errors.push(`${cycle[0] ?? id}: dependency cycle ${cycle.join(" -> ")}`);
				}
				continue;
			}
			if (nextState === undefined) visit(nextId);
		}
		stack.pop();
		state.set(id, "done");
	};
	for (const id of [...byId.keys()].sort()) {
		if (state.get(id) === undefined) visit(id);
	}
	return errors;
}

/**
 * Validate the ledger: duplicate topic ids, unknown `Blocked by` references,
 * self-blocks, and blocker cycles. Returns human-readable error messages.
 */
export function validateLedger(topics: readonly DesignTopic[]): string[] {
	const errors: string[] = [];
	const byId = new Map<string, DesignTopic>();
	for (const topic of topics) {
		if (byId.has(topic.id)) {
			errors.push(`duplicate topic id ${topic.id}`);
			continue;
		}
		byId.set(topic.id, topic);
	}
	for (const topic of topics) {
		for (const rawRef of topic.blockedBy) {
			const ref = rawRef.trim();
			if (ref.length === 0) continue;
			const targetId = normalizeBlockerId(ref);
			if (targetId === topic.id) {
				errors.push(`${topic.id}: blocked by itself`);
				continue;
			}
			if (!byId.has(targetId)) {
				errors.push(`${topic.id}: blocked by unknown topic ${ref}`);
			}
		}
	}
	errors.push(...findBlockCycles(topics, byId));
	return errors;
}

/** Priority order when suggesting the next topic to work on. */
const NEXT_PRIORITY: readonly TopicStatus[] = [
	"refining",
	"needs-decision",
	"captured",
	"ready-for-spec",
	"parked",
];

/** The next open, unblocked topic to work on (optionally excluding one id). */
export function nextFocus(
	topics: readonly DesignTopic[],
	excludeId?: string,
): DesignTopic | undefined {
	for (const status of NEXT_PRIORITY) {
		const match = topics.find(
			(topic) =>
				topic.status === status &&
				topic.id !== excludeId &&
				!isTopicBlocked(topic, topics),
		);
		if (match !== undefined) return match;
	}
	return undefined;
}

/** Compact product-field suffix for a topic list line, e.g. ` [P1 · owner: maja]`. */
export function formatTopicMeta(topic: Pick<DesignTopic, "priority" | "owner" | "target">): string {
	const parts: string[] = [];
	if (topic.priority.length > 0) parts.push(topic.priority);
	if (topic.owner.length > 0) parts.push(`owner: ${topic.owner}`);
	if (topic.target.length > 0) parts.push(`target: ${topic.target}`);
	return parts.length > 0 ? ` [${parts.join(" · ")}]` : "";
}

/** Human-readable ledger grouped by status, with a suggested next start. */
export function formatTopicList(topics: readonly DesignTopic[]): string {
	const lines = [`Design topics — ${topics.length} total (${LEDGER_PATH})`];
	for (const status of TOPIC_STATUSES) {
		const group = topics.filter((topic) => topic.status === status);
		if (group.length === 0) continue;
		lines.push("", `${status} (${group.length})`);
		for (const topic of group) {
			const next = topic.nextStep.length > 0 ? ` — next: ${topic.nextStep}` : "";
			const blockers = openBlockers(topic, topics);
			const blocked =
				blockers.length > 0 ? ` — blocked by ${formatOpenBlockers(blockers)}` : "";
			const meta = formatTopicMeta(topic);
			lines.push(`  ${topic.id}  ${topic.title}${next}${blocked}${meta}`);
		}
	}
	if (topics.length === 0) {
		lines.push("", "No topics yet. Add one with /forge design new <title>.");
		return lines.join("\n");
	}
	const next = nextFocus(topics);
	if (next !== undefined) {
		lines.push("", `Suggested next: /forge design start ${next.id} — ${next.title}`);
	} else if (topics.some((topic) => topic.status !== "done")) {
		lines.push("", "No unblocked open topic — resolve the blockers first.");
	}
	return lines.join("\n");
}
