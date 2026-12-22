/**
 * Interactive prompt helpers for `/forge design` commands.
 *
 * Kept free of TUI dependencies: commands pass a small `PromptUi` surface and
 * tests use a fake. Cancelling any prompt notifies
 * `forge design: cancelled.` and returns `undefined`, so handlers can stop
 * without mutating anything.
 */

import { join } from "node:path";
import { GLOSSARY_PATH, VISION_PATH } from "../design/check-docs";
import { listAdrPaths } from "../design/decide";
import { designFs, type DesignFs } from "../design/fs";
import type { DesignTopic } from "../design/ledger";
import { listRequirementPaths } from "../design/req";

export type PromptNoticeType = "info" | "warning" | "error";

/** One select option: a label string or a labelled item with a description. */
export type PromptOption = string | { label: string; description?: string };

/** Minimal UI surface the design prompts need (injectable in tests). */
export interface PromptUi {
	hasUI: boolean;
	input(title: string, placeholder?: string): Promise<string | undefined>;
	select(title: string, options: PromptOption[]): Promise<string | undefined>;
	notify(message: string, type?: PromptNoticeType): void;
}

/** Host shape matching `ExtensionCommandContext`'s UI surface. */
export interface PromptUiHost {
	readonly hasUI: boolean;
	readonly ui: {
		input(title: string, placeholder?: string): Promise<string | undefined>;
		select(title: string, options: PromptOption[]): Promise<string | undefined>;
		notify(message: string, type?: PromptNoticeType): void;
	};
}

export const DESIGN_CANCELLED = "forge design: cancelled.";

/** Adapt a command context (or any matching host) to a flat `PromptUi`. */
export function commandPromptUi(host: PromptUiHost): PromptUi {
	return {
		hasUI: host.hasUI,
		input: (title, placeholder) => host.ui.input(title, placeholder),
		select: (title, options) => host.ui.select(title, options),
		notify: (message, type) => host.ui.notify(message, type),
	};
}

/** Prompt for one line of text; returns the trimmed value, `undefined` on cancel. */
export async function promptText(
	ui: PromptUi,
	title: string,
	placeholder?: string,
): Promise<string | undefined> {
	if (!ui.hasUI) return undefined;
	const value = await ui.input(title, placeholder);
	if (value === undefined) {
		ui.notify(DESIGN_CANCELLED, "warning");
		return undefined;
	}
	return value.trim();
}

/** Prompt for one option label; returns the selected label, `undefined` on cancel. */
export async function promptSelect(
	ui: PromptUi,
	title: string,
	options: readonly PromptOption[],
): Promise<string | undefined> {
	if (!ui.hasUI) return undefined;
	if (options.length === 0) {
		ui.notify("forge design: nothing to select.", "warning");
		return undefined;
	}
	const selected = await ui.select(title, [...options]);
	if (selected === undefined) {
		ui.notify(DESIGN_CANCELLED, "warning");
		return undefined;
	}
	return selected;
}

/** Topics that are still open (anything not `done`). */
export function openTopics(topics: readonly DesignTopic[]): DesignTopic[] {
	return topics.filter((topic) => topic.status !== "done");
}

/** Selection label for one topic, e.g. `T-003 — Title (status)`. */
export function topicLabel(topic: DesignTopic): string {
	return `${topic.id} — ${topic.title} (${topic.status})`;
}

/** Pick a topic by id; the selected label maps back to the topic id safely. */
export async function pickTopic(
	ui: PromptUi,
	topics: readonly DesignTopic[],
	title = "Select a design topic",
): Promise<string | undefined> {
	if (topics.length === 0) {
		ui.notify(
			"forge design: no matching topics in docs/design/topics.md — add one with /forge design new <title>.",
			"warning",
		);
		return undefined;
	}
	const labels = topics.map(topicLabel);
	const selected = await promptSelect(ui, title, labels);
	if (selected === undefined) return undefined;
	const index = labels.indexOf(selected);
	if (index === -1) return undefined;
	return topics[index]?.id;
}

/** Pick one existing ADR path under `docs/adr/`. */
export async function pickAdr(
	ui: PromptUi,
	cwd: string,
	fs: DesignFs = designFs,
): Promise<string | undefined> {
	const paths = listAdrPaths(cwd, fs);
	if (paths.length === 0) {
		ui.notify(
			"forge design: no ADRs found under docs/adr/ — scaffold one with /forge design adr.",
			"warning",
		);
		return undefined;
	}
	const selected = await promptSelect(ui, "Select an ADR", paths);
	if (selected === undefined || !paths.includes(selected)) return undefined;
	return selected;
}

/** Existing content docs: vision, glossary, and requirements Markdown files. */
export function listContentDocs(cwd: string, fs: DesignFs = designFs): string[] {
	const visible = [VISION_PATH, GLOSSARY_PATH].filter((path) => fs.exists(join(cwd, path)));
	return [...visible, ...listRequirementPaths(cwd, fs)];
}

/** Pick one existing content doc (`docs/vision.md`, `docs/glossary.md`, requirements). */
export async function pickContentDoc(
	ui: PromptUi,
	cwd: string,
	fs: DesignFs = designFs,
): Promise<string | undefined> {
	const paths = listContentDocs(cwd, fs);
	if (paths.length === 0) {
		ui.notify(
			"forge design: no content docs found (docs/vision.md, docs/glossary.md, docs/requirements/**/*.md).",
			"warning",
		);
		return undefined;
	}
	const selected = await promptSelect(ui, "Select a content document", paths);
	if (selected === undefined || !paths.includes(selected)) return undefined;
	return selected;
}
