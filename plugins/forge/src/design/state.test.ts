import { describe, expect, it } from "bun:test";
import {
	addTopic,
	findTopic,
	readTopics,
	updateTopic,
	type LedgerFs,
} from "./ledger";
import {
	formatStateChange,
	parseStateStatus,
	setTopicState,
	STATE_STATUSES,
} from "./state";

const cwd = "/project";

function fakeFs(files: Record<string, string> = {}): LedgerFs {
	const store = { ...files };
	return {
		exists: (path) => Object.hasOwn(store, path),
		read: (path) => store[path] ?? "",
		write: (path, content) => {
			store[path] = content;
		},
		mkdirp: () => {},
	};
}

describe("parseStateStatus", () => {
	it("accepts every non-done ledger status", () => {
		for (const status of STATE_STATUSES) {
			expect(parseStateStatus(status)).toBe(status);
		}
		expect(parseStateStatus(" NEEDS-DECISION ")).toBe("needs-decision");
	});

	it("rejects done with a pointer to /forge design done", () => {
		expect(() => parseStateStatus("done")).toThrow(/\/forge design done/);
	});

	it("rejects an unknown status and lists the allowed values", () => {
		expect(() => parseStateStatus("doing")).toThrow(/allowed: captured, refining/);
	});
});

describe("setTopicState", () => {
	it("updates only the ledger status and reports the transition", () => {
		const fs = fakeFs();
		const topic = addTopic(cwd, "Persistence", fs);
		updateTopic(cwd, topic.id, { status: "refining", nextStep: "pick store" }, fs);
		const change = setTopicState(cwd, "t-1", "needs-decision", fs);
		expect(change.previous).toBe("refining");
		expect(change.topic.status).toBe("needs-decision");
		expect(change.topic.nextStep).toBe("pick store");
		const stored = findTopic(readTopics(cwd, fs), "T-001");
		expect(stored?.status).toBe("needs-decision");
		expect(formatStateChange(change)).toBe("T-001: refining → needs-decision");
	});

	it("reports an unchanged transition", () => {
		const fs = fakeFs();
		const topic = addTopic(cwd, "Persistence", fs);
		const change = setTopicState(cwd, topic.id, "captured", fs);
		expect(formatStateChange(change)).toBe("T-001: captured (unchanged)");
	});

	it("rejects an unknown topic", () => {
		expect(() => setTopicState(cwd, "T-999", "refining", fakeFs())).toThrow(
			/unknown topic "T-999"/,
		);
	});

	it("rejects done before touching the ledger", () => {
		const fs = fakeFs();
		const topic = addTopic(cwd, "Persistence", fs);
		expect(() => setTopicState(cwd, topic.id, "done", fs)).toThrow(/\/forge design done/);
		expect(findTopic(readTopics(cwd, fs), "T-001")?.status).toBe("captured");
	});
});
