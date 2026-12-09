/**
 * `session attribute`'s shell over injected reads: flags refused before any read, the plan register and rollout
 * stores read only for `--by plan` and only for in-window threads, a reaped review snapshot's preparer found on its
 * receipt, a failed read exiting 1, and a gap marking the report INCOMPLETE without failing it.
 */
import { describe, expect, it } from "vitest";
import type { Logger } from "#lib/logger.js";
import { err, ok } from "#lib/result.js";

import { runSessionAttributeWith } from "../../../../../cli/commands/session/attribute.js";
import type { SessionAttributeDeps } from "../../../../../cli/commands/session/attributeReads.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import type { RegisteredPlan } from "../../../../../plans/types.js";
import { passAt, transcriptAt } from "../../../sessions/attributionFixtures.js";

const HOME = "/h";
const A = "/w/wt/acme-a";
const SNAPSHOT = "/h/pr-description-reviews/preparations/prep-1/repo";

/** One `spawned` ledger line for acme-a on plan-1. */
const LEDGER = `${JSON.stringify({
  branch: "acme-a",
  cwd: A,
  kind: "spawned",
  planChoice: {
    alias: "plan-1",
    alternative: "--plan <alias>",
    basis: "routed",
    kind: "named",
    readings: [],
    reason: "ranked first",
    vendor: "claude",
  },
  schemaVersion: 1,
  sessionKey: "acme-a",
  slug: "acme-a",
  surfaceRef: "surface:1",
  tsIso: "2026-12-05T09:00:00.000Z",
  workspaceRef: "workspace:1",
})}\n`;

/** What the fake reads were asked for, so a test can assert which ran. */
interface Calls {
  plans: number;
  receipts: number;
  threadIds: string[];
}

/** Every read faked over one fixture, recording what was asked; `over` replaces any of them. */
function depsOf({
  calls,
  out,
  errs,
  over = {},
}: {
  calls: Calls;
  out: string[];
  errs: string[];
  over?: Partial<SessionAttributeDeps>;
}): SessionAttributeDeps {
  const log: Pick<Logger, "error" | "out"> = {
    error: ({ msg }) => {
      errs.push(msg);
    },
    out: ({ line }) => {
      out.push(line);
    },
  };
  return {
    log,
    lookupThreads: ({ threadIds }) => {
      calls.threadIds.push(...threadIds);
      return {
        ambiguous: [],
        byThread: new Map([["th-1", "codex-1"]]),
        hiddenPlaces: 0,
        storesWalked: 1,
        unresolved: [],
      };
    },
    nowIso: () => "2026-12-07T11:00:00.000Z",
    readLedger: () => ok(LEDGER),
    readPasses: () =>
      Promise.resolve(
        ok({
          records: [
            passAt({
              artifactId: "p1",
              createdAtIso: "2026-12-05T10:00:00.000Z",
              repoRoot: A,
              threads: [{ id: "th-1", measured: true }],
            }),
            passAt({
              artifactId: "p2",
              createdAtIso: "2026-12-05T11:00:00.000Z",
              repoRoot: SNAPSHOT,
              threads: [{ id: "th-2", measured: true }],
            }),
            passAt({
              artifactId: "p3",
              createdAtIso: "2026-11-01T10:00:00.000Z",
              repoRoot: A,
              threads: [{ id: "th-old", measured: true }],
            }),
          ],
          unreadable: 0,
        }),
      ),
    readPlans: async () => {
      calls.plans += 1;
      const plans: readonly RegisteredPlan[] = [];
      return ok(plans);
    },
    readPreparer: () => ok(undefined),
    readReceiptPreparers: () => {
      calls.receipts += 1;
      return ok(new Map([["prep-1", { session: "s1" }]]));
    },
    readTranscripts: () =>
      ok({
        problems: [],
        transcripts: [transcriptAt({ cwd: A, openedIso: "2026-12-05T09:00:05.000Z", path: "/p/a/s1.jsonl" })],
      }),
    ...over,
  };
}

/** Run the verb with a flag tail. */
async function run({ tail, deps }: { tail: readonly string[]; deps: SessionAttributeDeps }): Promise<number> {
  return runSessionAttributeWith({
    argv: ["node", "slopweaver", "session", "attribute", ...tail, "--home", HOME],
    deps,
  });
}

describe("session attribute", () => {
  it("refuses a missing or unknown --by before reading anything", async () => {
    const calls: Calls = { plans: 0, receipts: 0, threadIds: [] };
    const errs: string[] = [];
    const deps = depsOf({
      calls,
      errs,
      out: [],
      over: {
        readTranscripts: () => {
          throw new Error("read before the flags were checked");
        },
      },
    });
    expect(await run({ deps, tail: ["--by", "month"] })).toBe(EXIT_USAGE);
    expect(errs[0]).toBe('session attribute: --by must be one of worktree|row|plan, got "month"');
  });

  it("credits a reaped review snapshot's pass to its preparer's seat by row, reading no plan or store", async () => {
    const calls: Calls = { plans: 0, receipts: 0, threadIds: [] };
    const out: string[] = [];
    expect(await run({ deps: depsOf({ calls, errs: [], out }), tail: ["--by", "row"] })).toBe(EXIT_OK);
    expect(out[1]).toBe("COMPLETE: every transcript and pass record in the window was read");
    expect(out.find((line) => line.startsWith("acme-a"))!.replace(/\s+/g, " ")).toBe("acme-a 150u 100% 1 10 2 100");
    expect(calls).toEqual({ plans: 0, receipts: 1, threadIds: [] });
  });

  it("reads the plan register and looks up only the in-window passes' threads by plan", async () => {
    const calls: Calls = { plans: 0, receipts: 0, threadIds: [] };
    const out: string[] = [];
    expect(await run({ deps: depsOf({ calls, errs: [], out }), tail: ["--by", "plan", "--json"] })).toBe(EXIT_OK);
    expect(calls).toEqual({ plans: 1, receipts: 0, threadIds: ["th-1", "th-2"] });
    expect(out).toHaveLength(1);
    const document = JSON.parse(out[0]!) as {
      complete: boolean;
      report: { rows: { key: { kind: string; alias?: string }; codex: { passes: number } }[] };
    };
    expect(document.complete).toBe(true);
    expect(document.report.rows.map((row) => [row.key.kind, row.key.alias, row.codex.passes])).toEqual([
      ["plan", "plan-1", 0],
      ["plan", "codex-1", 1],
      ["unattributed", undefined, 1],
    ]);
  });

  it("exits 1 when the session ledger does not read", async () => {
    const errs: string[] = [];
    const deps = depsOf({
      calls: { plans: 0, receipts: 0, threadIds: [] },
      errs,
      out: [],
      over: { readLedger: () => err(["EACCES"]) },
    });
    expect(await run({ deps, tail: ["--by", "row"] })).toBe(EXIT_ERROR);
    expect(errs).toEqual(["session attribute: the session ledger did not read: EACCES"]);
  });

  it("says INCOMPLETE above every number when a pass record would not parse, and still exits 0", async () => {
    const out: string[] = [];
    const deps = depsOf({
      calls: { plans: 0, receipts: 0, threadIds: [] },
      errs: [],
      out,
      over: { readPasses: () => Promise.resolve(ok({ records: [], unreadable: 2 })) },
    });
    expect(await run({ deps, tail: ["--by", "worktree"] })).toBe(EXIT_OK);
    expect(out[1]).toBe(
      "INCOMPLETE: the totals are what was observed, not the fleet's whole draw — 2 Codex pass record(s) would not parse",
    );
  });
});
