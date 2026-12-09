/**
 * `github hold`'s effectful shell, over the REAL hold register, hold journal and supervisor stream ports on
 * in-memory stores (`./holdRunHarness.ts`) — no mocks. A test asserts what was WRITTEN, JOURNALLED and PUBLISHED by
 * reading each store back, rather than what was printed about it. `github release` is `./releaseRun.test.ts`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  commitNotedHolds,
  type MergeHoldDeps,
  noteStaleHolds,
  readNotedHolds,
} from "../../../../../cli/commands/github/holdDeps.js";
import { runGithubHold } from "../../../../../cli/commands/github/holdRun.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import type { SupervisorEvent } from "../../../../../events/event.js";
import { err, unwrap } from "../../../../../lib/result.js";
import { type Measured, measured, unmeasurable } from "../../../../../measurement/status.js";
import type { HoldLedgerRow } from "../../../../../outbound/github/holdLedger.js";
import { DEFAULT_HOLD_STALE_MINUTES, type MergeHold } from "../../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../../outbound/github/mergeHoldErrors.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../ledgerFake.js";
import { type MemoryMergeHoldDeps, unavailableMergeHoldPort } from "../../../../mergeHoldFake.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";
import {
  FRESH,
  fixtureHold,
  holdHarness,
  journalledRows,
  NOW,
  publishedEvents,
  racedAfterReadDeps,
  storedHolds,
  writeRefusedDeps,
} from "./holdRunHarness.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-hold-run-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** One standing hold; a case overrides only the field it is about. */
function hold(over: Partial<MergeHold> = {}): MergeHold {
  return fixtureHold({ over });
}

/** The edges over in-memory stores seeded with a starting set of holds, defaulting the clock and the session id. */
function harness({
  holds = [],
  nowIso = NOW,
  holderLive = measured({ value: true }),
}: {
  holds?: readonly MergeHold[];
  nowIso?: string;
  holderLive?: Measured<boolean>;
} = {}): MemoryMergeHoldDeps {
  return holdHarness({ holderLive, holds, home, nowIso });
}

/** The holds the register now stands at. */
function stored({ h }: { h: MemoryMergeHoldDeps }): Promise<readonly MergeHold[]> {
  return storedHolds({ h, home });
}

/** Every event the supervisor stream now holds, oldest first. */
function published({ h }: { h: MemoryMergeHoldDeps }): Promise<readonly SupervisorEvent[]> {
  return publishedEvents({ h, home });
}

/** Every row the hold journal now holds, oldest first. */
function journalled({ h }: { h: MemoryMergeHoldDeps }): Promise<readonly HoldLedgerRow[]> {
  return journalledRows({ h, home });
}

/** The same edges, with every write to the hold register refused as an outage. */
function writeRefused({ deps }: { deps: MergeHoldDeps }): MergeHoldDeps {
  return writeRefusedDeps({ deps });
}

/** The same edges, with another writer moving the register right after this run's read. */
function racedAfterRead({ deps, h }: { deps: MergeHoldDeps; h: MemoryMergeHoldDeps }): MergeHoldDeps {
  return racedAfterReadDeps({ deps, h, home });
}

/** A full `github hold` argv, since the verb slices four leading tokens off it. */
function holdArgv({ rest }: { rest: readonly string[] }): readonly string[] {
  return ["node", "slopweaver", "github", "hold", ...rest, "--home", home];
}

describe("runGithubHold", () => {
  it("writes the hold, stamped with this session and this clock", async () => {
    const h = harness();

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "rebase hell"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_OK);
    expect(await stored({ h })).toEqual([
      {
        atIso: NOW,
        holder: "this-session",
        pr: 32,
        repo: "owner/name",
        staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
        staleWarnedAtIso: undefined,
        why: "rebase hell",
      },
    ]);
  });

  it("publishes `held` so a supervisor learns of it without being told", async () => {
    const h = harness();

    await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "rebase hell"] }),
      deps: h.deps,
    });

    expect((await published({ h })).map((event) => `${event.source}/${event.kind}`)).toEqual(["github-hold/held"]);
  });

  it("labels a hold placed outside a visible session rather than refusing it", async () => {
    const h = harness();

    await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "x"] }),
      deps: { ...h.deps, sessionId: () => undefined },
    });

    expect((await stored({ h }))[0]!.holder).toBe("an unidentified session");
  });

  it("refuses a second hold on the same repository, naming the one that stands", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "41", "--repo", "owner/name", "--why", "me too"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_ERROR);
    expect(await stored({ h })).toEqual([hold()]);
    expect(h.lines[0]).toContain("owner/name#32 already holds this repository's merge queue");
  });

  it("holds a DIFFERENT repository alongside, because the partition is two repositories", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "7", "--repo", "owner/other", "--why", "its own reason"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_OK);
    expect((await stored({ h })).map((entry) => `${entry.repo}#${String(entry.pr)}`)).toEqual([
      "owner/name#32",
      "owner/other#7",
    ]);
  });

  it("carries a stale marking its read owed in the SAME write as the new hold, and warns once", async () => {
    const h = harness({ holds: [hold()] });

    await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "7", "--repo", "owner/other", "--why", "its own reason"] }),
      deps: h.deps,
    });

    expect(unwrap(await h.deps.holds.read({ home })).revision).toBe(2);
    expect((await stored({ h }))[0]!.staleWarnedAtIso).toBe(NOW);
    expect((await published({ h })).map((event) => event.kind)).toEqual(["stale", "held"]);
  });

  it("re-holding the SAME pull request succeeds and publishes nothing new", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "again"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_OK);
    expect(await published({ h })).toEqual([]);
    expect(await stored({ h })).toEqual([hold()]);
  });

  it("refuses when the register cannot be written, rather than reporting a hold that does not exist", async () => {
    const h = harness();

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "x"] }),
      deps: writeRefused({ deps: h.deps }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(await published({ h })).toEqual([]);
    expect(h.lines).toEqual([
      `refused: ${
        MergeHoldStoreErrors.storeUnavailable({ doing: "write the github-merge-holds register", reason: "down" })
          .message
      }`,
    ]);
  });

  it("refuses when another hold landed between its read and its write, once, writing and journalling nothing", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "7", "--repo", "owner/other", "--why", "mine"] }),
      deps: racedAfterRead({ deps: h.deps, h }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(h.lines).toEqual([`refused: ${MergeHoldStoreErrors.revisionConflict({ expectedRevision: 1 }).message}`]);
    expect(await stored({ h })).toEqual([hold()]);
    expect(await journalled({ h })).toEqual([]);
    expect(await published({ h })).toEqual([]);
  });

  it("refuses on a store outage and places nothing", async () => {
    const h = harness();

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "x"] }),
      deps: { ...h.deps, holds: unavailableMergeHoldPort() },
    });

    expect(code).toBe(EXIT_ERROR);
    expect(h.lines).toEqual([
      `refused: ${MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }).message}`,
    ]);
    expect(await journalled({ h })).toEqual([]);
  });

  it("reports usage and exits 2 on a rejected invocation, having written nothing", async () => {
    const h = harness();

    const code = await runGithubHold({ argv: ["node", "slopweaver", "github", "hold", "--pr", "32"], deps: h.deps });

    expect(code).toBe(EXIT_USAGE);
    expect(h.holds.store.rows.size).toBe(0);
  });

  it("--status prints every standing hold and its age", async () => {
    const h = harness({ holds: [hold()] });

    const code = await runGithubHold({ argv: holdArgv({ rest: ["--status"] }), deps: h.deps });

    expect(code).toBe(EXIT_OK);
    expect(h.lines).toEqual(["owner/name#32\theld 60m STALE\tby a-session\trebase hell"]);
  });

  it("--status refuses on a store outage rather than reporting nothing held", async () => {
    const h = harness();

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--status"] }),
      deps: { ...h.deps, holds: unavailableMergeHoldPort() },
    });

    expect(code).toBe(EXIT_ERROR);
    expect(h.lines).toEqual([
      `refused: ${MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }).message}`,
    ]);
  });

  it("--status --json carries the computed age and staleness a caller would otherwise recompute", async () => {
    const h = harness({ holds: [hold()] });

    await runGithubHold({ argv: holdArgv({ rest: ["--status", "--json"] }), deps: h.deps });

    expect(JSON.parse(h.lines[0]!).holds[0].ageMinutes).toBe(60);
    expect(JSON.parse(h.lines[0]!).holds[0].stale).toBe(true);
  });

  it("--status flags a holder that is no longer a live session, and names the release command", async () => {
    const h = harness({ holderLive: measured({ value: false }), holds: [hold()], nowIso: FRESH });

    await runGithubHold({ argv: holdArgv({ rest: ["--status"] }), deps: h.deps });

    expect(h.lines).toEqual([
      "owner/name#32\theld 5m\tby a-session GONE\trebase hell",
      "  its holder a-session is not in the live-session registry — nobody is landing #32. " +
        "Release it with `slopweaver github release --pr 32 --repo owner/name` once you have checked whether it landed.",
    ]);
  });

  it("--status leaves a gone holder's hold standing — it reports, it does not expire", async () => {
    const h = harness({ holderLive: measured({ value: false }), holds: [hold()], nowIso: FRESH });

    await runGithubHold({ argv: holdArgv({ rest: ["--status"] }), deps: h.deps });

    expect(await stored({ h })).toEqual([hold()]);
  });

  it("--status --json carries the holder's liveness verdict, not a flattened boolean", async () => {
    const h = harness({
      holderLive: unmeasurable<boolean>({ why: "the registry would not decode" }),
      holds: [hold()],
      nowIso: FRESH,
    });

    await runGithubHold({ argv: holdArgv({ rest: ["--status", "--json"] }), deps: h.deps });

    expect(JSON.parse(h.lines[0]!).holds[0].holderGone).toBe(false);
    expect(JSON.parse(h.lines[0]!).holds[0].holderLive).toEqual({
      known: false,
      why: "the registry would not decode",
    });
  });

  it("journals a `held` row carrying the pull request, the session and the instant", async () => {
    const h = harness();

    await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "rebase hell"] }),
      deps: h.deps,
    });

    expect(await journalled({ h })).toEqual([
      {
        atIso: NOW,
        heldAtIso: NOW,
        heldMinutes: 0,
        holder: "this-session",
        kind: "held",
        pr: 32,
        repo: "owner/name",
        schemaVersion: 1,
        sha: undefined,
        staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
        why: "rebase hell",
      },
    ]);
  });

  it("journals nothing for a hold it refused, so the ledger records holds that stood", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "41", "--repo", "owner/name", "--why", "mine"] }),
      deps: h.deps,
    });

    expect(await journalled({ h })).toEqual([]);
  });

  it("warns about a failed journal append rather than failing the hold it just placed", async () => {
    const h = harness();
    h.holdLedger.ledger.failNext({ code: "storeUnavailable" });

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "rebase hell"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_OK);
    expect(h.lines[0]).toBe(
      `warning: ${
        MergeHoldStoreErrors.holdLedgerStoreUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON })
          .message
      }`,
    );
    expect(await stored({ h })).toHaveLength(1);
  });

  it("--history prints the journalled rows a released hold would otherwise have taken with it", async () => {
    const h = harness();
    await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "rebase hell"] }),
      deps: h.deps,
    });
    h.lines.length = 0;

    const code = await runGithubHold({ argv: holdArgv({ rest: ["--history"] }), deps: h.deps });

    expect(code).toBe(EXIT_OK);
    expect(h.lines).toEqual([`${NOW}\theld\towner/name#32\t0m\tby this-session\trebase hell`]);
  });

  it("--history says plainly that nothing has ever held this home's queue", async () => {
    const h = harness();

    await runGithubHold({ argv: holdArgv({ rest: ["--history"] }), deps: h.deps });

    expect(h.lines).toEqual([
      "no hold has been journalled in this home: nothing has held the merge queue through the door.",
    ]);
  });

  it("--history refuses on a store outage rather than reporting an empty journal", async () => {
    const h = harness();
    h.holdLedger.ledger.failNext({ code: "storeUnavailable" });

    const code = await runGithubHold({ argv: holdArgv({ rest: ["--history"] }), deps: h.deps });

    expect(code).toBe(EXIT_ERROR);
    expect(h.lines).toEqual([
      `refused: ${
        MergeHoldStoreErrors.holdLedgerStoreUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON })
          .message
      }`,
    ]);
  });

  it("--history --limit bounds what it reports to the most recent rows", async () => {
    const h = harness();
    for (const pr of ["32", "41"]) {
      await runGithubHold({
        argv: holdArgv({ rest: ["--pr", pr, "--repo", `owner/name-${pr}`, "--why", "w"] }),
        deps: h.deps,
      });
    }
    h.lines.length = 0;

    await runGithubHold({ argv: holdArgv({ rest: ["--history", "--limit", "1"] }), deps: h.deps });

    expect(h.lines).toEqual([`${NOW}\theld\towner/name-41#41\t0m\tby this-session\tw`]);
  });

  it("refuses --status --history together rather than silently picking one tense", async () => {
    const h = harness();

    const code = await runGithubHold({ argv: holdArgv({ rest: ["--status", "--history"] }), deps: h.deps });

    expect(code).toBe(EXIT_USAGE);
    expect(h.lines[0]).toBe(
      "--status reports what is held NOW and --history what has been held; ask for one or the other",
    );
  });

  it("refuses --history alongside a placement flag, so a placement is never downgraded to a report", async () => {
    const h = harness();

    const code = await runGithubHold({ argv: holdArgv({ rest: ["--history", "--pr", "32"] }), deps: h.deps });

    expect(code).toBe(EXIT_USAGE);
    expect(h.lines[0]).toBe("--history reports and places nothing, so it refuses --pr");
  });

  it("refuses --limit on a placement, where it means nothing", async () => {
    const h = harness();

    const code = await runGithubHold({
      argv: holdArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--why", "w", "--limit", "5"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_USAGE);
    expect(h.lines[0]).toBe("--limit bounds the --history journal and means nothing when placing a hold");
    expect(h.holds.store.rows.size).toBe(0);
  });
});

describe("noteStaleHolds", () => {
  it("publishes one warning for a hold past its threshold and marks it", async () => {
    const h = harness({ holds: [hold()] });

    const after = unwrap(await noteStaleHolds({ deps: h.deps, home }));

    expect((await published({ h })).map((event) => event.kind)).toEqual(["stale"]);
    expect(after[0]!.staleWarnedAtIso).toBe(NOW);
    expect((await stored({ h }))[0]!.staleWarnedAtIso).toBe(NOW);
  });

  it("publishes nothing the second time, so eight readers produce one warning", async () => {
    const h = harness({ holds: [hold()] });

    unwrap(await noteStaleHolds({ deps: h.deps, home }));
    unwrap(await noteStaleHolds({ deps: h.deps, home }));

    expect((await published({ h })).map((event) => event.kind)).toEqual(["stale"]);
  });

  it("writes nothing at all while every hold is fresh", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    const after = unwrap(await noteStaleHolds({ deps: writeRefused({ deps: h.deps }), home }));

    expect(after).toEqual([hold()]);
    expect(h.lines).toEqual([]);
  });

  it("returns the refusal of a write that did not land, publishing and journalling nothing", async () => {
    const h = harness({ holds: [hold()] });

    const refused = await noteStaleHolds({ deps: writeRefused({ deps: h.deps }), home });

    expect(refused).toEqual(
      err(MergeHoldStoreErrors.storeUnavailable({ doing: "write the github-merge-holds register", reason: "down" })),
    );
    expect(await published({ h })).toEqual([]);
    expect(await journalled({ h })).toEqual([]);
  });

  it("lets only the reader whose write landed warn: two racing readers publish ONE warning", async () => {
    const h = harness({ holds: [hold()] });
    const first = unwrap(await readNotedHolds({ deps: h.deps, home }));
    const second = unwrap(await readNotedHolds({ deps: h.deps, home }));

    unwrap(await commitNotedHolds({ deps: h.deps, holds: first.holds, home, noted: first }));
    const lost = await commitNotedHolds({ deps: h.deps, holds: second.holds, home, noted: second });

    expect(lost).toEqual(err(MergeHoldStoreErrors.revisionConflict({ expectedRevision: 1 })));
    expect((await published({ h })).map((event) => event.kind)).toEqual(["stale"]);
    expect(await journalled({ h })).toHaveLength(1);
  });

  it("journals a `stale` row carrying how long the hold had already stood", async () => {
    const h = harness({ holds: [hold()] });

    unwrap(await noteStaleHolds({ deps: h.deps, home }));

    expect((await journalled({ h })).map((row) => [row.kind, row.heldMinutes, row.holder])).toEqual([
      ["stale", 60, "a-session"],
    ]);
  });

  it("passes a store outage through, never answering nothing held", async () => {
    const h = harness();

    expect(await noteStaleHolds({ deps: { ...h.deps, holds: unavailableMergeHoldPort() }, home })).toEqual(
      err(MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON })),
    );
  });
});
