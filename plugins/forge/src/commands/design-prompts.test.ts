import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import type { DesignFs } from "../design/fs";
import type { DesignTopic } from "../design/ledger";
import {
	commandPromptUi,
	DESIGN_CANCELLED,
	listContentDocs,
	pickAdr,
	pickContentDoc,
	pickTopic,
	promptSelect,
	promptText,
	type PromptNoticeType,
	type PromptOption,
	type PromptUi,
	type PromptUiHost,
} from "./design-prompts";

const cwd = "/project";

/** In-memory filesystem; keys are repo-relative, dirs are derived from files. */
function fakeFs(files: Record<string, string>): DesignFs {
	const store = new Map<string, string>();
	const dirs = new Set<string>([cwd]);
	for (const [rel, content] of Object.entries(files)) {
		const absolute = join(cwd, rel);
		store.set(absolute, content);
		let dir = dirname(absolute);
		while (dir.length >= cwd.length) {
			dirs.add(dir);
			if (dir === cwd) break;
			dir = dirname(dir);
		}
	}
	return {
		exists: (path) => store.has(path) || dirs.has(path.replace(/\/+$/, "")),
		read: (path) => store.get(path) ?? "",
		write: (path, content) => {
			store.set(path, content);
		},
		mkdirp: () => {},
		list: (dir) => [...store.keys()].filter((path) => path.startsWith(`${dir}/`)).sort(),
	};
}

function topic(id: string, title: string, status: DesignTopic["status"]): DesignTopic {
	return {
		id,
		title,
		status,
		nextStep: "",
		blockedBy: [],
		links: [],
		priority: "",
		owner: "",
		target: "",
	};
}

interface UiScript {
	input?: Array<string | undefined>;
	select?: Array<string | undefined>;
	hasUI?: boolean;
}

interface FakeUi {
	ui: PromptUi;
	inputs: Array<{ title: string; placeholder: string | undefined }>;
	selects: Array<{ title: string; options: PromptOption[] }>;
	notices: Array<{ message: string; type: PromptNoticeType }>;
}

function fakeUi(script: UiScript = {}): FakeUi {
	const inputs: FakeUi["inputs"] = [];
	const selects: FakeUi["selects"] = [];
	const notices: FakeUi["notices"] = [];
	const inputQueue = [...(script.input ?? [])];
	const selectQueue = [...(script.select ?? [])];
	const ui: PromptUi = {
		hasUI: script.hasUI ?? true,
		input: (title, placeholder) => {
			inputs.push({ title, placeholder });
			return Promise.resolve(inputQueue.shift());
		},
		select: (title, options) => {
			selects.push({ title, options });
			return Promise.resolve(selectQueue.shift());
		},
		notify: (message, type = "info") => {
			notices.push({ message, type });
		},
	};
	return { ui, inputs, selects, notices };
}

describe("promptText", () => {
	it("trims typed text and forwards the placeholder", async () => {
		const fake = fakeUi({ input: ["  Project lifecycle  "] });
		const value = await promptText(fake.ui, "Topic title", "Short title");
		expect(value).toBe("Project lifecycle");
		expect(fake.inputs).toEqual([{ title: "Topic title", placeholder: "Short title" }]);
		expect(fake.notices).toEqual([]);
	});

	it("returns an empty string for an empty submission", async () => {
		const fake = fakeUi({ input: [""] });
		expect(await promptText(fake.ui, "Title")).toBe("");
	});

	it("returns undefined and warns on cancel", async () => {
		const fake = fakeUi({ input: [undefined] });
		expect(await promptText(fake.ui, "Title")).toBeUndefined();
		expect(fake.notices).toEqual([{ message: DESIGN_CANCELLED, type: "warning" }]);
	});

	it("does nothing without UI", async () => {
		const fake = fakeUi({ hasUI: false, input: ["ignored"] });
		expect(await promptText(fake.ui, "Title")).toBeUndefined();
		expect(fake.inputs).toHaveLength(0);
		expect(fake.notices).toHaveLength(0);
	});
});

describe("promptSelect", () => {
	it("passes options through and returns the selected label", async () => {
		const options: PromptOption[] = [
			"captured",
			{ label: "refining", description: "Work in progress" },
		];
		const fake = fakeUi({ select: ["refining"] });
		expect(await promptSelect(fake.ui, "Status", options)).toBe("refining");
		expect(fake.selects).toEqual([{ title: "Status", options }]);
	});

	it("returns undefined and warns on cancel", async () => {
		const fake = fakeUi({ select: [undefined] });
		expect(await promptSelect(fake.ui, "Status", ["captured"])).toBeUndefined();
		expect(fake.notices).toEqual([{ message: DESIGN_CANCELLED, type: "warning" }]);
	});

	it("warns without opening a selector when there are no options", async () => {
		const fake = fakeUi({ select: ["x"] });
		expect(await promptSelect(fake.ui, "Status", [])).toBeUndefined();
		expect(fake.selects).toHaveLength(0);
		expect(fake.notices).toEqual([
			{ message: "forge design: nothing to select.", type: "warning" },
		]);
	});

	it("does nothing without UI", async () => {
		const fake = fakeUi({ hasUI: false, select: ["captured"] });
		expect(await promptSelect(fake.ui, "Status", ["captured"])).toBeUndefined();
		expect(fake.selects).toHaveLength(0);
	});
});

describe("pickTopic", () => {
	const topics = [
		topic("T-001", "Vision", "refining"),
		topic("T-002", "Requirements capture", "captured"),
	];

	it("labels topics with id, title, and status and maps the selection back to the id", async () => {
		const fake = fakeUi({ select: ["T-002 — Requirements capture (captured)"] });
		expect(await pickTopic(fake.ui, topics)).toBe("T-002");
		expect(fake.selects[0]?.options).toEqual([
			"T-001 — Vision (refining)",
			"T-002 — Requirements capture (captured)",
		]);
		expect(fake.notices).toEqual([]);
	});

	it("returns undefined when the selector returns an unknown label", async () => {
		const fake = fakeUi({ select: ["T-999 — Unknown (done)"] });
		expect(await pickTopic(fake.ui, topics)).toBeUndefined();
	});

	it("warns when there are no topics", async () => {
		const fake = fakeUi({ select: ["T-001"] });
		expect(await pickTopic(fake.ui, [])).toBeUndefined();
		expect(fake.selects).toHaveLength(0);
		expect(fake.notices[0]?.message).toContain("no matching topics");
		expect(fake.notices[0]?.type).toBe("warning");
	});

	it("warns on cancel", async () => {
		const fake = fakeUi({ select: [undefined] });
		expect(await pickTopic(fake.ui, topics)).toBeUndefined();
		expect(fake.notices).toEqual([{ message: DESIGN_CANCELLED, type: "warning" }]);
	});
});

describe("pickAdr", () => {
	it("lists docs/adr NNNN files and returns the selected path", async () => {
		const fs = fakeFs({
			"docs/adr/README.md": "# ADRs\n",
			"docs/adr/0002-world.md": "# 0002 World\n",
			"docs/adr/0001-scope.md": "# 0001 Scope\n",
		});
		const fake = fakeUi({ select: ["docs/adr/0002-world.md"] });
		expect(await pickAdr(fake.ui, cwd, fs)).toBe("docs/adr/0002-world.md");
		expect(fake.selects[0]?.options).toEqual([
			"docs/adr/0001-scope.md",
			"docs/adr/0002-world.md",
		]);
	});

	it("warns when no ADR exists", async () => {
		const fs = fakeFs({ "docs/adr/README.md": "# ADRs\n" });
		const fake = fakeUi({ select: ["docs/adr/0001-scope.md"] });
		expect(await pickAdr(fake.ui, cwd, fs)).toBeUndefined();
		expect(fake.selects).toHaveLength(0);
		expect(fake.notices[0]?.message).toContain("no ADRs found");
	});
});

describe("pickContentDoc", () => {
	it("lists existing vision, glossary, and requirements files", () => {
		const fs = fakeFs({
			"docs/vision.md": "vision",
			"docs/glossary.md": "glossary",
			"docs/requirements/ui.md": "ui",
			"docs/requirements/nested/core.md": "core",
			"docs/notes.md": "ignored",
		});
		expect(listContentDocs(cwd, fs)).toEqual([
			"docs/vision.md",
			"docs/glossary.md",
			"docs/requirements/nested/core.md",
			"docs/requirements/ui.md",
		]);
	});

	it("returns the selected content doc", async () => {
		const fs = fakeFs({
			"docs/vision.md": "vision",
			"docs/requirements/ui.md": "ui",
		});
		const fake = fakeUi({ select: ["docs/requirements/ui.md"] });
		expect(await pickContentDoc(fake.ui, cwd, fs)).toBe("docs/requirements/ui.md");
		expect(fake.selects[0]?.options).toEqual([
			"docs/vision.md",
			"docs/requirements/ui.md",
		]);
	});

	it("warns when no content doc exists", async () => {
		const fs = fakeFs({ "docs/notes.md": "not a content doc" });
		const fake = fakeUi({ select: ["docs/vision.md"] });
		expect(await pickContentDoc(fake.ui, cwd, fs)).toBeUndefined();
		expect(fake.selects).toHaveLength(0);
		expect(fake.notices[0]?.message).toContain("no content docs found");
	});
});

describe("commandPromptUi", () => {
	it("adapts a command context host", async () => {
		const calls: string[] = [];
		const host: PromptUiHost = {
			hasUI: true,
			ui: {
				input: async (title) => {
					calls.push(`input:${title}`);
					return "  value  ";
				},
				select: async () => "picked",
				notify: (message) => {
					calls.push(`notify:${message}`);
				},
			},
		};
		const ui = commandPromptUi(host);
		expect(await promptText(ui, "Title")).toBe("value");
		expect(calls).toEqual(["input:Title"]);
	});
});
