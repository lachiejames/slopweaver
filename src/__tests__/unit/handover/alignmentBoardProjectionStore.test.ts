/*
 * The Alignment board projection's store port over the REAL register orchestration and an in-memory row: the row
 * is the authority, the retired home file is imported once and then read by nothing, a write is one compare-and-set
 * never retried, and a store outage never falls back to the file.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  ALIGNMENT_BOARD_PROJECTION_SCHEMA_VERSION,
  type AlignmentBoardProjection,
} from "../../../handover/alignmentBoardProjection.js";
import {
  ALIGNMENT_BOARD_STORE_SOURCE,
  type AlignmentBoardProjectionError,
} from "../../../handover/alignmentBoardProjectionErrors.js";
import {
  alignmentBoardProjectionDomainSeams,
  alignmentBoardProjectionPortOver,
} from "../../../handover/alignmentBoardProjectionStore.js";
import { ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import {
  memoryAlignmentBoardProjectionPort,
  unavailableAlignmentBoardProjectionPort,
} from "../../alignmentBoardProjectionFixture.js";
import { FIXTURE_OUTAGE_REASON, memoryRevisionRows, memorySingletonStore } from "../../singletonRegisterFixture.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-alignstore-"));
  homes.push(home);
  return home;
}

function projection({ slug, builtAtIso }: { slug: string; builtAtIso: string }): AlignmentBoardProjection {
  return {
    builtAtIso,
    rows: [
      {
        action: undefined,
        actionUnreadable: false,
        mailPreview: undefined,
        prUrls: [],
        run: "never-started",
        section: "RUN NOW",
        slug,
        tags: [],
        tagsIncomplete: false,
        unrecognisedTags: [],
        workspace: "self",
        workspaceUnread: undefined,
      },
    ],
    scanStartedIso: "2026-12-09T08:00:00.000Z",
    schemaVersion: ALIGNMENT_BOARD_PROJECTION_SCHEMA_VERSION,
  };
}

const FIRST = projection({ builtAtIso: "2026-12-09T08:00:10.000Z", slug: "first-row" });
const SECOND = projection({ builtAtIso: "2026-12-09T08:05:10.000Z", slug: "second-row" });

function retire({ home, text }: { home: string; text: string }): string {
  const path = stateHomePaths({ home }).alignmentBoardJson;
  writeFileSync(path, text);
  return path;
}

describe("the Alignment board projection's store port", () => {
  it("names no row and no retired file as missing, never as an empty board", async () => {
    const read = await memoryAlignmentBoardProjectionPort().read({ home: freshHome() });
    expect([unwrapErr(read).code, unwrapErr(read).source]).toEqual([
      "ALIGNMENT_BOARD_MISSING",
      ALIGNMENT_BOARD_STORE_SOURCE,
    ]);
  });

  it("replaces into an empty store at revision 1 and reads the same projection back", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryAlignmentBoardProjectionPort({ store });
    unwrap(await port.replace({ home, projection: FIRST }));
    const read = unwrap(await port.read({ home }));
    expect([read.rows.map((row) => row.slug), store.rows.get(home)!.revision]).toEqual([["first-row"], 1]);
  });

  it("replaces an existing row whole, bumping its revision", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryAlignmentBoardProjectionPort({ store });
    unwrap(await port.replace({ home, projection: FIRST }));
    unwrap(await port.replace({ home, projection: SECOND }));
    const read = unwrap(await port.read({ home }));
    expect([read.rows.map((row) => row.slug), read.builtAtIso, store.rows.get(home)!.revision]).toEqual([
      ["second-row"],
      SECOND.builtAtIso,
      2,
    ]);
  });

  it("imports the retired file once, then reads the row and never the file again", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryAlignmentBoardProjectionPort({ store });
    retire({ home, text: JSON.stringify(FIRST) });
    const imported = unwrap(await port.read({ home }));
    retire({ home, text: JSON.stringify(SECOND) });
    const again = unwrap(await port.read({ home }));
    expect([imported.rows[0]!.slug, again.rows[0]!.slug, store.rows.get(home)!.revision]).toEqual([
      "first-row",
      "first-row",
      1,
    ]);
  });

  it("names a retired file that is not JSON as invalid, citing the file", async () => {
    const home = freshHome();
    const path = retire({ home, text: "{" });
    const read = await memoryAlignmentBoardProjectionPort().read({ home });
    expect([unwrapErr(read).code, unwrapErr(read).source]).toEqual(["ALIGNMENT_BOARD_INVALID", path]);
  });

  it("names a retired path that will not read as unreadable, citing the file", async () => {
    const home = freshHome();
    const path = stateHomePaths({ home }).alignmentBoardJson;
    mkdirSync(path);
    const read = await memoryAlignmentBoardProjectionPort().read({ home });
    expect([unwrapErr(read).code, unwrapErr(read).source]).toEqual(["ALIGNMENT_BOARD_UNREADABLE", path]);
  });

  it("names a stored row that is not a projection as invalid, citing the row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { schemaVersion: 99 }, revision: 4 });
    const read = await memoryAlignmentBoardProjectionPort({ store }).read({ home });
    expect([unwrapErr(read).code, unwrapErr(read).source]).toEqual([
      "ALIGNMENT_BOARD_INVALID",
      ALIGNMENT_BOARD_STORE_SOURCE,
    ]);
  });

  it("refuses a write whose row moved after its read, once, leaving the winner in place", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryAlignmentBoardProjectionPort({ store });
    unwrap(await port.replace({ home, projection: FIRST }));
    // Another board read lands between this writer's read and its compare-and-set: the read sees revision 1, the
    // update pins to it, and the row is already at 2.
    const racing = alignmentBoardProjectionPortOver({
      register: singletonRegister({
        seams: {
          ...alignmentBoardProjectionDomainSeams(),
          connect: ({ home: at }) => {
            const rows = memoryRevisionRows<AlignmentBoardProjectionError>({ home: at, store });
            return Promise.resolve(
              ok({
                ...rows,
                update: (request) => {
                  store.rows.set(at, { document: JSON.parse(JSON.stringify(SECOND)) as unknown, revision: 2 });
                  return rows.update(request);
                },
              }),
            );
          },
        },
      }),
    });
    const written = await racing.replace({
      home,
      projection: projection({ builtAtIso: FIRST.builtAtIso, slug: "lost" }),
    });
    const conflict = unwrapErr(written);
    expect([conflict.code, store.rows.get(home)!.revision, unwrap(await port.read({ home })).rows[0]!.slug]).toEqual([
      "ALIGNMENT_BOARD_REVISION_CONFLICT",
      2,
      "second-row",
    ]);
  });

  it("refuses a read during a store outage with the outage, never the retired file it could have read", async () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify(FIRST) });
    const read = await unavailableAlignmentBoardProjectionPort().read({ home });
    expect(unwrapErr(read).code).toBe("ALIGNMENT_BOARD_STORE_UNAVAILABLE");
    expect(unwrapErr(read).message).toContain(FIXTURE_OUTAGE_REASON);
  });

  it("refuses a write during a store outage", async () => {
    const written = await unavailableAlignmentBoardProjectionPort().replace({ home: freshHome(), projection: FIRST });
    expect(unwrapErr(written).code).toBe("ALIGNMENT_BOARD_STORE_UNAVAILABLE");
  });
});
