import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
	IMPL_LABEL,
	READY_FOR_AGENT_LABEL,
	READY_FOR_HUMAN_LABEL,
	desiredLabelsForConfig,
	formatMilestoneGuidance,
	guideSliceNames,
	manualLabelCommands,
	offerLabelBootstrap,
	parseRepoSlug,
	planLabelBootstrap,
	sliceLabelDefinition,
	sliceLabelName,
	type BootstrapFs,
	type LabelBootstrapClient,
	type LabelBootstrapContext,
	type LabelDefinition,
} from "./bootstrap";

const cwd = "/repo";

function guideMarkdown(): string {
	return [
		"# 99 — Implementation guide",
		"",
		"## Slices",
		"",
		"| Slice | Design topic | Scope | Gate |",
		"| --- | --- | --- | --- |",
		"| `<name>` | `T-NNN` | `REQ-<DOMAIN>-NNN` ids | `<gate>` |",
		"| 1 | T-001 | REQ-UI-001 | bun test |",
		"| auth core | T-002 | REQ-CORE-002 | bun test |",
		"",
		"## Next",
	].join("\n");
}

function fakeFs(files: Record<string, string> = {
	"docs/99-implementation-guide.md": guideMarkdown(),
}): BootstrapFs {
	const store = new Map(
		Object.entries(files).map(([relative, content]) => [join(cwd, relative), content]),
	);
	return {
		exists: (path) => store.has(path),
		read: (path) => store.get(path) ?? "",
	};
}

interface CreatedLabelCall {
	owner: string;
	repo: string;
	name: string;
	color: string;
	description: string;
}

interface LabelClientOptions {
	labels?: string[];
	failCreate?: Record<string, unknown>;
	failList?: boolean;
}

function mockLabelClient(options: LabelClientOptions = {}) {
	const createCalls: CreatedLabelCall[] = [];
	const listCalls: Array<{ owner: string; repo: string; per_page: number }> = [];
	const client: LabelBootstrapClient = {
		rest: {
			issues: {
				listLabelsForRepo: async (params) => {
					listCalls.push(params);
					if (options.failList === true) throw new Error("network down");
					return {
						data: (options.labels ?? []).map((name) => ({ name })),
					};
				},
				createLabel: async (params) => {
					createCalls.push(params);
					const failure = options.failCreate?.[params.name];
					if (failure !== undefined) throw failure;
					return {};
				},
			},
		},
	};
	return { client, createCalls, listCalls };
}

function mockCtx(confirmed: boolean, hasUI = true) {
	const notifications: Array<{ message: string; type: string }> = [];
	let confirmCalls = 0;
	const ctx: LabelBootstrapContext = {
		cwd,
		hasUI,
		ui: {
			notify: (message, type = "info") => notifications.push({ message, type }),
			confirm: async () => {
				confirmCalls += 1;
				return confirmed;
			},
		},
	};
	return { ctx, notifications, confirmCalls: () => confirmCalls };
}

describe("slice label names", () => {
	it("derives slice-<cell> and collapses whitespace to dashes", () => {
		expect(sliceLabelName("1")).toBe("slice-1");
		expect(sliceLabelName("auth core")).toBe("slice-auth-core");
		expect(sliceLabelName("  Slice   1  ")).toBe("slice-Slice-1");
		expect(sliceLabelDefinition("auth core")).toEqual({
			name: "slice-auth-core",
			color: "BFD4F2",
			description: "Delivery slice: auth core",
		});
	});

	it("reads concrete guide slices and ignores placeholder rows", () => {
		expect(guideSliceNames(cwd, fakeFs())).toEqual(["1", "auth core"]);
	});

	it("returns no slices when the guide is absent", () => {
		expect(guideSliceNames(cwd, fakeFs({}))).toEqual([]);
	});

	it("parses repo slugs and rejects malformed ones", () => {
		expect(parseRepoSlug("owner/name")).toEqual({ owner: "owner", name: "name" });
		expect(parseRepoSlug("owner")).toBeNull();
		expect(parseRepoSlug("owner/")).toBeNull();
		expect(parseRepoSlug("owner/ name")).toBeNull();
	});
});

describe("desiredLabelsForConfig", () => {
	it("keeps spec-upfront repos to impl + slice labels (no ready labels)", () => {
		const desired = desiredLabelsForConfig({}, ["1", "auth core"]);
		expect(desired.map((label) => label.name)).toEqual([
			"impl",
			"slice-1",
			"slice-auth-core",
		]);
		expect(desired[0]).toEqual(IMPL_LABEL);
		expect(desired[0]?.color).toBe("1D76DB");
	});

	it("includes both ready labels only in just-in-time mode", () => {
		const desired = desiredLabelsForConfig({ readyLabel: "ready-for-agent" }, ["1"]);
		expect(desired.map((label) => label.name)).toEqual([
			"impl",
			"slice-1",
			"ready-for-agent",
			"ready-for-human",
		]);
		const ready = desired.find((label) => label.name === "ready-for-agent");
		const human = desired.find((label) => label.name === "ready-for-human");
		expect(ready).toEqual(READY_FOR_AGENT_LABEL);
		expect(human).toEqual(READY_FOR_HUMAN_LABEL);
		expect(ready?.color).toBe("0E8A16");
		expect(human?.color).toBe("FBCA04");
	});

	it("dedupes slice labels case-insensitively and skips empty cells", () => {
		const desired = desiredLabelsForConfig({}, ["1", " 1 ", "", "   "]);
		expect(desired.map((label) => label.name)).toEqual(["impl", "slice-1"]);
	});
});

describe("planLabelBootstrap", () => {
	const desired: LabelDefinition[] = [
		IMPL_LABEL,
		sliceLabelDefinition("1"),
		READY_FOR_AGENT_LABEL,
	];

	it("returns only missing definitions, comparing names case-insensitively", () => {
		const missing = planLabelBootstrap(["IMPL", "slice-1"], desired);
		expect(missing).toEqual([READY_FOR_AGENT_LABEL]);
	});

	it("returns nothing when every desired label exists", () => {
		expect(planLabelBootstrap(["impl", "Slice-1", "READY-FOR-AGENT"], desired)).toEqual([]);
	});

	it("dedupes desired definitions", () => {
		const missing = planLabelBootstrap([], [IMPL_LABEL, { ...IMPL_LABEL }]);
		expect(missing.map((label) => label.name)).toEqual(["impl"]);
	});
});

describe("manualLabelCommands", () => {
	it("renders copy-pasteable gh label create commands", () => {
		const commands = manualLabelCommands("owner/name", [IMPL_LABEL]);
		expect(commands).toContain('gh label create "impl" --repo owner/name');
		expect(commands).toContain("--color 1D76DB");
		expect(commands).toContain('--description "Implementation task for a forge slice"');
	});
});

describe("offerLabelBootstrap", () => {
	const target = { repo: "owner/name" };

	it("is quiet and mutates nothing when labels are up to date", async () => {
		const { client, createCalls } = mockLabelClient({
			labels: ["impl", "slice-1", "slice-auth-core"],
		});
		const { ctx, notifications, confirmCalls } = mockCtx(true);
		const result = await offerLabelBootstrap(client, target, ctx, "forge setup", {
			fs: fakeFs(),
		});
		expect(result.outcome).toBe("not-needed");
		expect(createCalls).toHaveLength(0);
		expect(confirmCalls()).toBe(0);
		expect(notifications.map((item) => item.message).join("\n")).toContain("up to date");
	});

	it("creates missing impl/slice labels after confirmation without ready labels", async () => {
		const { client, createCalls } = mockLabelClient({ labels: [] });
		const { ctx, notifications } = mockCtx(true);
		const result = await offerLabelBootstrap(client, target, ctx, "forge setup", {
			fs: fakeFs(),
		});
		expect(result.outcome).toBe("applied");
		expect(result.created).toEqual(["impl", "slice-1", "slice-auth-core"]);
		expect(createCalls.map((call) => call.name)).toEqual([
			"impl",
			"slice-1",
			"slice-auth-core",
		]);
		expect(createCalls[0]).toEqual({
			owner: "owner",
			repo: "name",
			name: "impl",
			color: "1D76DB",
			description: "Implementation task for a forge slice",
		});
		expect(createCalls.some((call) => call.name.startsWith("ready-for-"))).toBe(false);
		expect(notifications.map((item) => item.message).join("\n")).toContain(
			"created 3 label(s)",
		);
	});

	it("creates ready labels when the config is just-in-time", async () => {
		const { client, createCalls } = mockLabelClient({
			labels: ["impl", "slice-1", "slice-auth-core"],
		});
		const { ctx } = mockCtx(true);
		const result = await offerLabelBootstrap(
			client,
			{ ...target, readyLabel: "ready-for-agent" },
			ctx,
			"forge update",
			{ fs: fakeFs() },
		);
		expect(result.outcome).toBe("applied");
		expect(createCalls.map((call) => call.name)).toEqual([
			"ready-for-agent",
			"ready-for-human",
		]);
		expect(createCalls[0]?.color).toBe("0E8A16");
		expect(createCalls[1]?.color).toBe("FBCA04");
	});

	it("decline leaves labels untouched and prints manual commands", async () => {
		const { client, createCalls } = mockLabelClient({ labels: ["impl"] });
		const { ctx, notifications, confirmCalls } = mockCtx(false);
		const result = await offerLabelBootstrap(client, target, ctx, "forge setup", {
			fs: fakeFs(),
		});
		expect(result.outcome).toBe("declined");
		expect(result.created).toEqual([]);
		expect(createCalls).toHaveLength(0);
		expect(confirmCalls()).toBe(1);
		const text = notifications.map((item) => item.message).join("\n");
		expect(text).toContain("labels left unchanged");
		expect(text).toContain('gh label create "slice-1" --repo owner/name');
	});

	it("no-UI path prints manual commands without confirming", async () => {
		const { client, createCalls } = mockLabelClient({ labels: ["impl"] });
		const { ctx, notifications, confirmCalls } = mockCtx(true, false);
		const result = await offerLabelBootstrap(client, target, ctx, "forge update", {
			fs: fakeFs(),
		});
		expect(result.outcome).toBe("declined");
		expect(createCalls).toHaveLength(0);
		expect(confirmCalls()).toBe(0);
		const text = notifications.map((item) => item.message).join("\n");
		expect(text).toContain("no UI to confirm");
		expect(text).toContain("gh label create");
	});

	it("reports 422 failures gracefully and creates the remaining labels", async () => {
		const rejected = Object.assign(new Error("Validation Failed"), { status: 422 });
		const { client, createCalls } = mockLabelClient({
			labels: [],
			failCreate: { "slice-1": rejected },
		});
		const { ctx, notifications } = mockCtx(true);
		const result = await offerLabelBootstrap(client, target, ctx, "forge setup", {
			fs: fakeFs(),
		});
		expect(result.outcome).toBe("applied");
		expect(result.created).toEqual(["impl", "slice-auth-core"]);
		expect(result.failed).toHaveLength(1);
		expect(result.failed[0]?.name).toBe("slice-1");
		expect(result.failed[0]?.reason).toContain("422");
		expect(result.failed[0]?.reason).toContain("/forge update");
		expect(createCalls).toHaveLength(3);
		const notes = notifications.map((item) => ({ ...item }));
		expect(notes.some((item) => item.type === "warning")).toBe(true);
		const warning = notes
			.filter((item) => item.type === "warning")
			.map((item) => item.message)
			.join("\n");
		expect(warning).toContain('gh label create "slice-1"');
		expect(warning).not.toContain('gh label create "impl"');
	});

	it("returns error when labels cannot be listed", async () => {
		const { client, createCalls } = mockLabelClient({ failList: true });
		const { ctx, notifications } = mockCtx(true);
		const result = await offerLabelBootstrap(client, target, ctx, "forge setup", {
			fs: fakeFs(),
		});
		expect(result.outcome).toBe("error");
		expect(createCalls).toHaveLength(0);
		expect(notifications.map((item) => item.message).join("\n")).toContain(
			"could not list labels",
		);
	});

	it("returns error for a malformed repo slug", async () => {
		const { client, listCalls } = mockLabelClient();
		const { ctx, notifications } = mockCtx(true);
		const result = await offerLabelBootstrap(
			client,
			{ repo: "owner" },
			ctx,
			"forge setup",
			{ fs: fakeFs() },
		);
		expect(result.outcome).toBe("error");
		expect(listCalls).toHaveLength(0);
		expect(notifications.map((item) => item.message).join("\n")).toContain("invalid repo");
	});
});

describe("formatMilestoneGuidance", () => {
	it("explains the Slice N — <title> convention with a creation example", () => {
		const text = formatMilestoneGuidance("owner/name", ["1", "auth core"]);
		expect(text).toContain("`Slice N — <title>`");
		expect(text).toContain("Guide slices: 1, auth core");
		expect(text).toContain(
			"gh api repos/owner/name/milestones -f title='Slice 1 — <title>'",
		);
	});

	it("falls back to owner/name when the repo is empty", () => {
		expect(formatMilestoneGuidance("", [])).toContain("repos/owner/name/milestones");
	});
});
