/**
 * Parity guard between the plugin's refusal predicate table and the vendored
 * duke fixture (slice B20g).
 *
 * Source of the vendored copy:
 *   /Users/mjaric/prj/kadabra-rs/duke/tests/fixtures/forge/refusal-mapping.json
 * Sync rule: the copy in test/fixtures/ is refreshed DELIBERATELY (manual
 * re-copy whenever the duke-side table changes); the plugin never fetches
 * from the duke checkout at test time and stays standalone. This test is the
 * drift guard: any divergence between REFUSAL_PREDICATES and the vendored
 * fixture fails here, naming the row index and both keyword lists.
 */

import { describe, expect, test } from "bun:test";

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