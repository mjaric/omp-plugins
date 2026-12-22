/**
 * YAML frontmatter status helpers shared by the docs check and `/forge design
 * decide`. The frontmatter is a minimal `---` block with a `status:` key; we
 * only parse and replace that one key and leave the rest of the file intact.
 */

export interface FrontmatterInfo {
	hasFrontmatter: boolean;
	status?: string;
}

function normalizedLine(line: string): string {
	return line.replace(/\r$/, "").trim();
}

/** Index of the closing `---` line, or -1 when there is no frontmatter block. */
function frontmatterEnd(lines: readonly string[]): number {
	if (normalizedLine(lines[0] ?? "") !== "---") return -1;
	for (let index = 1; index < lines.length; index++) {
		if (normalizedLine(lines[index] ?? "") === "---") return index;
	}
	return -1;
}

function findStatusLine(frontmatter: readonly string[]): string | undefined {
	for (const raw of frontmatter) {
		const match = /^status\s*:\s*(.*)$/.exec(raw.trim());
		if (match === null) continue;
		const value = (match[1] ?? "").trim().replace(/^["']|["']$/g, "");
		if (value.length > 0) return value;
	}
	return undefined;
}

/** Parse the frontmatter `status:` value from a Markdown document. */
export function parseFrontmatterStatus(markdown: string): FrontmatterInfo {
	const lines = markdown.split("\n");
	const end = frontmatterEnd(lines);
	if (end === -1) return { hasFrontmatter: false };
	const status = findStatusLine(lines.slice(1, end));
	return status === undefined ? { hasFrontmatter: true } : { hasFrontmatter: true, status };
}

/**
 * Replace only the frontmatter `status:` value, preserving the rest of the
 * document. Returns null when there is no frontmatter or no status key.
 */
export function replaceFrontmatterStatus(markdown: string, value: string): string | null {
	const lines = markdown.split("\n");
	const end = frontmatterEnd(lines);
	if (end === -1) return null;
	for (let index = 1; index < end; index++) {
		const raw = lines[index] ?? "";
		const hasCr = raw.endsWith("\r");
		const line = hasCr ? raw.slice(0, -1) : raw;
		const match = /^(\s*status\s*:\s*)(.*?)(\s*)$/.exec(line);
		if (match === null) continue;
		const current = (match[2] ?? "").trim();
		const quote = quotedWith(current);
		const prefix = match[1] ?? "";
		const suffix = match[3] ?? "";
		lines[index] = `${prefix}${quote}${value}${quote}${suffix}${hasCr ? "\r" : ""}`;
		return lines.join("\n");
	}
	return null;
}

function quotedWith(value: string): string {
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return '"';
	if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return "'";
	return "";
}
