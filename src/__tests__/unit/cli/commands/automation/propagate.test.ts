import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runRecipePropagate } from "../../../../../cli/commands/automation/propagate.js";
import {
  type CorpusPropagationDeps,
  propagateCorpusSync,
  type SyncToPropagate,
} from "../../../../../cli/commands/automation/propagateRun.js";
import { appPassSessionFrom, passSessionFrom } from "../../../../../cli/commands/automation/propagateSeat.js";
import {
  PASS_MODEL,
  passRegisterArgv,
  SPAWN_DEFERRED_PROBLEM,
} from "../../../../../cli/commands/automation/propagateSeatOpen.js";
import { EXIT_DEFERRED, EXIT_ERROR } from "../../../../../cli/exitCodes.js";
import { err, ok, unwrap } from "../../../../../lib/result.js";
import type { PassSession, PropagationBatch } from "../../../../../live/resync/propagationBatch.js";
import type { PropagationPort } from "../../../../../live/resync/propagationStore.js";
import {
  type MemoryPropagationRegisters,
  memoryPropagationPort,
  memoryPropagationRegisters,
} from "../../../../recipeStore/propagationFake.js";

const NOW = "2026-09-27T14:30:00.000Z";

/** What the fake edges saw, in order. */
interface Seen {
  /** Each liveness probe, as `<harness>:<slug>`. */
  readonly asked: string[];
  readonly out: string[];
  readonly readings: string[];
  readonly registered: (readonly string[])[];
  readonly spawned: (readonly string[])[];
}

let home = "";
// One store per test: every verb and every sync a test runs sees the same registers.
let registers: MemoryPropagationRegisters;
let propagation: PropagationPort;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "propagate-home-"));
  registers = memoryPropagationRegisters();
  propagation = memoryPropagationPort({ registers });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The open pass as the store holds it now, or null when none is open. */
async function openBatch(): Promise<PropagationBatch | null> {
  const read = unwrap(await propagation.readActiveBatch({ home }));
  return read === undefined ? null : read.batch;
}

/** Plain fake edges — no mocks — recording every landing read, register and spawn. */
function fakeDeps({
  seen,
  admitted = true,
  landing = "ok",
  spawnExit = 0,
  session = "open",
}: {
  seen: Seen;
  admitted?: boolean;
  landing?: "ok" | "fail";
  spawnExit?: number;
  session?: PassSession;
}): CorpusPropagationDeps {
  let minted = 0;
  return {
    mintId: () => {
      minted += 1;
      return `${String(minted).padStart(8, "0")}-batch`;
    },
    now: () => NOW,
    propagation,
    repositories: () => ({ slugs: ["lachiejames/slopweaver"], unresolved: [] }),
    seatAdmitted: () => admitted,
    seatEdges: {
      checkoutFor: () => ok("/checkouts/slopweaver"),
      openSession: ({ argv }) => {
        seen.spawned.push(argv);
        return Promise.resolve(spawnExit);
      },
      register: ({ argv }) => {
        seen.registered.push(argv);
        return Promise.resolve(0);
      },
      passSession: ({ harness, slug }) => {
        seen.asked.push(`${harness}:${slug}`);
        return Promise.resolve(session);
      },
      rowExists: () => false,
    },
    takeLandingReading: ({ by }) => {
      seen.readings.push(by);
      if (landing === "fail") {
        return Promise.resolve(err("github landing exited 1 and recorded no reading"));
      }
      return Promise.resolve(ok({ observedAtIso: NOW, readingId: `reading-${String(seen.readings.length)}` }));
    },
    withBatchLock: async ({ run }) => ok(await run()),
    writeOut: (line) => {
      seen.out.push(line);
    },
  };
}

function seenSink(): Seen {
  return { asked: [], out: [], readings: [], registered: [], spawned: [] };
}

function sync(over: Partial<SyncToPropagate> = {}): SyncToPropagate {
  return {
    home,
    recipeId: "resync-corpus-github",
    source: "github",
    syncFinishedAtIso: "2026-09-27T14:20:00.000Z",
    ...over,
  };
}

const SOURCES = ["github", "slack", "linear", "notion", "gmail", "calendar", "fathom"] as const;

describe("propagateCorpusSync", () => {
  it("takes a fresh landing reading after a github sync and records its receipt on the sync's record", async () => {
    const seen = seenSink();
    const record = await propagateCorpusSync({ deps: fakeDeps({ seen }), sync: sync() });

    expect(seen.readings).toEqual([`corpus-propagation:${record.propagationId}`]);
    expect(record.surfaces[0]).toEqual({
      observedAtIso: NOW,
      producer: "github landing",
      readingId: "reading-1",
      status: "re-derived",
      surface: "pull-requests-review-state",
    });
    expect(unwrap(await propagation.readRecord({ home, propagationId: record.propagationId }))).toEqual(record);
  });

  it("takes no landing reading after a source the review state does not read", async () => {
    const seen = seenSink();
    const record = await propagateCorpusSync({
      deps: fakeDeps({ seen }),
      sync: sync({ recipeId: "resync-corpus-linear", source: "linear" }),
    });
    expect(seen.readings).toEqual([]);
    expect(record.surfaces.map((outcome) => outcome.status)).toEqual(["live", "live", "judgement", "judgement"]);
  });

  it("seats ONE visible Opus pass for seven syncs: the first opens and seats it, the rest join", async () => {
    const seen = seenSink();
    const deps = fakeDeps({ seen });
    for (const source of SOURCES) {
      await propagateCorpusSync({ deps, sync: sync({ recipeId: `resync-corpus-${source}`, source }) });
    }
    const batch = (await openBatch())!;

    expect(seen.registered.length).toBe(1);
    expect(seen.spawned).toEqual([[batch.seat.slug, "--model", PASS_MODEL, "--home", home, "--harness", "cmux"]]);
    expect([batch.revision, batch.doneThrough, batch.seat.seatedAtIso, batch.seat.harness]).toEqual([
      7,
      0,
      NOW,
      "cmux",
    ]);
    expect(batch.seat.slug).toBe("corpus-propagation-pass-2026-09-27-00000001");
  });

  it("saves the seat's harness before the spawn, so a process dying mid-spawn leaves it in the store", async () => {
    const seen = seenSink();
    const base = fakeDeps({ seen });
    const atSpawn: (string | null)[] = [];
    const deps: CorpusPropagationDeps = {
      ...base,
      seatEdges: {
        ...base.seatEdges,
        openSession: async ({ argv }) => {
          atSpawn.push((await openBatch())!.seat.harness);
          return base.seatEdges.openSession({ argv });
        },
      },
    };
    await propagateCorpusSync({ deps, sync: sync() });
    expect(atSpawn).toEqual(["cmux"]);
  });

  it("never seats a second pass while the first one's workspace is open or cmux cannot say, however late", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen }), sync: sync() });
    const later = [
      { session: "open", source: "slack" },
      { session: "unknown", source: "linear" },
    ] as const;
    for (const { session, source } of later) {
      await propagateCorpusSync({
        deps: fakeDeps({ seen, session }),
        sync: sync({ recipeId: `resync-corpus-${source}`, source }),
      });
    }
    expect([seen.registered.length, seen.spawned.length]).toEqual([1, 1]);
  });

  it("seats a fresh pass on a fresh slug once the first one's workspace is gone with syncs pending", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen }), sync: sync() });
    await propagateCorpusSync({
      deps: fakeDeps({ seen, session: "gone" }),
      sync: sync({ recipeId: "resync-corpus-slack", source: "slack" }),
    });
    const batch = (await openBatch())!;
    expect(seen.spawned.map((argv) => argv[0])).toEqual([
      "corpus-propagation-pass-2026-09-27-00000001",
      batch.seat.slug,
    ]);
    expect(batch.seat.slug).not.toBe("corpus-propagation-pass-2026-09-27-00000001");
    expect(batch.revision).toBe(2);
  });

  it("writes a lapsed pass's fresh slug to the store BEFORE spawning it, so a failed save cannot lose it", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen }), sync: sync() });
    const onDiskAtSpawn: string[] = [];
    const gone = fakeDeps({ seen, session: "gone" });
    const deps: CorpusPropagationDeps = {
      ...gone,
      seatEdges: {
        ...gone.seatEdges,
        openSession: async ({ argv }) => {
          onDiskAtSpawn.push((await openBatch())!.seat.slug);
          return gone.seatEdges.openSession({ argv });
        },
      },
    };
    await propagateCorpusSync({ deps, sync: sync({ recipeId: "resync-corpus-slack", source: "slack" }) });
    expect(onDiskAtSpawn).toEqual([seen.spawned[1]![0]]);
  });

  it("records the batch but seats nothing outside a visible session, printing the verb that seats it", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ admitted: false, seen }), sync: sync() });

    expect([seen.registered.length, seen.spawned.length]).toEqual([0, 0]);
    expect(seen.out.at(-1)).toBe(
      `  propagation · pass not seated: this resync is not a visible session on the ambient home — \`slopweaver automation propagate --seat --home ${home}\` opens it`,
    );
  });

  it("puts a failed landing read on the record and still joins the pass", async () => {
    const seen = seenSink();
    const record = await propagateCorpusSync({ deps: fakeDeps({ landing: "fail", seen }), sync: sync() });

    expect(record.surfaces[0]).toEqual({
      detail: "github landing exited 1 and recorded no reading",
      status: "failed",
      surface: "pull-requests-review-state",
    });
    expect(seen.spawned.length).toBe(1);
  });

  it("stamps a failed spawn on the seat, and a retry spawns again without registering twice", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen, spawnExit: 1 }), sync: sync() });
    const failed = (await openBatch())!;
    expect([failed.seat.registeredAtIso, failed.seat.seatedAtIso, failed.seat.lastProblem]).toEqual([
      NOW,
      null,
      "cmux spawn exited 1",
    ]);

    const code = await runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--home", home],
      deps: { propagation: fakeDeps({ seen, session: "gone" }), writeDiagnostic: () => undefined },
    });
    expect(code).toBe(0);
    expect([seen.registered.length, seen.spawned.length]).toEqual([1, 2]);
    expect((await openBatch())!.seat.seatedAtIso).toBe(NOW);
  });

  it("opens a --seat --harness app pass as an app card, records it, and asks the app — not cmux — whether it stands", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ admitted: false, seen }), sync: sync() });
    const code = await runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--harness", "app", "--home", home],
      deps: { propagation: fakeDeps({ seen }), writeDiagnostic: () => undefined },
    });
    const batch = (await openBatch())!;
    expect([code, batch.seat.harness, seen.spawned.at(-1)!.slice(-2)]).toEqual([0, "app", ["--harness", "app"]]);

    // A later sync finds the app pass gone and reseats it where it was, on the app, naming no harness itself.
    await propagateCorpusSync({
      deps: fakeDeps({ seen, session: "gone" }),
      sync: sync({ recipeId: "resync-corpus-slack", source: "slack" }),
    });
    const reseated = (await openBatch())!;
    expect(seen.asked).toEqual([`app:${batch.seat.slug}`]);
    expect([reseated.seat.harness, seen.spawned.at(-1)!.slice(-2)]).toEqual(["app", ["--harness", "app"]]);
    expect(reseated.seat.slug).not.toBe(batch.seat.slug);
  });

  it("reseats a pass seated on cmux on cmux", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ admitted: false, seen }), sync: sync() });
    await runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--harness", "cmux", "--home", home],
      deps: { propagation: fakeDeps({ seen }), writeDiagnostic: () => undefined },
    });
    const batch = (await openBatch())!;
    await propagateCorpusSync({
      deps: fakeDeps({ seen, session: "gone" }),
      sync: sync({ recipeId: "resync-corpus-slack", source: "slack" }),
    });
    const reseated = (await openBatch())!;
    expect(seen.asked).toEqual([`cmux:${batch.seat.slug}`]);
    expect([reseated.seat.harness, seen.spawned.at(-1)!.slice(-2)]).toEqual(["cmux", ["--harness", "cmux"]]);
  });

  it("asks the harness an earlier failed attempt spawned on before spawning again, whatever this attempt names", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen, spawnExit: 1 }), sync: sync() });
    expect((await openBatch())!.seat.harness).toBe("cmux");
    await runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--harness", "app", "--home", home],
      deps: { propagation: fakeDeps({ seen, session: "open" }), writeDiagnostic: () => undefined },
    });
    const batch = (await openBatch())!;
    expect([seen.asked, seen.spawned.length, batch.seat.harness]).toEqual([[`cmux:${batch.seat.slug}`], 1, "cmux"]);
  });

  it("exits 4 on --seat when the spawn backoff defers the spawn, and keeps the batch unseated for the next attempt", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen, spawnExit: EXIT_DEFERRED }), sync: sync() });

    const code = await runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--home", home],
      deps: {
        propagation: fakeDeps({ seen, session: "gone", spawnExit: EXIT_DEFERRED }),
        writeDiagnostic: () => undefined,
      },
    });
    const batch = (await openBatch())!;
    expect([code, batch.seat.seatedAtIso, batch.seat.lastProblem, seen.spawned.length]).toEqual([
      EXIT_DEFERRED,
      null,
      SPAWN_DEFERRED_PROBLEM,
      2,
    ]);
  });

  it("still exits 4 on --seat when the deferral's marker cannot be saved, leaving the batch unseated", async () => {
    const seen = seenSink();
    // The first attempt fails outright, so the stored batch carries a plain failure, never the deferral marker.
    await propagateCorpusSync({ deps: fakeDeps({ seen, spawnExit: EXIT_ERROR }), sync: sync() });
    const before = (await openBatch())!;
    expect(before.seat.lastProblem).toBe("cmux spawn exited 1");
    // Readable, but the attempt's one save loses its compare-and-set — and is not retried.
    registers.batches.failNext({ code: "revisionConflict" });
    const writesBefore = registers.batches.store.writes;
    const code = await runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--home", home],
      deps: {
        propagation: fakeDeps({ seen, session: "gone", spawnExit: EXIT_DEFERRED }),
        writeDiagnostic: () => undefined,
      },
    });
    const batch = (await openBatch())!;
    expect([code, batch.seat.seatedAtIso, batch.seat.lastProblem, seen.spawned.length]).toEqual([
      EXIT_DEFERRED,
      null,
      before.seat.lastProblem,
      2,
    ]);
    expect(registers.batches.store.writes).toBe(writesBefore + 1);
  });

  it("stamps a seat edge that THROWS on the seat rather than losing it — checkout, register or spawn", async () => {
    const throwing = (): never => {
      throw new Error("boom");
    };
    const problems: (string | null)[] = [];
    for (const edge of ["checkoutFor", "register", "openSession"] as const) {
      // A fresh store for each edge, so each sync opens its own pass.
      registers = memoryPropagationRegisters();
      propagation = memoryPropagationPort({ registers });
      const base = fakeDeps({ seen: seenSink() });
      await propagateCorpusSync({
        deps: { ...base, seatEdges: { ...base.seatEdges, [edge]: throwing } },
        sync: sync(),
      });
      const batch = (await openBatch())!;
      problems.push(batch.seat.seatedAtIso, batch.seat.lastProblem);
    }
    expect(problems).toEqual([
      null,
      "the checkout lookup threw: boom",
      null,
      "handover register threw: boom",
      null,
      "cmux spawn threw: boom",
    ]);
  });

  it("adopts a failed spawn's workspace that opened anyway, and spawns nothing while cmux cannot say", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen, spawnExit: 1 }), sync: sync() });
    const seat = ({ session }: { session: PassSession }): Promise<number> =>
      runRecipePropagate({
        argv: ["node", "slopweaver", "recipe", "propagate", "--seat", "--home", home],
        deps: { propagation: fakeDeps({ seen, session }), writeDiagnostic: () => undefined },
      });

    await seat({ session: "unknown" });
    expect([seen.spawned.length, (await openBatch())!.seat.seatedAtIso]).toEqual([1, null]);
    await seat({ session: "open" });
    expect([seen.registered.length, seen.spawned.length]).toEqual([1, 1]);
    expect((await openBatch())!.seat.seatedAtIso).toBe(NOW);
  });
});

describe("appPassSessionFrom", () => {
  it("is open only when a session the app holds stands in the pass's own worktree", () => {
    expect(
      [[], ["/w/other-pass"], ["/w/other-pass", "/w/the-pass"], ["/w/the-pass/sub"]].map((directories) =>
        appPassSessionFrom({ directories, slug: "the-pass" }),
      ),
    ).toEqual(["gone", "gone", "open", "gone"]);
  });
});

describe("passSessionFrom", () => {
  const alive = { kind: "alive", pid: 7, process: "2.1.241", workspaceId: "w1" } as const;
  const empty = { kind: "phantom", reason: "idle shell", why: "host-exited", workspaceId: "w2" } as const;
  const unread = { kind: "unknown", reason: "timeout", workspaceId: "w3" } as const;

  it("counts a workspace only when a session runs in it — an empty terminal a timed-out spawn left is gone", () => {
    expect(
      [[], [empty], [empty, unread], [empty, alive], [unread, alive]].map((verdicts) => passSessionFrom({ verdicts })),
    ).toEqual(["gone", "gone", "unknown", "open", "open"]);
  });
});

describe("passRegisterArgv", () => {
  it("registers a DISPATCH row on the declared checkout, pointing the session at its procedure", () => {
    const argv = passRegisterArgv({ checkout: "/checkouts/slopweaver", home, nowIso: NOW, slug: "pass-slug" });
    expect(argv.slice(2)).toEqual([
      "--dispatch",
      "--slug",
      "pass-slug",
      "--priority",
      "p2",
      "--asked-iso",
      NOW,
      "--workspace",
      "self",
      "--workspace-because",
      "a pass over this installation's own corpus, queue and store",
      "--repo",
      "/checkouts/slopweaver",
      "--home",
      home,
    ]);
    expect(argv[1]).toContain("skills/automation/reference/corpus-propagation.md");
  });
});

describe("runRecipePropagate", () => {
  function run({ rest, seen }: { rest: readonly string[]; seen: Seen }): Promise<number> {
    return runRecipePropagate({
      argv: ["node", "slopweaver", "recipe", "propagate", ...rest, "--home", home],
      deps: { propagation: fakeDeps({ seen }), writeDiagnostic: () => undefined },
    });
  }

  it("exits 3 on --status, --done and --seat while no pass is open", async () => {
    const seen = seenSink();
    const codes = [
      await run({ rest: ["--status"], seen }),
      await run({ rest: ["--done", "--batch", "00000001-batch", "--through-revision", "1"], seen }),
      await run({ rest: ["--seat"], seen }),
    ];
    expect(codes).toEqual([3, 3, 3]);
  });

  it("lists what the pass covers, then confirms it and retires the batch", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen }), sync: sync() });
    seen.out.length = 0;

    expect(await run({ rest: ["--status"], seen })).toBe(0);
    expect(seen.out.slice(0, 3)).toEqual([
      `automation propagate · pass corpus-propagation-pass-2026-09-27-00000001 · revision 1, confirmed through 0 · seated ${NOW}`,
      "  1 sync(s) pending — confirm with `slopweaver automation propagate --done --batch 00000001-batch --through-revision 1`",
      "  r1 resync-corpus-github · synced 2026-09-27T14:20:00.000Z",
    ]);

    expect(await run({ rest: ["--done", "--batch", "00000001-batch", "--through-revision", "1"], seen })).toBe(0);
    expect(await openBatch()).toBe(null);
    expect(seen.out.at(-1)).toBe(
      `automation propagate · corpus-propagation-pass-2026-09-27-00000001 confirmed through revision 1, nothing pending — retired at ${NOW}`,
    );
  });

  it("refuses a stale confirmation naming a batch retired since, leaving the newer one open", async () => {
    const seen = seenSink();
    const deps = fakeDeps({ seen });
    await propagateCorpusSync({ deps, sync: sync() });
    expect(await run({ rest: ["--done", "--batch", "00000001-batch", "--through-revision", "1"], seen })).toBe(0);
    await propagateCorpusSync({ deps, sync: sync({ recipeId: "resync-corpus-slack", source: "slack" }) });
    const opened = (await openBatch())!;
    seen.out.length = 0;

    expect(await run({ rest: ["--done", "--batch", "00000001-batch", "--through-revision", "1"], seen })).toBe(1);
    expect(await openBatch()).toEqual(opened);
  });

  it("keeps the pass open when a sync joined after the revision it read", async () => {
    const seen = seenSink();
    const deps = fakeDeps({ seen });
    await propagateCorpusSync({ deps, sync: sync() });
    await propagateCorpusSync({ deps, sync: sync({ recipeId: "resync-corpus-slack", source: "slack" }) });
    seen.out.length = 0;

    expect(await run({ rest: ["--done", "--batch", "00000001-batch", "--through-revision", "1"], seen })).toBe(0);
    expect(seen.out[1]).toBe("  r2 resync-corpus-slack synced 2026-09-27T14:20:00.000Z");
    expect((await openBatch())!.doneThrough).toBe(1);
  });

  it("refuses a confirmation when the store cannot read the open pass, writing nothing", async () => {
    const seen = seenSink();
    await propagateCorpusSync({ deps: fakeDeps({ seen }), sync: sync() });
    registers.batches.failNext({ code: "storeUnavailable" });
    const writesBefore = registers.batches.store.writes;
    expect(await run({ rest: ["--done", "--batch", "00000001-batch", "--through-revision", "1"], seen })).toBe(1);
    expect(seen.out.at(-1)).toContain("the store could not be opened for corpus propagation");
    expect(registers.batches.store.writes).toBe(writesBefore);
  });
});
