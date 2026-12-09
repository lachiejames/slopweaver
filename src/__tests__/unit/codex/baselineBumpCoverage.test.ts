import { describe, expect, it } from "vitest";
import {
  coverageRefusalLines,
  type JudgedRecord,
  judgeRecords,
  recordApplies,
  setAsideLines,
  unprovenWideningLines,
} from "../../../codex/baselineBumpCoverage.js";
import { type UnwitnessedManifest, unwitnessedDetail } from "../../../codex/baselineBumpWitness.js";
import type { BumpRecord } from "../../../codex/bumpRecordStore.js";
import { type BumpRow, digestOf, rowKey } from "../../../devLint/baselineBump.js";
import type { Loosening } from "../../../devLint/baselineRegistry.js";

const BASE = "a".repeat(40);
const SIZE = ".baselines/file-size-baseline.json";
const WIDE: BumpRow = { cause: "widening", entry: "offenders:tools/gen.ts", file: SIZE, from: null, to: 319 };
const GROW: BumpRow = { cause: "growth", entry: "offenders:src/a.ts", file: SIZE, from: 300, to: 310 };

/** A record declaring the given rows. */
function record({ rows, reason = "r" }: { rows: readonly BumpRow[]; reason?: string }): BumpRecord {
  const digest = digestOf({ base: BASE, rows });
  return { manifest: { base: BASE, digest, loosenings: rows, reason }, path: `ledgers/baseline-bumps/${digest}.json` };
}

const strip = ({ row }: { row: BumpRow }): Loosening => ({
  entry: row.entry,
  file: row.file,
  from: row.from,
  to: row.to,
});
const keys = ({ rows }: { rows: readonly BumpRow[] }): ReadonlySet<string> =>
  new Set(rows.map((row) => rowKey({ row: strip({ row }) })));

/** An eligible record witnessed CLEAN on this head by the named pass. */
const witnessed = ({ one, by = "clean-pass" }: { one: BumpRecord; by?: string }): JudgedRecord => ({
  ineligible: [],
  record: one,
  witness: { by, kind: "witnessed" },
});

/** An eligible record with no qualifying witness, contradicted by the named CURRENT BROKEN passes. */
const unwitnessed = ({
  one,
  contradictedBy = [],
}: {
  one: BumpRecord;
  contradictedBy?: readonly string[];
}): JudgedRecord => ({
  ineligible: [],
  record: one,
  witness: { contradictedBy, detail: `${one.path} has no Codex witness`, kind: "unwitnessed" },
});

describe("recordApplies", () => {
  it("applies when every declared row is loosened, cause aside", () => {
    expect(recordApplies({ loosenedKeys: keys({ rows: [WIDE, GROW] }), record: record({ rows: [WIDE] }) })).toBe(true);
  });

  it("does not apply when one declared row is not loosened", () => {
    expect(recordApplies({ loosenedKeys: keys({ rows: [WIDE] }), record: record({ rows: [WIDE, GROW] }) })).toBe(false);
  });
});

describe("unprovenWideningLines", () => {
  it("names a widening row on a file the change touched, and passes a growth row on one", () => {
    const one = record({ rows: [WIDE, GROW] });
    expect(unprovenWideningLines({ changedPaths: new Set(["tools/gen.ts", "src/a.ts"]), record: one })).toEqual([
      `  ${one.path}: declares ${SIZE} offenders:tools/gen.ts as widening, but the change touches the file it ` +
        "names, so this record cannot cover the row",
    ]);
  });

  it("is empty when the widening file is untouched", () => {
    expect(unprovenWideningLines({ changedPaths: new Set(["src/a.ts"]), record: record({ rows: [WIDE] }) })).toEqual(
      [],
    );
  });
});

describe("judgeRecords", () => {
  const one = record({ rows: [WIDE] });
  const found: UnwitnessedManifest = {
    candidates: [],
    command: "take it",
    contradictedBy: ["broken-pass"],
    digest: one.manifest.digest,
    path: one.path,
    propertyId: "baseline-bump-x",
  };

  it("marks a record witnessed only with the CLEAN pass that witnessed it", () => {
    expect(
      judgeRecords({
        cleanWitnesses: new Map([[one.path, "clean-pass"]]),
        placed: [{ ineligible: [], record: one }],
        unwitnessed: new Map(),
      }),
    ).toEqual([{ ineligible: [], record: one, witness: { by: "clean-pass", kind: "witnessed" } }]);
  });

  it("reads a record the witness read found no fault in, but named no CLEAN pass for, as covering nothing", () => {
    expect(
      judgeRecords({ cleanWitnesses: new Map(), placed: [{ ineligible: [], record: one }], unwitnessed: new Map() }),
    ).toEqual([
      {
        ineligible: [],
        record: one,
        witness: {
          contradictedBy: [],
          detail: `${one.path}: its witness read named no CLEAN pass, so it covers nothing`,
          kind: "unwitnessed",
        },
      },
    ]);
  });

  it("carries every CURRENT BROKEN pass, and asks nothing of an ineligible record", () => {
    const judged = judgeRecords({
      cleanWitnesses: new Map([[one.path, "clean-pass"]]),
      placed: [
        { ineligible: [], record: one },
        { ineligible: ["  misbased line"], record: one },
      ],
      unwitnessed: new Map([[one.path, found]]),
    });
    expect(judged[0]!.witness).toEqual({
      contradictedBy: ["broken-pass"],
      detail: unwitnessedDetail({ unwitnessed: found }),
      kind: "unwitnessed",
    });
    expect(judged[1]).toEqual({ ineligible: ["  misbased line"], record: one, witness: undefined });
  });
});

describe("coverageRefusalLines", () => {
  it("sets aside a CURRENT BROKEN record when CLEAN-witnessed records cover every row it declares", () => {
    const foreign = record({ reason: "another branch's change", rows: [WIDE] });
    const own = record({ reason: "this change", rows: [WIDE, GROW] });
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ contradictedBy: ["a10b279a"], one: foreign }), witnessed({ one: own })],
        loosened: [strip({ row: WIDE }), strip({ row: GROW })],
      }),
    ).toEqual([]);
  });

  it("sets aside a pull request's own BROKEN record re-declared over the same rows with a reason witnessed CLEAN", () => {
    const first = record({ reason: "the reason Codex judged BROKEN", rows: [WIDE, GROW] });
    const second = record({ reason: "a true reason, witnessed CLEAN on this diff", rows: [WIDE, GROW] });
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ contradictedBy: ["broken"], one: first }), witnessed({ one: second })],
        loosened: [strip({ row: WIDE }), strip({ row: GROW })],
      }),
    ).toEqual([]);
  });

  it("refuses a CURRENT BROKEN record, first and once, while a row it declares has no CLEAN-witnessed cover", () => {
    const broken = record({ reason: "the first try", rows: [WIDE, GROW] });
    const partial = record({ reason: "covers one row", rows: [WIDE] });
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ contradictedBy: ["broken"], one: broken }), witnessed({ one: partial })],
        loosened: [strip({ row: WIDE }), strip({ row: GROW })],
      }),
    ).toEqual([
      `  ${broken.path} has no Codex witness`,
      `  ${SIZE} offenders:src/a.ts: 300 -> 310 (no applicable store bump record declaring it has a qualifying Codex witness)`,
    ]);
  });

  it("refuses a CURRENT BROKEN record standing alone", () => {
    const broken = record({ rows: [WIDE] });
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ contradictedBy: ["broken"], one: broken })],
        loosened: [strip({ row: WIDE })],
      }),
    ).toEqual([
      `  ${broken.path} has no Codex witness`,
      `  ${SIZE} offenders:tools/gen.ts: null -> 319 (no applicable store bump record declaring it has a qualifying Codex witness)`,
    ]);
  });

  it("never lets an INELIGIBLE record marked witnessed cover a contradicted record's row", () => {
    const broken = record({ reason: "another branch's change", rows: [WIDE] });
    const misbased = record({ reason: "this change", rows: [WIDE] });
    const ineligibleButWitnessed: JudgedRecord = {
      ineligible: ["  misbased line"],
      record: misbased,
      witness: { by: "clean-pass", kind: "witnessed" },
    };
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ contradictedBy: ["broken"], one: broken }), ineligibleButWitnessed],
        loosened: [strip({ row: WIDE })],
      }),
    ).toEqual([
      `  ${broken.path} has no Codex witness`,
      `  ${SIZE} offenders:tools/gen.ts: null -> 319 (no applicable store bump record declaring it has a qualifying Codex witness)`,
      "  misbased line",
    ]);
  });

  it("is empty when every row is covered by a witnessed record", () => {
    const both = record({ rows: [WIDE, GROW] });
    expect(
      coverageRefusalLines({
        judged: [witnessed({ one: both })],
        loosened: [strip({ row: WIDE }), strip({ row: GROW })],
      }),
    ).toEqual([]);
  });

  it("clears a row one witnessed record covers, whatever an uncontradicted stale record beside it declares", () => {
    const stale = record({ reason: "the first try", rows: [WIDE] });
    const good = record({ reason: "the second", rows: [WIDE, GROW] });
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ one: stale }), witnessed({ one: good })],
        loosened: [strip({ row: WIDE }), strip({ row: GROW })],
      }),
    ).toEqual([]);
  });

  it("names an undeclared row, and a declared row with why each declaring record could not cover it", () => {
    const misbased = record({ rows: [WIDE] });
    const lonely: JudgedRecord = { ineligible: ["  misbased line"], record: misbased, witness: undefined };
    expect(coverageRefusalLines({ judged: [lonely], loosened: [strip({ row: WIDE }), strip({ row: GROW })] })).toEqual([
      `  ${SIZE} offenders:tools/gen.ts: null -> 319 (no applicable store bump record declaring it has a qualifying Codex witness)`,
      `  ${SIZE} offenders:src/a.ts: 300 -> 310 (no applicable store bump record declares this loosening)`,
      "  misbased line",
    ]);
  });

  it("gives an unwitnessed record's reason once, though it declares two uncovered rows", () => {
    const both = record({ rows: [WIDE, GROW] });
    expect(
      coverageRefusalLines({
        judged: [unwitnessed({ one: both })],
        loosened: [strip({ row: WIDE }), strip({ row: GROW })],
      }),
    ).toEqual([
      `  ${SIZE} offenders:tools/gen.ts: null -> 319 (no applicable store bump record declaring it has a qualifying Codex witness)`,
      `  ${SIZE} offenders:src/a.ts: 300 -> 310 (no applicable store bump record declaring it has a qualifying Codex witness)`,
      `  ${both.path} has no Codex witness`,
    ]);
  });
});

describe("setAsideLines", () => {
  it("names the set-aside record with its BROKEN passes, and each covering record with its CLEAN pass", () => {
    const broken = record({ reason: "another branch's change", rows: [WIDE, GROW] });
    const wide = record({ reason: "covers the widening", rows: [WIDE] });
    const grow = record({ reason: "covers the growth", rows: [GROW] });
    expect(
      setAsideLines({
        judged: [
          unwitnessed({ contradictedBy: ["a10b279a", "b20c389b"], one: broken }),
          witnessed({ by: "2ad4beb3", one: wide }),
          witnessed({ by: "3be5cfc4", one: grow }),
        ],
      }),
    ).toEqual([
      `${broken.path} (CURRENT BROKEN a10b279a, b20c389b) set aside: every row it declares is covered by ` +
        `${wide.path} (CLEAN 2ad4beb3), ${grow.path} (CLEAN 3be5cfc4)`,
    ]);
  });

  it("names nothing for a contradicted record that refuses, an uncontradicted one, or a clean landing", () => {
    const broken = record({ reason: "the first try", rows: [WIDE, GROW] });
    const partial = record({ reason: "covers one row", rows: [WIDE] });
    const stale = record({ reason: "never contradicted", rows: [WIDE] });
    expect(
      setAsideLines({
        judged: [
          unwitnessed({ contradictedBy: ["broken"], one: broken }),
          unwitnessed({ one: stale }),
          witnessed({ one: partial }),
        ],
      }),
    ).toEqual([]);
    expect(setAsideLines({ judged: [witnessed({ one: partial })] })).toEqual([]);
  });
});
