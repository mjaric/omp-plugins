import { describe, expect, test } from "bun:test";

import { checkDispatchPolicy, observeDispatch } from "./forge-handoff.ts";

const base = {
  requestId: "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  operationId: "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e",
  projectId: "kadabra",
  profile: "default",
  dispatchHostId: "tebra",
};

describe("observeDispatch", () => {
  test("a structured issue number is an accepted handoff", () => {
    const outcome = observeDispatch({ ...base, details: { issue: 42 } });
    expect(outcome.outcome).toBe("accepted");
    if (outcome.outcome !== "accepted") return;
    expect(outcome.issue_number).toBe(42);
    expect(outcome.request_id).toBe(base.requestId);
    expect(outcome.dispatch_host_id).toBe("tebra");
  });

  test("an error result is classified, never accepted", () => {
    const outcome = observeDispatch({
      ...base,
      errorText: "forge dispatch: #42 blocked by open issues: #7.",
    });
    expect(outcome.outcome).toBe("refused");
    if (outcome.outcome !== "refused") return;
    expect(outcome.code).toBe("FORGE_BLOCKED");
  });

  test("a success-shaped result without the structured issue is uncertain", () => {
    for (const details of [undefined, {}, { issue: "42" }, { issue: 0 }, { issue: 4.5 }]) {
      const outcome = observeDispatch({ ...base, ...(details ? { details } : {}) });
      expect(outcome.outcome).toBe("uncertain");
      if (outcome.outcome !== "uncertain") return;
      expect(outcome.code).toBe("ADMISSION_UNKNOWN");
    }
  });
});

describe("checkDispatchPolicy", () => {
  const policy = () => ({
    configuredDispatchHostId: "tebra",
    requesterHostId: "tebra",
    alreadyInProgress: false,
  });

  test("the configured dispatch host may proceed", () => {
    expect(checkDispatchPolicy(policy())).toBeNull();
  });

  test("another host is refused", () => {
    const refusal = checkDispatchPolicy({ ...policy(), requesterHostId: "soko" });
    expect(refusal?.code).toBe("FORGE_WRONG_DISPATCH_HOST");
  });

  test("an issue already in progress is refused", () => {
    const refusal = checkDispatchPolicy({ ...policy(), alreadyInProgress: true });
    expect(refusal?.code).toBe("FORGE_ALREADY_IN_PROGRESS");
  });

  test("the host check wins over the in-progress check", () => {
    const refusal = checkDispatchPolicy({
      ...policy(),
      requesterHostId: "soko",
      alreadyInProgress: true,
    });
    expect(refusal?.code).toBe("FORGE_WRONG_DISPATCH_HOST");
  });
});
