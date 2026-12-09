/**
 * The `codex` import leg's reading half, run dry (no store): what it projects, refuses and reports from the pre-store
 * tree. The writes themselves are proven against a real Postgres in `subprocess/codex/codexPassStore.test.ts`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runCodexLeg } from "../../../../cli/commands/store/importCodexLeg.js";
import { presentPassIds } from "../../../../cli/commands/store/importCodexRetire.js";
import { passRecordText } from "../../../../codex/passStorePort.js";
import { fixtureCodexRecord } from "../../../pageReviewFixture.js";

const NUL = String.fromCodePoint(0);
const ID = {
  bad: "00000000-0000-4000-8000-0000000000b2",
  good: "00000000-0000-4000-8000-0000000000a2",
  nul: "00000000-0000-4000-8000-0000000000c2",
};
const SENTINEL_NOTE =
  "1 finished pass(es) whose record will not project, or whose directory is not named by a pass id, held as " +
  "unreadable sentinel rows, which every witness read refuses on until the legacy record is fixed or removed and the " +
  "import rerun";
const DRY_NOTE = "a dry run retires no byte-less pass row: judging one reads the store, which a dry run never opens";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A pre-store tree holding the named pass directories, each with the record text given and, unless named, an artifact. */
function preStoreTree({
  passes,
  unpublished = [],
}: {
  passes: Readonly<Record<string, string>>;
  unpublished?: readonly string[];
}): string {
  const root = mkdtempSync(join(tmpdir(), "codex-leg-"));
  dirs.push(root);
  for (const [name, recordText] of Object.entries(passes)) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "record.json"), recordText);
    if (!unpublished.includes(name)) {
      writeFileSync(join(root, name, "artifact.md"), `# ${name}\n`);
    }
  }
  return root;
}

describe("runCodexLeg, dry", () => {
  it("states a tree that was never written as absent, not as a failure", async () => {
    const missing = join(tmpdir(), "codex-leg-no-such-tree");
    const outcome = await runCodexLeg({
      client: undefined,
      expectRetired: undefined,
      home: "/h/leg",
      orchestrationDir: missing,
    });
    expect([outcome.absentSource, outcome.projected, outcome.refused]).toEqual([missing, 0, []]);
  });

  it("refuses an expected count over a tree that was never written, before any write: it judges nothing", async () => {
    const missing = join(tmpdir(), "codex-leg-no-such-tree");
    const outcome = await runCodexLeg({
      client: undefined,
      expectRetired: 3,
      home: "/h/leg",
      orchestrationDir: missing,
    });
    expect([outcome.written, outcome.refused.map((refusal) => refusal.message)]).toEqual([
      0,
      [
        expect.stringContaining(
          "--expect-retired 3, but there is no legacy tree to judge against; nothing was written",
        ),
      ],
    ]);
  });

  it("projects a well-formed pass, refuses a malformed one by id and holds it as a sentinel, and skips a scratch sibling", async () => {
    const good = fixtureCodexRecord({ artifactId: ID.good });
    const root = preStoreTree({
      passes: {
        [ID.bad]: "not json",
        [ID.good]: passRecordText({ record: good }),
        [`${ID.good}.scratch`]: "not json either",
      },
    });
    const outcome = await runCodexLeg({
      client: undefined,
      expectRetired: undefined,
      home: "/h/leg",
      orchestrationDir: root,
    });
    expect([outcome.projected, outcome.written, outcome.refused.length]).toEqual([1, 0, 1]);
    expect(outcome.refused[0]!.message).toContain(ID.bad);
    expect(outcome.notes).toEqual([SENTINEL_NOTE, DRY_NOTE]);
  });

  it("holds a FINISHED directory not named by a pass id as a sentinel, and skips an unfinished one", async () => {
    const good = fixtureCodexRecord({ artifactId: ID.good });
    const stray = fixtureCodexRecord({ artifactId: "not-a-uuid" });
    const root = preStoreTree({
      passes: {
        [ID.good]: passRecordText({ record: good }),
        "not-a-uuid": passRecordText({ record: stray }),
        "not-a-uuid-either": passRecordText({ record: stray }),
      },
      unpublished: ["not-a-uuid-either"],
    });
    const outcome = await runCodexLeg({
      client: undefined,
      expectRetired: undefined,
      home: "/h/leg",
      orchestrationDir: root,
    });
    expect([outcome.projected, outcome.refused.length]).toEqual([1, 0]);
    expect(outcome.notes).toEqual([
      "1 unfinished director(ies) not named by a pass id (a UUID) skipped and left in place, imported nowhere",
      SENTINEL_NOTE,
      DRY_NOTE,
    ]);
  });

  it("skips and notes a pass with no artifact.md, which never finished publishing and is never evidence", async () => {
    const good = fixtureCodexRecord({ artifactId: ID.good });
    const half = fixtureCodexRecord({ artifactId: ID.nul });
    const root = preStoreTree({
      passes: { [ID.good]: passRecordText({ record: good }), [ID.nul]: passRecordText({ record: half }) },
      unpublished: [ID.nul],
    });
    const outcome = await runCodexLeg({
      client: undefined,
      expectRetired: undefined,
      home: "/h/leg",
      orchestrationDir: root,
    });
    expect([outcome.projected, outcome.refused.length]).toEqual([1, 0]);
    expect(outcome.notes).toEqual([
      "1 pass director(ies) with no artifact.md, a pass that never finished publishing, skipped and left in place",
      DRY_NOTE,
    ]);
  });

  it("notes the NULs the searchable columns cannot hold", async () => {
    const record = fixtureCodexRecord({ artifactId: ID.nul });
    const withNul = { ...record, outcome: { ...record.outcome, rawFinalResponse: `a${NUL}b` } };
    const root = preStoreTree({ passes: { [ID.nul]: passRecordText({ record: withNul }) } });
    const outcome = await runCodexLeg({
      client: undefined,
      expectRetired: undefined,
      home: "/h/leg",
      orchestrationDir: root,
    });
    expect(outcome.projected).toBe(1);
    expect(outcome.notes).toEqual([
      "1 NUL(s) in 1 pass(es) stored as U+FFFD in the searchable columns, which neither Postgres text nor jsonb can hold; the exact bytes keep them",
      DRY_NOTE,
    ]);
  });
});

describe("presentPassIds", () => {
  it("lists every UUID-named directory, finished or not, lowercased, and nothing else", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-present-"));
    dirs.push(root);
    mkdirSync(join(root, ID.good));
    mkdirSync(join(root, ID.bad.toUpperCase()));
    mkdirSync(join(root, `${ID.nul}.scratch`));
    mkdirSync(join(root, "not-a-uuid"));
    writeFileSync(join(root, ID.nul), "a file, not a pass directory");

    expect(presentPassIds({ orchestrationDir: root }).toSorted()).toEqual([ID.good, ID.bad].toSorted());
  });

  it("answers an empty list for an empty tree", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-present-"));
    dirs.push(root);
    expect(presentPassIds({ orchestrationDir: root })).toEqual([]);
  });
});
