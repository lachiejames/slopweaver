/**
 * `slopweaver machine watch` — the between-tick watcher's shell, over injected seams and the in-memory dispatch
 * register (the real port and import, the database alone swapped). The seat is a plain fake function that records
 * what it was asked to open, so the whole verb runs without a cmux workspace.
 *
 * Three properties are what this file exists to hold down, and each is a doctrine rule rather than a
 * preference: every anomalous sample WRITES a row whether or not it seats one; `--for-seconds` is clamped
 * HARD, because a watch that could outlive the tick that started it would be a resident daemon (rule 2); and
 * a dispatch exits 1 as a FINDING, so a caller cannot mistake a clear machine for a failed read.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MAX_WATCH_SECONDS,
  type MachineWatchDeps,
  MIN_INTERVAL_SECONDS,
  runMachineWatchWithDeps,
} from "../../../../../cli/commands/machine/watch.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import type { Logger } from "../../../../../lib/logger.js";
import { unwrap } from "../../../../../lib/result.js";
import type { DiskLimitSettingRead } from "../../../../../live/machine/diskLimits.js";
import { MachineDispatchStoreErrors } from "../../../../../live/machine/dispatchErrors.js";
import type { DispatchRow, DispatchSeat } from "../../../../../live/machine/dispatchRow.js";
import { liveDispatchSignatures, readDispatchRows } from "../../../../../live/machine/dispatchStore.js";
import type { MachineCapacityDeps } from "../../../../../live/machine/read.js";
import { memoryDiskLimitPort, unavailableDiskLimitPort } from "../../../../diskLimitsFake.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../ledgerFake.js";
import { type InMemoryMachineDispatches, inMemoryMachineDispatches } from "../../../../machineDispatchFake.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";

/** This device's own core count, which sizes the load hold at `floor(1.5 x 15)` = 22. */
const CPU_COUNT = 15;

const CLEAR_TOP_TEXT = "Load Avg: 1.0, 1.0, 1.0 \nPID    MEM  \n100    500M \n";
/** A heavy-load reading: load 45.9, well past this device's hold of 22. */
const HOLDING_TOP_TEXT = "Load Avg: 45.9, 40.0, 30.0 \nPID    MEM  \n100    500M \n";
const SWAP_TEXT = "vm.swapusage: total = 4096.00M  used = 512.00M  free = 3584.00M";
const COMPRESSOR_TEXT = "vm.compressor.segment.total: 182761\nvm.compressor.segment.limit: 1234946\n";

/** A logger that records what the verb printed, by stream. */
function captureLogger(): { log: Pick<Logger, "error" | "out">; out: string[]; errs: string[] } {
  const out: string[] = [];
  const errs: string[] = [];
  return {
    errs,
    log: {
      error: ({ msg }) => {
        errs.push(msg);
      },
      out: ({ line }) => {
        out.push(line);
      },
    },
    out,
  };
}

/** A fake machine: fixed `top`/`sysctl` text, one foreign process, no CPU sample. */
function fakeCapacityDeps({ topText }: { topText: string }): MachineCapacityDeps {
  return {
    chairSessionId: () => undefined,
    comms: () => [{ comm: "/opt/homebrew/bin/bfs", pid: 100 }],
    compressorSysctl: () => COMPRESSOR_TEXT,
    cpuCount: () => CPU_COUNT,
    cpuSample: () => undefined,
    disk: () => undefined,
    elapsed: () => [],
    processes: () => [{ argv: "/opt/homebrew/bin/bfs /", pid: 100, ppid: 1 }],
    sessions: () => [],
    statRows: () => [],
    swapUsage: () => SWAP_TEXT,
    swapfileCount: () => 3,
    topReport: () => topText,
    watchedTopReport: () => undefined,
  };
}

/** What a run recorded: the seats it asked for, the instants its clock slept, and each setting it was handed. */
interface WatchCapture {
  readonly deps: MachineWatchDeps;
  readonly seated: DispatchRow[];
  readonly sleeps: number[];
  readonly settings: DiskLimitSettingRead[];
}

let home = "";
let dispatches: InMemoryMachineDispatches;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "machine-watch-"));
  dispatches = inMemoryMachineDispatches();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Build the injected seams over a fake machine, a fake clock and the shared in-memory register. */
function capture({
  topText,
  seat = () => ({ kind: "seated", slug: "machine-load-bfs-aaaaaaaa", workspace: "machine-load-bfs-aaaaaaaa" }),
  liveSignatures = () => new Set<string>(),
  idPrefix = "row",
  limits = memoryDiskLimitPort(),
}: {
  topText: string;
  seat?: (args: {
    row: DispatchRow;
    recordRegistered: (args: { slug: string }) => Promise<void>;
  }) => DispatchSeat | Promise<DispatchSeat>;
  liveSignatures?: MachineWatchDeps["liveSignatures"];
  /** Distinguishes two runs in one case, since the register folds by id and this clock never moves. */
  idPrefix?: string;
  limits?: MachineWatchDeps["limits"];
}): WatchCapture {
  const seated: DispatchRow[] = [];
  const sleeps: number[] = [];
  const settings: DiskLimitSettingRead[] = [];
  let nowMs = Date.parse("2026-09-19T09:00:00.000Z");
  let minted = 0;
  return {
    deps: {
      clock: {
        nowMs: () => nowMs,
        sleep: ({ ms }) => {
          sleeps.push(ms);
          nowMs += ms;
          return Promise.resolve();
        },
      },
      depsFor: ({ setting }) => {
        settings.push(setting);
        return fakeCapacityDeps({ topText });
      },
      dispatches: dispatches.port,
      limits,
      liveSignatures,
      newId: () => {
        minted += 1;
        return `${idPrefix}-${String(minted).padStart(8, "0")}`;
      },
      now: () => new Date(nowMs).toISOString(),
      seat: async ({ row, recordRegistered }) => {
        seated.push(row);
        return seat({ recordRegistered, row });
      },
    },
    seated,
    settings,
    sleeps,
  };
}

/** `slopweaver machine watch <tail>` — the tail starts at argv index 4. */
async function run({
  tail,
  log,
  deps,
}: {
  tail: readonly string[];
  log: Pick<Logger, "error" | "out">;
  deps: MachineWatchDeps;
}): Promise<number> {
  return runMachineWatchWithDeps({ argv: ["node", "slopweaver", "machine", "watch", ...tail], deps, log });
}

/** Every row the register folds to. */
async function rows(): Promise<readonly DispatchRow[]> {
  return unwrap(await readDispatchRows({ dispatches: dispatches.port, home }));
}

describe("runMachineWatchWithDeps", () => {
  it("prints usage on --help without sampling anything", async () => {
    const { log, out } = captureLogger();
    const watch = capture({ topText: CLEAR_TOP_TEXT });

    expect(await run({ deps: watch.deps, log, tail: ["--help"] })).toBe(EXIT_OK);
    expect(out[0]!).toContain("usage: slopweaver machine watch");
    expect(watch.seated).toStrictEqual([]);
  });

  it("refuses an unknown flag", async () => {
    const { errs, log } = captureLogger();
    const watch = capture({ topText: CLEAR_TOP_TEXT });

    expect(await run({ deps: watch.deps, log, tail: ["--detach"] })).toBe(EXIT_USAGE);
    expect(errs.at(-1)!).toContain("usage: slopweaver machine watch");
  });

  it("exits 0 and writes nothing on a clear reading", async () => {
    const { log, out } = captureLogger();
    const watch = capture({ topText: CLEAR_TOP_TEXT });

    expect(await run({ deps: watch.deps, log, tail: ["--home", home] })).toBe(EXIT_OK);
    expect(out[0]!).toContain("machine watch: clear —");
    expect(await rows()).toStrictEqual([]);
    expect(watch.seated).toStrictEqual([]);
  });

  it("dispatches on a hold, seats an investigation, and exits 1 as a FINDING", async () => {
    const { log, out } = captureLogger();
    const watch = capture({ topText: HOLDING_TOP_TEXT });

    expect(await run({ deps: watch.deps, log, tail: ["--home", home] })).toBe(EXIT_ERROR);

    const listed = await rows();

    expect(listed.length).toBe(1);
    expect(listed[0]!.id).toBe("row-00000001");
    expect(listed[0]!.triggers).toStrictEqual(["hold"]);
    expect(listed[0]!.load1).toBe(45.9);
    expect(listed[0]!.seated).toStrictEqual({
      kind: "seated",
      slug: "machine-load-bfs-aaaaaaaa",
      workspace: "machine-load-bfs-aaaaaaaa",
    });
    expect(watch.seated.length).toBe(1);
    expect(out[0]!).toContain("machine watch: DISPATCH");
    expect(out[1]!).toBe("  register: store:machine-dispatches");
  });

  it("hands each sample the owner's setting read from the store, and an outage as unreadable", async () => {
    const watch = capture({ limits: unavailableDiskLimitPort(), topText: CLEAR_TOP_TEXT });

    await run({ deps: watch.deps, log: captureLogger().log, tail: ["--home", home] });

    expect(watch.settings).toStrictEqual([
      { kind: "unreadable", message: `the disk limits setting's store could not be opened: ${FIXTURE_OUTAGE_REASON}` },
    ]);
  });

  it("says a register the store will not read, and still writes the row and seats — the safe way to be wrong", async () => {
    const { errs, log } = captureLogger();
    const watch = capture({ topText: HOLDING_TOP_TEXT });
    dispatches.ledger.failNext({ code: "storeUnavailable" });

    expect(await run({ deps: watch.deps, log, tail: ["--home", home] })).toBe(EXIT_ERROR);
    expect(errs).toStrictEqual([
      `machine watch: ${MachineDispatchStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }).message}`,
    ]);
    expect(watch.seated.length).toBe(1);
    expect((await rows()).map((entry) => entry.id)).toStrictEqual(["row-00000001"]);
  });

  it("records the reason a spawn failed on the row, rather than dropping the dispatch", async () => {
    const { log } = captureLogger();
    const watch = capture({
      seat: () => ({ kind: "none", why: "board row registered, but cmux spawn failed: no server" }),
      topText: HOLDING_TOP_TEXT,
    });

    expect(await run({ deps: watch.deps, log, tail: ["--home", home] })).toBe(EXIT_ERROR);
    expect((await rows())[0]!.seated).toStrictEqual({
      kind: "none",
      why: "board row registered, but cmux spawn failed: no server",
    });
  });

  it("leaves the dispatch id its board row cites when the watch dies MID-SPAWN, and the next watch seats no duplicate", async () => {
    // A live shape: the board row is registered, then `timeout 90` kills the process inside
    // `cmux spawn`. A seat that records and then never resolves is that process, frozen at the kill.
    const killed = capture({
      seat: async ({ recordRegistered }) => {
        await recordRegistered({ slug: "machine-load-hold-on-cpu-row-0000" });
        throw new Error("killed by timeout mid-spawn");
      },
      topText: HOLDING_TOP_TEXT,
    });

    await expect(run({ deps: killed.deps, log: captureLogger().log, tail: ["--home", home] })).rejects.toThrow(
      "killed by timeout mid-spawn",
    );

    expect((await rows()).map((row) => [row.id, row.seated])).toStrictEqual([
      [
        "row-00000001",
        { kind: "registered", sinceIso: "2026-09-19T09:00:00.000Z", slug: "machine-load-hold-on-cpu-row-0000" },
      ],
    ]);

    const next = capture({
      idPrefix: "later",
      liveSignatures: ({ rows: listed }) =>
        liveDispatchSignatures({ nowMs: Date.parse("2026-09-19T09:00:00.000Z"), rows: listed }),
      topText: HOLDING_TOP_TEXT,
    });

    expect(await run({ deps: next.deps, log: captureLogger().log, tail: ["--home", home] })).toBe(EXIT_ERROR);
    expect(next.seated).toStrictEqual([]);
  });

  it("replaces the registered line with the seat the spawn reported", async () => {
    const watch = capture({
      seat: async ({ recordRegistered }) => {
        await recordRegistered({ slug: "machine-load-bfs-aaaaaaaa" });
        return { kind: "seated", slug: "machine-load-bfs-aaaaaaaa", workspace: "machine-load-bfs-aaaaaaaa" };
      },
      topText: HOLDING_TOP_TEXT,
    });

    expect(await run({ deps: watch.deps, log: captureLogger().log, tail: ["--home", home] })).toBe(EXIT_ERROR);
    expect((await rows()).map((row) => row.seated)).toStrictEqual([
      { kind: "seated", slug: "machine-load-bfs-aaaaaaaa", workspace: "machine-load-bfs-aaaaaaaa" },
    ]);
  });

  it("re-states a settlement that landed mid-spawn after its final line, so a reader without the registered arm keeps it", async () => {
    const settlement = { atIso: "2026-09-19T09:01:00.000Z", witness: "settled while the spawn was booting" };
    const watch = capture({
      seat: async ({ recordRegistered, row }) => {
        await recordRegistered({ slug: "machine-load-bfs-aaaaaaaa" });
        // Another session settles the row while this one is still inside `cmux spawn`.
        unwrap(await dispatches.port.append({ home, row: { ...row, settled: settlement } }));
        return { kind: "seated", slug: "machine-load-bfs-aaaaaaaa", workspace: "machine-load-bfs-aaaaaaaa" };
      },
      topText: HOLDING_TOP_TEXT,
    });

    await run({ deps: watch.deps, log: captureLogger().log, tail: ["--home", home] });
    const lines = dispatches.ledger.store.lines.map(
      (stored) => JSON.parse(stored.line.toString("utf8")) as { settled?: unknown; seated: unknown },
    );

    // registered, the other session's settle, the final seat — then the same seat re-stating the settlement,
    // because a reader without the registered arm drops the first two lines and would read the third as open.
    expect(lines.map((line) => line.settled)).toStrictEqual([undefined, settlement, undefined, settlement]);
    expect(lines[3]!.seated).toStrictEqual({
      kind: "seated",
      slug: "machine-load-bfs-aaaaaaaa",
      workspace: "machine-load-bfs-aaaaaaaa",
    });
  });

  it("still WRITES a row when a live investigation holds the signature, and opens no second seat", async () => {
    const first = capture({ topText: HOLDING_TOP_TEXT });
    await run({ deps: first.deps, log: captureLogger().log, tail: ["--home", home] });
    const signature = (await rows())[0]!.signature;
    const second = capture({
      idPrefix: "later",
      liveSignatures: () => new Set([signature]),
      topText: HOLDING_TOP_TEXT,
    });

    expect(await run({ deps: second.deps, log: captureLogger().log, tail: ["--home", home] })).toBe(EXIT_ERROR);
    const listed = await rows();

    expect(listed.length).toBe(2);
    expect(second.seated).toStrictEqual([]);
    expect(listed.find((entry) => entry.id === "later-00000001")!.seated).toStrictEqual({
      kind: "none",
      why: `an investigation is already live on ${signature}`,
    });
  });

  it("still WRITES a row inside the backoff window, saying so — only the seat is rate-limited", async () => {
    const watch = capture({ topText: HOLDING_TOP_TEXT });
    const earlier: DispatchRow = {
      id: "d0",
      load1: 45.9,
      observedIso: "2026-09-19T08:58:00.000Z",
      seated: { kind: "none", why: "an earlier unseated dispatch" },
      settled: undefined,
      signature: "hold|hold on cpu|foreign",
      subject: { kill: undefined, label: "hold on cpu", sessionId: undefined, tree: [], why: "load 45.9" },
      triggers: ["hold"],
    };
    unwrap(await dispatches.port.append({ home, row: earlier }));

    expect(await run({ deps: watch.deps, log: captureLogger().log, tail: ["--home", home] })).toBe(EXIT_ERROR);
    expect(watch.seated).toStrictEqual([]);
    expect((await rows())[0]!.seated).toStrictEqual({
      kind: "none",
      why: "backoff: 1 unsettled dispatch(es) on this signature, 300s window, next seat at 2026-09-19T09:03:00.000Z",
    });
  });

  it("emits the row itself, and only the row, under --json", async () => {
    const { log, out } = captureLogger();
    const watch = capture({ topText: HOLDING_TOP_TEXT });

    expect(await run({ deps: watch.deps, log, tail: ["--home", home, "--json"] })).toBe(EXIT_ERROR);
    expect(out.length).toBe(1);
    expect((JSON.parse(out[0]!) as { id: string }).id).toBe("row-00000001");
  });

  it("takes exactly one sample by default, with no sleep", async () => {
    const watch = capture({ topText: CLEAR_TOP_TEXT });

    await run({ deps: watch.deps, log: captureLogger().log, tail: ["--home", home, "--once"] });

    expect(watch.sleeps).toStrictEqual([]);
  });

  it("samples on the interval across a bounded window", async () => {
    const watch = capture({ topText: CLEAR_TOP_TEXT });
    const { out } = captureLogger();
    const log = { error: () => undefined, out: ({ line }: { line: string }) => out.push(line) };

    await run({ deps: watch.deps, log, tail: ["--home", home, "--for-seconds", "180", "--interval-seconds", "60"] });

    expect(watch.sleeps).toStrictEqual([60_000, 60_000, 60_000]);
    expect(out.length).toBe(4);
  });

  it("clamps an interval below the floor rather than spinning", async () => {
    const watch = capture({ topText: CLEAR_TOP_TEXT });

    await run({
      deps: watch.deps,
      log: captureLogger().log,
      tail: ["--home", home, "--for-seconds", "60", "--interval-seconds", "1"],
    });

    expect(watch.sleeps).toStrictEqual([MIN_INTERVAL_SECONDS * 1000, MIN_INTERVAL_SECONDS * 1000]);
  });

  it("clamps --for-seconds HARD and says so — a longer watch would be a resident daemon", async () => {
    const { errs, log } = captureLogger();
    const watch = capture({ topText: CLEAR_TOP_TEXT });

    await run({
      deps: watch.deps,
      log,
      tail: ["--home", home, "--for-seconds", "86400", "--interval-seconds", "300"],
    });

    expect(errs[0]!).toContain(`--for-seconds is capped at ${String(MAX_WATCH_SECONDS)}s and was clamped to it`);
    expect(watch.sleeps.length).toBe(MAX_WATCH_SECONDS / 300);
  });
});
