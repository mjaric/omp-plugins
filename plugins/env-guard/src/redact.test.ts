import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_PATTERNS,
  createEngine,
  restoreDeep,
  restoreText,
  scrubDeep,
  scrubText,
} from "./redact";
import type { Fingerprint } from "./fingerprints";

const fps: Fingerprint[] = [
  { value: "s3cr3t-value-alpha", name: "ALPHA", source: "env" },
  { value: "s3cr3t-value", name: "BETA", source: "env" },
  { value: "dotenv-secret-value-1", name: "DOT_KEY", source: "dotenv" },
];

describe("createEngine", () => {
  it("sorts known values longest-first", () => {
    const engine = createEngine(fps, []);
    const values = engine.sortedValues.map((v) => v.value);
    const lengths = values.map((v) => v.length);
    for (let i = 1; i < lengths.length; i++) {
      expect(lengths[i]! <= lengths[i - 1]!).toBe(true);
    }
  });

  it("disambiguates colliding names with a counter", () => {
    const engine = createEngine(
      [
        { value: "value-one", name: "KEY", source: "env" },
        { value: "value-two", name: "KEY", source: "dotenv" },
      ],
      [],
    );
    const placeholders = engine.sortedValues.map((v) => v.placeholder);
    expect(new Set(placeholders).size).toBe(2);
    expect(engine.placeholderMap.get("$$EG:env:KEY$$")).toBe("value-one");
  });
});

describe("scrubText", () => {
  it("replaces a known value with a labelled placeholder", () => {
    const engine = createEngine(fps, []);
    expect(scrubText("token is s3cr3t-value-alpha here", engine)).toBe(
      "token is $$EG:env:ALPHA$$ here",
    );
  });

  it("replaces the longer value when a shorter one is its prefix", () => {
    // "s3cr3t-value" is a prefix of "s3cr3t-value-alpha"; longest-first must win.
    const engine = createEngine(fps, []);
    expect(scrubText("s3cr3t-value-alpha", engine)).toBe("$$EG:env:ALPHA$$");
  });

  it("replaces independent occurrences of a shorter value", () => {
    const engine = createEngine(fps, []);
    expect(scrubText("a s3cr3t-value b s3cr3t-value c", engine)).toBe(
      "a $$EG:env:BETA$$ b $$EG:env:BETA$$ c",
    );
  });

  it("leaves non-secret text unchanged", () => {
    const engine = createEngine(fps, []);
    const clean = "the quick brown fox jumps over the lazy dog";
    expect(scrubText(clean, engine)).toBe(clean);
  });

  it("is idempotent: scrubbing a scrubbed string is a no-op", () => {
    const engine = createEngine(fps, []);
    const once = scrubText("x s3cr3t-value-alpha y", engine);
    expect(scrubText(once, engine)).toBe(once);
  });

  it("does not mangle placeholders that merely contain a known value", () => {
    const engine = createEngine(fps, []);
    const preScrubbed = "ctx: $$EG:env:ALPHA$$";
    expect(scrubText(preScrubbed, engine)).toBe(preScrubbed);
  });

  it("detects pattern credentials not in the fingerprint set", () => {
    const engine = createEngine([], CREDENTIAL_PATTERNS);
    const out = scrubText("key=sk-abcdefghij0123456789abcdef", engine);
    expect(out).not.toContain("sk-abcdefghij0123456789abcdef");
    expect(out).toContain("$$EG:pattern:openai-key:");
  });

  it("restores pattern-captured values on the restore side", () => {
    const engine = createEngine([], CREDENTIAL_PATTERNS);
    const raw = "sk-abcdefghij0123456789abcdef";
    const scrubbed = scrubText("Authorization: Bearer " + raw, engine);
    expect(scrubbed).not.toContain(raw);
    expect(restoreText(scrubbed, engine)).toBe("Authorization: Bearer " + raw);
  });
});

describe("restoreText", () => {
  it("maps placeholders back to raw values", () => {
    const engine = createEngine(fps, []);
    const scrubbed = scrubText("Bearer s3cr3t-value-alpha and s3cr3t-value", engine);
    expect(restoreText(scrubbed, engine)).toBe(
      "Bearer s3cr3t-value-alpha and s3cr3t-value",
    );
  });

  it("passes through text without placeholders", () => {
    const engine = createEngine(fps, []);
    expect(restoreText("nothing here", engine)).toBe("nothing here");
  });
});

describe("scrubDeep / restoreDeep", () => {
  const payload = {
    model: "test",
    messages: [
      { role: "user", content: [{ type: "text", text: "env says s3cr3t-value-alpha" }] },
      { role: "tool", content: "result: s3cr3t-value" },
    ],
    tools: [{ name: "bash", description: "run s3cr3t-value-alpha" }],
  };

  it("scrubs every string in a nested payload", () => {
    const engine = createEngine(fps, []);
    const out = scrubDeep(payload, engine);
    const json = JSON.stringify(out);
    expect(json).not.toContain("s3cr3t-value-alpha");
    expect(json).not.toContain("s3cr3t-value");
    expect(json).toContain("$$EG:env:ALPHA$$");
  });

  it("returns the original reference when nothing changes", () => {
    const engine = createEngine(fps, []);
    const clean = { a: "hello", b: [1, 2, { c: "world" }] };
    expect(scrubDeep(clean, engine)).toBe(clean);
  });

  it("restores deep structures back to the original", () => {
    const engine = createEngine(fps, []);
    const scrubbed = scrubDeep(payload, engine);
    const restored = restoreDeep(scrubbed, engine);
    expect(JSON.stringify(restored)).toBe(JSON.stringify(payload));
  });

  it("handles null, numbers, booleans and mixed arrays", () => {
    const engine = createEngine(fps, []);
    const value: unknown = [null, 42, true, "s3cr3t-value", { x: { y: [null, "s3cr3t-value-alpha"] } }];
    const out = scrubDeep(value, engine);
    expect(JSON.stringify(out)).not.toContain("s3cr3t-value");
    expect((out as (unknown)[])[3]).toBe("$$EG:env:BETA$$");
  });
});
