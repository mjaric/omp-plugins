/**
 * `/forge design adr <T-NNN> <title...>` — scaffold a proposed ADR
 * deterministically. Allocates the next `NNNN`, writes
 * `docs/adr/NNNN-<slug>.md` with `status: proposed`, appends the
 * `docs/adr/README.md` index row, upserts the `docs/AGENTS.md` reverse-index
 * row, and links the ADR from the ledger topic without changing its status.
 * All validation runs before any write.
 */

import { dirname, join, posix } from "node:path";
import { ADR_DIR, ADR_INDEX_PATH, adrIdFor, nextAdrNumber } from "./adr";
import { listAdrPaths, upsertAdrIndex } from "./decide";
import { designFs, readRequiredFile, type DesignFs } from "./fs";
import { requireTopic, updateTopic, type DesignTopic } from "./ledger";
import { slugify } from "./notes";
import { AGENTS_PATH, upsertReverseRow } from "./reverse-index";

/** Result of scaffolding one proposed ADR. */
export interface AdrScaffoldResult {
	topic: DesignTopic;
	adrId: string;
	adrPath: string;
	title: string;
	indexAction: "added" | "updated";
	reverseIndexAction: "added" | "updated";
	linkAdded: boolean;
}

function cleanAdrTitle(rawTitle: string): string {
	const title = rawTitle.replace(/\s+/g, " ").trim().replaceAll("|", "/");
	if (title.length === 0) throw new Error("ADR title is empty");
	return title;
}

/** Deterministic proposed-ADR template matching the docs scaffold. */
export function renderAdrProposal(number: string, title: string): string {
	return [
		"---",
		"status: proposed",
		"---",
		"",
		`# ${number} — ${title}`,
		"",
		"## Context",
		"",
		"## Options",
		"",
		"1. ...",
		"",
		"## Decision",
		"",
		"## Consequences",
		"",
		"## Supersedes / Superseded by",
		"",
	].join("\n");
}

/**
 * Scaffold a proposed ADR for a ledger topic. Validates and computes every
 * file change before writing any of them.
 */
export function scaffoldAdr(
	cwd: string,
	rawTopicId: string,
	rawTitle: string,
	fs: DesignFs = designFs,
): AdrScaffoldResult {
	const title = cleanAdrTitle(rawTitle);
	const topic = requireTopic(cwd, rawTopicId, fs);
	const number = nextAdrNumber(listAdrPaths(cwd, fs));
	const adrId = adrIdFor(number);
	const adrPath = `${ADR_DIR}/${number}-${slugify(title)}.md`;
	const adrAbsolute = join(cwd, adrPath);
	if (fs.exists(adrAbsolute)) throw new Error(`${adrPath} already exists`);
	const content = renderAdrProposal(number, title);
	const readme = readRequiredFile(
		cwd,
		ADR_INDEX_PATH,
		fs,
		"create the ADR index (or run /forge setup) first",
	);
	const indexUpdate = upsertAdrIndex(
		readme,
		{ adrId, adrFile: posix.basename(adrPath), title },
		"proposed",
	);
	const agents = readRequiredFile(
		cwd,
		AGENTS_PATH,
		fs,
		"restore the docs rules (or run /forge setup) first",
	);
	const reverseUpdate = upsertReverseRow(agents, { id: adrId, kind: "ADR", definition: adrPath });
	const links = topic.links.includes(adrPath) ? topic.links : [...topic.links, adrPath];

	fs.mkdirp(dirname(adrAbsolute));
	fs.write(adrAbsolute, content);
	if (indexUpdate.markdown !== readme) fs.write(join(cwd, ADR_INDEX_PATH), indexUpdate.markdown);
	if (reverseUpdate.markdown !== agents) fs.write(join(cwd, AGENTS_PATH), reverseUpdate.markdown);
	const updatedTopic = updateTopic(cwd, topic.id, { links }, fs);
	if (updatedTopic === null) throw new Error(`failed to update ledger row ${topic.id}`);
	return {
		topic: updatedTopic,
		adrId,
		adrPath,
		title,
		indexAction: indexUpdate.action,
		reverseIndexAction: reverseUpdate.action,
		linkAdded: links.length > topic.links.length,
	};
}

/** Human-readable summary of an `adr` scaffold run. */
export function formatAdrScaffoldSummary(result: AdrScaffoldResult): string {
	const lines = [
		`forge design: ${result.adrId} scaffolded (status: proposed).`,
		`  ADR: ${result.adrPath}`,
		`  ${ADR_INDEX_PATH}: index row ${result.indexAction}`,
		`  ${AGENTS_PATH}: reverse-index row ${result.reverseIndexAction}`,
		`  ledger: ${result.topic.id} status: ${result.topic.status}${result.linkAdded ? " (ADR linked)" : ""}`,
	];
	return lines.join("\n");
}
