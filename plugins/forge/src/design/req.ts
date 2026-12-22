/**
 * `/forge design req <T-NNN> <REQ-ID|DOMAIN> <statement>` — record one
 * requirement definition deterministically. A DOMAIN allocates the next
 * `REQ-<DOMAIN>-<NNN>` (`max + 1` across defined requirements); an explicit
 * `REQ-ID` is used as given. Creates or appends the domain requirements file
 * (`docs/requirements/<domain>.md`), upserts the `docs/AGENTS.md`
 * reverse-index row, links the file from the ledger topic, and demotes an
 * `accepted` requirements file back to `draft` when a new draft requirement is
 * added. The statement must cite at least one goal defined in
 * `docs/vision.md` and no undefined `G<n>`. All validation runs before any
 * write.
 */

import { dirname, join, relative } from "node:path";
import {
	CONTENT_STATUSES,
	definedGoalIds,
	definedReqIds,
	mentionedGoalIds,
	REQ_DOMAIN_RE,
	REQ_ID_RE,
	VISION_PATH,
} from "./check-docs";
import { parseFrontmatterStatus, replaceFrontmatterStatus } from "./frontmatter";
import { designFs, readRequiredFile, type DesignFs } from "./fs";
import { requireTopic, updateTopic, type DesignTopic } from "./ledger";
import { AGENTS_PATH, upsertReverseRow } from "./reverse-index";

export const REQUIREMENTS_DIR = "docs/requirements";

/** Result of recording one requirement definition. */
export interface ReqResult {
	topic: DesignTopic;
	reqId: string;
	reqPath: string;
	created: boolean;
	previousFileStatus: string | null;
	fileStatus: string;
	demoted: boolean;
	reverseIndexAction: "added" | "updated";
	linkAdded: boolean;
}

function parseReqDomain(reqId: string): string {
	if (!REQ_ID_RE.test(reqId)) {
		throw new Error(
			`invalid requirement id "${reqId}" — expected REQ-<DOMAIN>-<NNN> (e.g. REQ-UI-001)`,
		);
	}
	return REQ_DOMAIN_RE.exec(reqId)?.[1] ?? "";
}

/** Repo-relative requirements file path for a domain segment. */
export function reqDocumentPath(domain: string): string {
	return `${REQUIREMENTS_DIR}/${domain.toLowerCase()}.md`;
}

/** Repo-relative sorted Markdown paths under `docs/requirements/`. */
export function listRequirementPaths(cwd: string, fs: DesignFs = designFs): string[] {
	const absoluteDir = join(cwd, REQUIREMENTS_DIR);
	if (!fs.exists(absoluteDir)) return [];
	return fs
		.list(absoluteDir)
		.map((absolute) => relative(cwd, absolute).replaceAll("\\", "/").replace(/^\.\//, ""))
		.filter((path) => path.endsWith(".md"))
		.sort();
}

const REQ_DOMAIN_ARG_RE = /^[A-Za-z0-9]+$/;
const REQ_ID_PARTS_RE = /^REQ-([A-Z0-9]+)-(\d{3,})[a-z]?$/;

/** Normalize a `DOMAIN` argument (`ui` -> `UI`), rejecting invalid shapes. */
export function normalizeReqDomain(rawDomain: string): string {
	const domain = rawDomain.trim().toUpperCase();
	if (!REQ_DOMAIN_ARG_RE.test(domain)) {
		throw new Error(
			`invalid requirement domain "${rawDomain}" — expected letters/digits (e.g. UI), ` +
				"or an explicit REQ-<DOMAIN>-<NNN> id",
		);
	}
	return domain;
}

function reqIdNumberForDomain(id: string, domain: string): number | null {
	const match = REQ_ID_PARTS_RE.exec(id);
	if (match === null || match[1] !== domain) return null;
	return Number.parseInt(match[2] ?? "0", 10);
}

/**
 * Allocate the next requirement id for `rawDomain`:
 * `REQ-<DOMAIN>-<NNN>` = max numeric suffix for that domain across existing
 * defined REQ ids in `docs/requirements/**` + 1 (zero-padded to 3 digits).
 * A lowercase suffix (`REQ-UI-001a`) counts as its base number (`001`).
 */
export function nextReqId(cwd: string, rawDomain: string, fs: DesignFs = designFs): string {
	const domain = normalizeReqDomain(rawDomain);
	let max = 0;
	for (const path of listRequirementPaths(cwd, fs)) {
		for (const id of definedReqIds(fs.read(join(cwd, path)))) {
			const number = reqIdNumberForDomain(id, domain);
			if (number !== null && number > max) max = number;
		}
	}
	return `REQ-${domain}-${String(max + 1).padStart(3, "0")}`;
}

function assertReqIdUnused(cwd: string, reqId: string, fs: DesignFs): void {
	for (const path of listRequirementPaths(cwd, fs)) {
		const ids = definedReqIds(fs.read(join(cwd, path)));
		if (ids.includes(reqId)) throw new Error(`${reqId} is already defined in ${path}`);
	}
}

function validateStatementGoals(cwd: string, statement: string, fs: DesignFs): void {
	const vision = readRequiredFile(
		cwd,
		VISION_PATH,
		fs,
		"add goals under docs/vision.md (or run /forge setup) first",
	);
	const defined = new Set(definedGoalIds(vision));
	const mentions = [...new Set(mentionedGoalIds(statement))];
	const undefinedGoals = mentions.filter((id) => !defined.has(id));
	if (undefinedGoals.length > 0) {
		throw new Error(
			`requirement statement cites undefined goal id ${undefinedGoals.join(", ")} — ` +
				`define it in ${VISION_PATH} first`,
		);
	}
	if (mentions.length === 0) {
		throw new Error(
			`requirement statement must cite at least one goal from ${VISION_PATH} (e.g. "(G1)")`,
		);
	}
}

function validateRequirementStatus(path: string, markdown: string): string {
	const info = parseFrontmatterStatus(markdown);
	const allowed = CONTENT_STATUSES.join(", ");
	if (!info.hasFrontmatter) {
		throw new Error(`${path}: missing YAML frontmatter (status must be one of: ${allowed})`);
	}
	if (info.status === undefined) {
		throw new Error(`${path}: frontmatter missing status (allowed: ${allowed})`);
	}
	if (!(CONTENT_STATUSES as readonly string[]).includes(info.status)) {
		throw new Error(`${path}: invalid status "${info.status}" (allowed: ${allowed})`);
	}
	return info.status;
}

function appendDefinition(markdown: string, line: string): string {
	const base = markdown.replace(/\n+$/, "");
	const lastLine = base.slice(base.lastIndexOf("\n") + 1).trim();
	const separator = /^#{1,6}\s/.test(lastLine) ? "\n\n" : "\n";
	return `${base}${separator}${line}\n`;
}

function renderRequirementFile(domain: string, line: string): string {
	return ["---", "status: draft", "---", "", `# ${domain} requirements`, "", line, ""].join(
		"\n",
	);
}

function buildRequirementFile(
	cwd: string,
	reqPath: string,
	domain: string,
	line: string,
	fs: DesignFs,
): { content: string; created: boolean; previousStatus: string | null; demoted: boolean } {
	const absolute = join(cwd, reqPath);
	if (!fs.exists(absolute)) {
		return {
			content: renderRequirementFile(domain, line),
			created: true,
			previousStatus: null,
			demoted: false,
		};
	}
	const existing = fs.read(absolute);
	const previousStatus = validateRequirementStatus(reqPath, existing);
	const demoted = previousStatus === "accepted";
	const withStatus = demoted ? replaceFrontmatterStatus(existing, "draft") ?? existing : existing;
	return {
		content: appendDefinition(withStatus, line),
		created: false,
		previousStatus,
		demoted,
	};
}

/**
 * Record a requirement definition for a ledger topic. Validates and computes
 * every file change before writing any of them.
 */
export function recordRequirement(
	cwd: string,
	rawTopicId: string,
	rawReqId: string,
	rawStatement: string,
	fs: DesignFs = designFs,
): ReqResult {
	const reqId = rawReqId.trim();
	const domain = parseReqDomain(reqId);
	const statement = rawStatement.replace(/\s+/g, " ").trim();
	if (statement.length === 0) throw new Error(`requirement ${reqId} statement is empty`);
	validateStatementGoals(cwd, statement, fs);
	const topic = requireTopic(cwd, rawTopicId, fs);
	assertReqIdUnused(cwd, reqId, fs);
	const reqPath = reqDocumentPath(domain);
	const line = `- \`[${reqId}]\` ${statement}`;
	const file = buildRequirementFile(cwd, reqPath, domain, line, fs);
	const agents = readRequiredFile(
		cwd,
		AGENTS_PATH,
		fs,
		"restore the docs rules (or run /forge setup) first",
	);
	const reverseUpdate = upsertReverseRow(agents, { id: reqId, kind: "REQ", definition: reqPath });
	const links = topic.links.includes(reqPath) ? topic.links : [...topic.links, reqPath];

	if (file.created) fs.mkdirp(dirname(join(cwd, reqPath)));
	fs.write(join(cwd, reqPath), file.content);
	if (reverseUpdate.markdown !== agents) fs.write(join(cwd, AGENTS_PATH), reverseUpdate.markdown);
	const updatedTopic = updateTopic(cwd, topic.id, { links }, fs);
	if (updatedTopic === null) throw new Error(`failed to update ledger row ${topic.id}`);
	const fileStatus = file.created ? "draft" : file.demoted ? "draft" : (file.previousStatus ?? "draft");
	return {
		topic: updatedTopic,
		reqId,
		reqPath,
		created: file.created,
		previousFileStatus: file.previousStatus,
		fileStatus,
		demoted: file.demoted,
		reverseIndexAction: reverseUpdate.action,
		linkAdded: links.length > topic.links.length,
	};
}

/** Human-readable summary of a `req` run. */
export function formatReqSummary(result: ReqResult): string {
	const action = result.created ? "created" : "appended";
	const demoted = result.demoted ? " (demoted from accepted)" : "";
	const lines = [
		`forge design: ${result.reqId} recorded.`,
		`  file: ${result.reqPath} (${action}; status: ${result.fileStatus}${demoted})`,
		`  ${AGENTS_PATH}: reverse-index row ${result.reverseIndexAction}`,
		`  ledger: ${result.topic.id}${result.linkAdded ? " (REQ linked)" : ""}`,
	];
	return lines.join("\n");
}
