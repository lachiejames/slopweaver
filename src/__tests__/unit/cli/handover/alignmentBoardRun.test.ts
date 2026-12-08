/*
 * `handover alignment-board`'s read and rebuild over the store: a row present is served as cache; a missing row,
 * or a store that cannot be reached, is composed now and served live only when the composition is the whole board.
 * One doc that will not read makes it exit non-zero, printing and storing nothing, so the console's Alignment count
 * stays not measured rather than counting rows that are not all there (Codex al-r1).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runHandoverAlignmentBoard } from "../../../../cli/commands/handover/alignmentBoardRun.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../cli/exitCodes.js";
import { type AlignmentBoardProjectionPort } from "../../../../handover/alignmentBoardProjectionStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import {
  memoryAlignmentBoardProjectionPort,
  unavailableAlignmentBoardProjectionPort,
} from "../../../alignmentBoardProjectionFixture.js";
import { memorySingletonStore } from "../../../singletonRegisterFixture.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-alignrun-"));
  homes.push(home);
  mkdirSync(stateHomePaths({ home }).handovers, { recursive: true });
  return home;
}

function run({
  home,
  projectionStore,
}: {
  home: string;
  projectionStore: AlignmentBoardProjectionPort;
}): Promise<number> {
  return runHandoverAlignmentBoard({
    argv: ["node", "slopweaver", "handover", "alignment-board", "--json", "--home", home],
    projectionStore,
  });
}

const RETIRED = {
  builtAtIso: "2026-12-09T08:00:10.000Z",
  rows: [],
  scanStartedIso: "2026-12-09T08:00:00.000Z",
  schemaVersion: 2,
};

describe("handover alignment-board over the store", () => {
  it("composes, stores and serves a whole board when the store holds no row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const exit = await run({ home, projectionStore: memoryAlignmentBoardProjectionPort({ store }) });
    expect([exit, store.rows.get(home)!.revision]).toEqual([EXIT_OK, 1]);
  });

  it("serves the stored row without composing or writing again", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const projectionStore = memoryAlignmentBoardProjectionPort({ store });
    await run({ home, projectionStore });
    const exit = await run({ home, projectionStore });
    expect([exit, store.rows.get(home)!.revision]).toEqual([EXIT_OK, 1]);
  });

  it("imports a retired file once and serves it, writing nothing over it", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    writeFileSync(stateHomePaths({ home }).alignmentBoardJson, JSON.stringify(RETIRED));
    const exit = await run({ home, projectionStore: memoryAlignmentBoardProjectionPort({ store }) });
    expect([exit, store.rows.get(home)!.revision, store.rows.get(home)!.document]).toEqual([EXIT_OK, 1, RETIRED]);
  });

  it("rebuilds and serves a whole board live when the store cannot be reached", async () => {
    const home = freshHome();
    expect(await run({ home, projectionStore: unavailableAlignmentBoardProjectionPort() })).toBe(EXIT_OK);
  });

  it("refuses a rebuild with one unreadable doc: non-zero, and nothing stored", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    // The scan reads only regular files, and reports anything else under a doc's name as unreadable.
    mkdirSync(join(stateHomePaths({ home }).handovers, "broken.md"));
    const exit = await run({ home, projectionStore: memoryAlignmentBoardProjectionPort({ store }) });
    expect([exit, store.rows.size]).toEqual([EXIT_ERROR, 0]);
  });

  it("refuses an outage with an unreadable doc too: non-zero, never the retired file", async () => {
    const home = freshHome();
    writeFileSync(stateHomePaths({ home }).alignmentBoardJson, JSON.stringify(RETIRED));
    mkdirSync(join(stateHomePaths({ home }).handovers, "broken.md"));
    expect(await run({ home, projectionStore: unavailableAlignmentBoardProjectionPort() })).toBe(EXIT_ERROR);
  });
});
