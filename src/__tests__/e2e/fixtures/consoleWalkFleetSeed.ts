/**
 * The Fleet card walks' seed: one synthetic supervisor seat and one synthetic worker, both working, so the Fleet page's
 * Now view draws a supervisor card and a "Working now" card over a throwaway home. Split from `./consoleWalkSeeds.ts`,
 * whose verb runner it uses.
 *
 * ## Why the seats are recorded, and why the board after them
 *
 * The page draws its seats from the last `session watch` reading. Under the worker's throwaway `HOME` cmux is out of
 * reach (`src/cmux/socketPath.ts` resolves under `os.homedir()`), so the real `session watch` would record no seats.
 * The seats document is therefore built here and recorded through the real `reading record`, timestamped now so the
 * heading reads "Working now" by the page's own freshness rule (`site/lib/workingSessionsHeading.ts`) rather than a
 * frozen `?fixture=` capture's "as of".
 *
 * Opening the page would still take its own `session watch` — and overwrite those seats with an empty one — unless the
 * board the seats are joined to is fresh too and was recorded by the SAME taker, after the seats
 * (`site/lib/fleetOpeningRefresh.ts`, `pairLeadOpeningRefreshPlan`). So the real `handover reconcile` records its
 * reading next, under the same `--record-reading` taker, and both are read back before the walk opens the page.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { parseIsoMs } from "../../../lib/date.js";
import { safeJsonParse, safeJsonStringify } from "../../../lib/safeJson.js";
import { runVerb, type WalkSeedTarget } from "./consoleWalkSeeds.js";

/** The one taker both readings are recorded under, so the page reads them as one pair and takes neither again. */
const FLEET_SEED_TAKER = "console-walk-fleet";

/** The supervisor seat's workspace id, which the read-back requires. */
const SUPERVISOR_WORKSPACE_ID = "00000000-0000-4000-8000-0000000000a1";

/**
 * The `session watch --json-report` document: two working seats, the supervisor first, every field the page's reader
 * requires (`site/components/live/readNow.ts`'s `readSeats`) and nothing naming an installation.
 *
 * @param nowIso the instant the seats are true as of, and their last activity
 * @returns the document
 */
function seatsDocument({ nowIso }: { nowIso: string }): Readonly<Record<string, unknown>> {
  const seat = {
    host: "claude",
    lastActivityAtIso: nowIso,
    lastEventName: "agent.hook.PostToolUse",
    mapped: true,
    quietMinutes: 0,
    signal: "working",
  };
  return {
    diagnostics: [],
    observedAtIso: nowIso,
    rows: [
      {
        ...seat,
        cwd: "/tmp/acme/slopweaver",
        manager: true,
        title: "Synthetic supervisor",
        toolCalls: 42,
        workspaceId: SUPERVISOR_WORKSPACE_ID,
        workspaceRef: "workspace:1",
      },
      {
        ...seat,
        cwd: "/tmp/acme/slopweaver/.claude/worktrees.noindex/acme-release-notes",
        sessionTitle: "Draft the acme release notes",
        title: "Synthetic seat",
        toolCalls: 7,
        workspaceId: "00000000-0000-4000-8000-0000000000a2",
        workspaceRef: "workspace:2",
      },
    ],
    supervisorPin: "recorded",
    suppressed: 0,
    suppressedOldestQuietMinutes: null,
  };
}

/** The part of `reading last --json` the seed reads back for either producer. */
const RecordedReading = z.object({
  by: z.string(),
  document: z.unknown(),
  recordedAtIso: z.string(),
});

/** The seats document's rows, as the read-back checks them. */
const RecordedSeats = z.object({
  rows: z.array(z.looseObject({ manager: z.boolean().optional(), signal: z.string(), workspaceId: z.string() })),
});

/**
 * Run one seeding verb, refusing with what it printed on a non-zero exit.
 *
 * @param args the arguments after `slopweaver`
 * @param target the worker's home and the run's store
 * @returns what it printed
 */
function mustRun({ args, target }: { args: readonly string[]; target: WalkSeedTarget }): string {
  const run = runVerb({ args, target });
  if (run.status !== 0) {
    throw new Error(`slopweaver ${args.join(" ")} exited ${String(run.status)}:\n${run.stdout}\n${run.stderr}`);
  }
  return run.stdout;
}

/**
 * The last reading one producer recorded, read the way the page reads it.
 *
 * @param producer the verb line, as `reading record --producer` took it
 * @param target the worker's home and the run's store
 * @returns the reading's taker, recording instant and document
 */
function lastReading({
  producer,
  target,
}: {
  producer: string;
  target: WalkSeedTarget;
}): z.infer<typeof RecordedReading> {
  const text = mustRun({ args: ["reading", "last", "--producer", producer, "--json"], target });
  return RecordedReading.parse(safeJsonParse({ label: `reading last --producer ${producer}`, text }));
}

/**
 * Record the synthetic seats through the real `reading record`, from a scratch file outside the home.
 *
 * @param target the worker's home and the run's store
 * @returns the seats document exactly as it was handed to `reading record`, for the read-back to compare
 */
function recordSeats({ target }: { target: WalkSeedTarget }): unknown {
  const scratch = mkdtempSync(join(tmpdir(), "sw-walk-fleet-"));
  try {
    const file = join(scratch, "session-watch.json");
    const nowIso = new Date().toISOString();
    const text = safeJsonStringify({ label: "walk seats document", value: seatsDocument({ nowIso }) });
    writeFileSync(file, `${text}\n`);
    mustRun({
      args: [
        "reading",
        "record",
        "--producer",
        "session watch",
        "--from",
        file,
        "--by",
        FLEET_SEED_TAKER,
        "--observed-at",
        nowIso,
      ],
      target,
    });
    return safeJsonParse({ label: "walk seats document", text });
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

/**
 * Whether the board was recorded at or after the seats, compared as parsed instants: a reading row accepts any
 * ISO-8601 instant on read (`src/readings/row.ts`), so `…+11:00` against `…Z` would misorder as text. An instant that
 * does not parse answers false. No unit test reaches it, because the seed runs only inside the capture lane; the
 * capture spec's walks exercise the ordered case.
 *
 * @param boardIso the board reading's recording instant
 * @param seatsIso the seats reading's recording instant
 * @returns true only when both parse and the board's is not earlier
 */
function boardAfterSeats({ boardIso, seatsIso }: { boardIso: string; seatsIso: string }): boolean {
  const boardMs = parseIsoMs({ tsIso: boardIso });
  const seatsMs = parseIsoMs({ tsIso: seatsIso });
  if (boardMs === undefined || seatsMs === undefined) {
    return false;
  }
  return boardMs >= seatsMs;
}

/**
 * Seed the Fleet card walks: the synthetic seats, then the real board reconcile under the same taker, then both read
 * back, refusing unless each reading's document is exactly what was written — the seats as built here, the board as
 * `reconcile --json` printed it, one serialisation for both (`src/cli/commands/handover/reconcileReading.ts`) — the
 * seats hold the working supervisor, and the board was recorded after them by that taker.
 *
 * @param target the worker's home and the run's store
 */
export function seedFleetCardWalk({ target }: { target: WalkSeedTarget }): void {
  const seatsWritten = recordSeats({ target });
  const boardPrinted = mustRun({
    args: ["handover", "reconcile", "--json", "--record-reading", FLEET_SEED_TAKER],
    target,
  });
  const boardWritten = safeJsonParse({ label: "handover reconcile --json", text: boardPrinted });
  const seats = lastReading({ producer: "session watch", target });
  const board = lastReading({ producer: "handover reconcile", target });
  const rows = RecordedSeats.parse(seats.document).rows;
  const supervisor = rows.filter(
    (row) => row.manager === true && row.signal === "working" && row.workspaceId === SUPERVISOR_WORKSPACE_ID,
  );
  const problems = [
    isDeepStrictEqual(seats.document, seatsWritten) ? undefined : "the seats read back differ from the seats recorded",
    isDeepStrictEqual(board.document, boardWritten) ? undefined : "the board read back differs from the board printed",
    supervisor.length === 1 ? undefined : `the seats hold ${String(supervisor.length)} working supervisor(s), not 1`,
    seats.by === FLEET_SEED_TAKER ? undefined : `the seats were recorded by ${seats.by}, not ${FLEET_SEED_TAKER}`,
    board.by === FLEET_SEED_TAKER ? undefined : `the board was recorded by ${board.by}, not ${FLEET_SEED_TAKER}`,
    boardAfterSeats({ boardIso: board.recordedAtIso, seatsIso: seats.recordedAtIso })
      ? undefined
      : "the board was not recorded at or after the seats",
  ].filter((problem): problem is string => problem !== undefined);
  if (problems.length > 0) {
    throw new Error(`the Fleet seed set out to draw one working supervisor and: ${problems.join("; ")}`);
  }
}
