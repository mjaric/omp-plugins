/**
 * Two-sided parity guard for the vendored duke refusal fixture
 * (slice B20g: TS ⇄ vendored; slice B20k: vendored ⇄ duke source).
 *
 * Side 1 (TS ⇄ vendored): REFUSAL_PREDICATES in forge-bridge.ts must match the
 * vendored copy row-for-row, error_code-for-error_code, keywords order-sensitive.
 * Side 2 (vendored ⇄ duke source): the vendored copy must stay byte-identical to
 * the duke source fixture whenever the duke checkout is present:
 *   /Users/mjaric/prj/kadabra-rs/duke/tests/fixtures/forge/refusal-mapping.json
 * Sync rule: the copy in test/fixtures/ is refreshed DELIBERATELY (manual re-copy
 * whenever the duke-side table changes); the plugin never fetches from the duke
 * checkout at test time and stays standalone — if the checkout is absent the
 * source-side check skips with an explicit message naming the missing path.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { REFUSAL_PREDICATES } from "./forge-bridge.ts";
import fixtureJson from "../test/fixtures/refusal-mapping.json";

interface FixtureRow {
  error_code: string;
  keywords: string[];
}

interface Fixture {
  keyword_source: string;
  mapping: FixtureRow[];
}

const fixture = fixtureJson as Fixture;

describe("refusal keyword parity: forge-bridge REFUSAL_PREDICATES <-> vendored duke fixture", () => {
  test("fixture keyword_source names the plugin predicate table", () => {
    expect(fixture.keyword_source).toBe("plugins/duke/src/forge-bridge.ts REFUSAL_PREDICATES");
  });

  test("row count matches between plugin table and fixture", () => {
    expect(REFUSAL_PREDICATES.length).toBe(fixture.mapping.length);
  });

  test("per-row error_code and ordered keywords match the fixture", () => {
    const diffs: string[] = [];
    const rowCount = Math.max(REFUSAL_PREDICATES.length, fixture.mapping.length);
    for (let i = 0; i < rowCount; i++) {
      const tsRow = REFUSAL_PREDICATES[i];
      const fxRow = fixture.mapping[i];
      if (!tsRow || !fxRow) {
        diffs.push(
          `row ${i}: missing on one side ` +
            `(TS REFUSAL_PREDICATES: ${tsRow ? "present" : "absent"}, ` +
            `fixture mapping: ${fxRow ? "present" : "absent"})`
        );
        continue;
      }
      if (tsRow.code !== fxRow.error_code) {
        diffs.push(
          `row ${i}: error_code mismatch — TS "${tsRow.code}" vs fixture "${fxRow.error_code}"`
        );
      }
      const tsKeywords: readonly string[] = tsRow.keywords;
      const fxKeywords: string[] = fxRow.keywords;
      const keywordsEqual =
        tsKeywords.length === fxKeywords.length &&
        tsKeywords.every((keyword, j) => keyword === fxKeywords[j]);
      if (!keywordsEqual) {
        diffs.push(
          `row ${i} (error_code ${tsRow.code}): keyword list mismatch (order-sensitive) — ` +
            `TS keywords ${JSON.stringify(tsKeywords)} vs fixture keywords ${JSON.stringify(fxKeywords)}`
        );
      }
    }
    expect(diffs).toEqual([]);
  });
});

const DUKE_SOURCE_FIXTURE = "/Users/mjaric/prj/kadabra-rs/duke/tests/fixtures/forge/refusal-mapping.json";
const VENDORED_FIXTURE = join(import.meta.dir, "..", "test", "fixtures", "refusal-mapping.json");
const dukeSourcePresent = await Bun.file(DUKE_SOURCE_FIXTURE).exists();

describe("refusal fixture parity: vendored copy <-> duke source checkout (slice B20k)", () => {
  if (!dukeSourcePresent) {
    console.warn(
      `SKIP: duke source fixture not found at ${DUKE_SOURCE_FIXTURE}; plugin suite runs standalone, nothing fetched`
    );
  }
  test.skipIf(!dukeSourcePresent)("vendored refusal-mapping.json is byte-identical to the duke source fixture", async () => {
    const vendoredText = await Bun.file(VENDORED_FIXTURE).text();
    const dukeText = await Bun.file(DUKE_SOURCE_FIXTURE).text();
    if (dukeText === vendoredText) {
      return;
    }
    throw new Error(driftReport(dukeText, vendoredText));
  });
});

function driftReport(dukeText: string, vendoredText: string): string {
  const shared = Math.min(dukeText.length, vendoredText.length);
  let firstDiff = 0;
  while (firstDiff < shared && dukeText[firstDiff] === vendoredText[firstDiff]) {
    firstDiff++;
  }
  let dukeLine = 1;
  let dukeLineStart = 0;
  for (let k = 0; k < firstDiff; k++) {
    if (dukeText[k] === "\n") {
      dukeLine++;
      dukeLineStart = k + 1;
    }
  }
  let vendoredLine = 1;
  let vendoredLineStart = 0;
  for (let k = 0; k < firstDiff; k++) {
    if (vendoredText[k] === "\n") {
      vendoredLine++;
      vendoredLineStart = k + 1;
    }
  }
  const dukeCtx = JSON.stringify(
    dukeText.slice(Math.max(0, firstDiff - 30), Math.min(dukeText.length, firstDiff + 30))
  );
  const vendoredCtx = JSON.stringify(
    vendoredText.slice(Math.max(0, firstDiff - 30), Math.min(vendoredText.length, firstDiff + 30))
  );
  return [
    "vendored refusal-mapping.json drifts from the duke source fixture:",
    `  duke source: ${DUKE_SOURCE_FIXTURE} (${dukeText.length} bytes)`,
    `  vendored   : ${VENDORED_FIXTURE} (${vendoredText.length} bytes)`,
    `  first differing byte at duke line ${dukeLine} col ${firstDiff - dukeLineStart + 1} / vendored line ${vendoredLine} col ${firstDiff - vendoredLineStart + 1}`,
    `  duke     : ${dukeCtx}`,
    `  vendored : ${vendoredCtx}`,
    "refresh rule: re-copy the fixture from the duke checkout DELIBERATELY (see header); never auto-fetch",
  ].join("\n");
}