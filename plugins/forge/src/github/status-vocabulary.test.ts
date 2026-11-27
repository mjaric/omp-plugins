import { describe, expect, it } from "bun:test";
import type { StatusOptions } from "../config/forge-toml";
import {
	roleOptionId,
	rolesForOptionId,
	rolesShareColumn,
	statusNameToId,
} from "./status-vocabulary";

const fiveColumn: StatusOptions = {
	backlog: "opt_backlog",
	ready: "opt_ready",
	inProgress: "opt_progress",
	inReview: "opt_review",
	done: "opt_done",
};

// A four-column board (Todo / Blocked / In progress / Done): backlog, ready and
// in review all live in the Todo column.
const fourColumn: StatusOptions = {
	backlog: "opt_todo",
	ready: "opt_todo",
	inProgress: "opt_progress",
	inReview: "opt_todo",
	done: "opt_done",
};

describe("roleOptionId", () => {
	it("maps every canonical role to its configured option", () => {
		expect(roleOptionId(fiveColumn, "backlog")).toBe("opt_backlog");
		expect(roleOptionId(fiveColumn, "ready")).toBe("opt_ready");
		expect(roleOptionId(fiveColumn, "inProgress")).toBe("opt_progress");
		expect(roleOptionId(fiveColumn, "inReview")).toBe("opt_review");
		expect(roleOptionId(fiveColumn, "done")).toBe("opt_done");
	});
});

describe("rolesForOptionId", () => {
	it("returns a single role when columns are distinct", () => {
		expect(rolesForOptionId(fiveColumn, "opt_ready")).toEqual(["ready"]);
		expect(rolesForOptionId(fiveColumn, "opt_review")).toEqual(["inReview"]);
	});

	it("returns every collapsed role, ready first so a shared column still advances", () => {
		expect(rolesForOptionId(fourColumn, "opt_todo")).toEqual(["ready", "inReview", "backlog"]);
	});

	it("returns nothing for an option no role uses", () => {
		expect(rolesForOptionId(fourColumn, "opt_blocked")).toEqual([]);
	});
});

describe("rolesShareColumn", () => {
	it("detects a collapsed vocabulary", () => {
		expect(rolesShareColumn(fourColumn, "backlog", "ready")).toBe(true);
		expect(rolesShareColumn(fourColumn, "ready", "inReview")).toBe(true);
		expect(rolesShareColumn(fourColumn, "ready", "done")).toBe(false);
	});

	it("reports distinct columns as separate", () => {
		expect(rolesShareColumn(fiveColumn, "backlog", "ready")).toBe(false);
	});
});

describe("statusNameToId", () => {
	it("accepts snake_case, spaced and hyphenated role names", () => {
		expect(statusNameToId(fiveColumn, "in_review")).toBe("opt_review");
		expect(statusNameToId(fiveColumn, "In review")).toBe("opt_review");
		expect(statusNameToId(fiveColumn, "in-review")).toBe("opt_review");
		expect(statusNameToId(fiveColumn, "in progress")).toBe("opt_progress");
	});

	it("passes an unknown name through unchanged", () => {
		expect(statusNameToId(fiveColumn, "Blocked")).toBe("Blocked");
	});
});
