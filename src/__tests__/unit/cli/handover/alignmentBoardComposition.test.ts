/*
 * The board composition `handover list` and `handover alignment-board` share, and the refresh that writes the
 * Alignment projection off it into the store: a whole default board is written, anything less is refused and never
 * reaches the store, and a write the store refuses says so without failing the verb. Plus the projection's own error
 * factories, which every caller displays.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { refreshAlignmentBoard } from "../../../../cli/commands/handover/alignmentBoardRefresh.js";
import { composedBoard, scannedBoard } from "../../../../cli/commands/handover/boardComposition.js";
import { deadlineIn } from "../../../../cli/commands/handover/probeSweep.js";
import {
  ALIGNMENT_BOARD_STORE_SOURCE,
  AlignmentBoardProjectionErrors,
} from "../../../../handover/alignmentBoardProjectionErrors.js";
import { type AlignmentBoardProjectionPort } from "../../../../handover/alignmentBoardProjectionStore.js";
import { EMPTY_TAG_FILTER } from "../../../../handover/tagFilter.js";
import { stateHomePaths } from "../../../../stateHome.js";
import {
  memoryAlignmentBoardProjectionPort,
  unavailableAlignmentBoardProjectionPort,
} from "../../../alignmentBoardProjectionFixture.js";
import { FIXTURE_OUTAGE_REASON, memorySingletonStore } from "../../../singletonRegisterFixture.js";

const VERB = "handover alignment-board";
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-aligncomp-"));
  homes.push(home);
  mkdirSync(stateHomePaths({ home }).handovers, { recursive: true });
  return home;
}

/** Scan and compose a home's board exactly as the rebuild does, then refresh the projection off it. */
function refreshed({
  home,
  handoverDir,
  projectionStore,
}: {
  home: string;
  handoverDir: string;
  projectionStore: AlignmentBoardProjectionPort;
}): ReturnType<typeof refreshAlignmentBoard> {
  const scanned = scannedBoard({ handoverDir, home, verb: VERB });
  if (scanned.kind === "failed") {
    throw new Error(`the scan failed: ${scanned.why}`);
  }
  const composition = {
    ...scanned.board,
    base: undefined,
    deadline: deadlineIn({ seconds: 60 }),
    filter: EMPTY_TAG_FILTER,
    handoverDir,
    home,
    runCommands: false,
    verb: VERB,
  };
  const { models, sweep } = composedBoard(composition);
  return refreshAlignmentBoard({
    ...composition,
    models,
    projectionStore,
    scanStartedIso: "2026-10-25T00:00:00.000Z",
    sweep,
  });
}

describe("the shared board composition", () => {
  it("scans an empty board as no docs and nothing unreadable, and composes no rows", () => {
    const home = freshHome();
    const handoverDir = stateHomePaths({ home }).handovers;
    const scanned = scannedBoard({ handoverDir, home, verb: VERB });
    expect(scanned.kind).toBe("scanned");
    const board = (scanned as Extract<typeof scanned, { kind: "scanned" }>).board;
    expect([board.docs.length, board.unreadable.length]).toEqual([0, 0]);
    const { models, sweep } = composedBoard({
      ...board,
      base: undefined,
      deadline: deadlineIn({ seconds: 60 }),
      filter: EMPTY_TAG_FILTER,
      handoverDir,
      home,
      runCommands: false,
      verb: VERB,
    });
    expect([models.length, sweep.unresolved]).toEqual([0, 0]);
  });

  it("reports a doc name that is not a regular file as unreadable", () => {
    const home = freshHome();
    const handoverDir = stateHomePaths({ home }).handovers;
    mkdirSync(join(handoverDir, "broken.md"));
    const scanned = scannedBoard({ handoverDir, home, verb: VERB });
    expect((scanned as Extract<typeof scanned, { kind: "scanned" }>).board.unreadable.length).toBe(1);
  });
});

describe("refreshAlignmentBoard", () => {
  it("writes the projection off a whole default board into the store", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const projectionStore = memoryAlignmentBoardProjectionPort({ store });
    const result = await refreshed({ handoverDir: stateHomePaths({ home }).handovers, home, projectionStore });
    expect([result.refused, result.notWritten, result.projection.rows.length]).toEqual([undefined, undefined, 0]);
    expect(store.rows.get(home)!.revision).toBe(1);
  });

  it("refuses, and never opens the store, when a doc would not read", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    mkdirSync(join(stateHomePaths({ home }).handovers, "broken.md"));
    const result = await refreshed({
      handoverDir: stateHomePaths({ home }).handovers,
      home,
      projectionStore: memoryAlignmentBoardProjectionPort({ store }),
    });
    expect(result.refused).toBe("1 doc file(s) would not read");
    expect([store.opened, store.rows.size]).toEqual([0, 0]);
  });

  it("refuses a board scanned from anywhere but the home's own handovers", async () => {
    const home = freshHome();
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    const result = await refreshed({
      handoverDir: elsewhere,
      home,
      projectionStore: memoryAlignmentBoardProjectionPort(),
    });
    expect(result.refused).toBe(`it scanned ${elsewhere}, not the home's own ${stateHomePaths({ home }).handovers}`);
  });

  it("serves a whole board the store would not take, naming why rather than failing", async () => {
    const home = freshHome();
    const result = await refreshed({
      handoverDir: stateHomePaths({ home }).handovers,
      home,
      projectionStore: unavailableAlignmentBoardProjectionPort(),
    });
    expect([result.refused, result.projection.rows.length]).toEqual([undefined, 0]);
    expect(result.notWritten).toContain(FIXTURE_OUTAGE_REASON);
  });
});

describe("AlignmentBoardProjectionErrors", () => {
  it("names where each failure came from, and the detail where there is one", () => {
    const path = "/home/alignment-board.json";
    expect([
      AlignmentBoardProjectionErrors.missing(),
      AlignmentBoardProjectionErrors.unreadable({ detail: "EACCES", source: path }),
      AlignmentBoardProjectionErrors.invalid({ detail: "not JSON", source: path }),
      AlignmentBoardProjectionErrors.storeUnavailable({ doing: "be opened", reason: "ECONNREFUSED" }),
      AlignmentBoardProjectionErrors.revisionConflict({ expectedRevision: 3 }),
    ]).toEqual([
      {
        code: "ALIGNMENT_BOARD_MISSING",
        message: "no Alignment board projection in the store yet",
        source: ALIGNMENT_BOARD_STORE_SOURCE,
      },
      {
        code: "ALIGNMENT_BOARD_UNREADABLE",
        message: `could not read the retired Alignment board projection at ${path}: EACCES`,
        source: path,
      },
      {
        code: "ALIGNMENT_BOARD_INVALID",
        message: `the Alignment board projection in ${path} will not read (not JSON)`,
        source: path,
      },
      {
        code: "ALIGNMENT_BOARD_STORE_UNAVAILABLE",
        message: "the store could not be opened for the Alignment board projection: ECONNREFUSED",
        source: ALIGNMENT_BOARD_STORE_SOURCE,
      },
      {
        code: "ALIGNMENT_BOARD_REVISION_CONFLICT",
        expectedRevision: 3,
        message:
          "another board read replaced the Alignment board projection first (this write expected revision 3); its whole board stands",
        source: ALIGNMENT_BOARD_STORE_SOURCE,
      },
    ]);
  });
});
