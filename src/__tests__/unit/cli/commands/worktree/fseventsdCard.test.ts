/**
 * `fireFseventsdBloated` and the prune's balloon stand-down. The pass is the REAL in-process `monitor check`, run
 * over a temp home with a fake process table and recording onset seams, so fseventsd is never read on this machine:
 * no `top`, no `log`, no process listing, and no note or page is raised. The one process a pass here starts is the
 * fired-pass lock's own-start probe, `/bin/ps -p` on this test's own pid (`../../../../../admit/operationLock.ts`),
 * as in every fired-pass test.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fireFseventsdBloated,
  standDownForFseventsdBalloon,
} from "../../../../../cli/commands/worktree/fseventsdCard.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../../../../cli/exitCodes.js";
import { handRowsReadOf } from "../../../../../hand/storedRegister.js";
import { err, ok, type Result } from "../../../../../lib/result.js";
import { fseventsdSpec } from "../../../../../monitor/fseventsdBloated.js";
import type { FseventsdSeams } from "../../../../../monitor/fseventsdBloatedSource.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { fileStoredHandRegister } from "../../../../handRegisterFixture.js";
import { recordingMonitorDeps } from "../../../../monitorDepsFixture.js";

const NOW = "2026-11-22T21:00:00.000Z";
const PID = 582;

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "fsev-card-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const LOG_LINE =
  "2026-11-22 20:00:00.000 E  fseventsd[582:1] [com.apple.fsevents:daemon] " +
  "fsevent_add_client: no bundle id available for pid 4101\n";

/**
 * A process table holding fseventsd at {@link PID} with `top` reading `mem`, and onset seams that record every call
 * and keep what they "wrote" in memory — so a second pass finds the capture the first one took. Each `log` read
 * answers the next of `logs` (the last repeating), and notes which cards the register already held as it started.
 */
function balloonAt({ mem, logs = [ok(LOG_LINE)] }: { mem: string; logs?: readonly Result<string, string>[] }): {
  processes: FseventsdSeams;
  onsetCalls: string[];
  cardsAtLog: { id: string; postedBy: string }[][];
} {
  const onsetCalls: string[] = [];
  const cardsAtLog: { id: string; postedBy: string }[][] = [];
  const written = new Set<string>();
  const processes: FseventsdSeams = {
    comms: () => [{ comm: fseventsdSpec().comm, pid: PID }],
    onset: {
      createExclusive: ({ path }) => {
        onsetCalls.push("create");
        if (written.has(path)) {
          return ok("already-existed");
        }
        written.add(path);
        return ok("created");
      },
      exists: ({ path }) => {
        onsetCalls.push("exists");
        return written.has(path);
      },
      readLog: () => {
        cardsAtLog.push(postedCards());
        onsetCalls.push("log");
        return logs[Math.min(cardsAtLog.length, logs.length) - 1]!;
      },
      readPs: ({ pids }) => {
        onsetCalls.push(`ps ${pids.join(",")}`);
        return ok("");
      },
    },
    watchedTopReport: () => `PID    MEM  \n${String(PID)}    ${mem}\n`,
  };
  return { cardsAtLog, onsetCalls, processes };
}

/** Every posted card in the temp home's hand register, as its id and who posted it. */
function postedCards(): { id: string; postedBy: string }[] {
  // Synchronous on purpose: the onset's log read is a sync seam, so this reads the test home's file directly.
  const { rows } = handRowsReadOf({ stored: fileStoredHandRegister({ home }) });
  return rows.flatMap((row) => (row.kind === "posted" ? [{ id: row.step.id, postedBy: row.step.postedBy }] : []));
}

describe("fireFseventsdBloated", () => {
  it("posts the balloon's card once, keyed by pid, however many prunes stand down while it stays open", async () => {
    const recording = recordingMonitorDeps({ nowIso: NOW });
    const { processes, onsetCalls, cardsAtLog } = balloonAt({ mem: "7.4G" });
    const deps = { ...recording.deps, processes };

    const first = await fireFseventsdBloated({ bySession: "worktree prune", deps, home });
    const afterFirst = postedCards();
    const second = await fireFseventsdBloated({ bySession: "worktree prune", deps, home });

    expect([first, second]).toStrictEqual([EXIT_OK, EXIT_OK]);
    expect(afterFirst).toStrictEqual([{ id: "mon-fsev-582", postedBy: "worktree prune" }]);
    expect(postedCards()).toStrictEqual([{ id: "mon-fsev-582", postedBy: "worktree prune" }]);
    // The card is already in the register when `log` starts: a pass killed during that read has posted it.
    expect(cardsAtLog).toStrictEqual([[{ id: "mon-fsev-582", postedBy: "worktree prune" }]]);
    // The capture is taken on the first pass only; the second finds it there and reads no log.
    expect(onsetCalls).toStrictEqual(["exists", "log", "ps 4101", "create", "exists"]);
    expect(recording.launches()).toBe(0);
    expect(recording.out).toStrictEqual([]);
  });

  it("posts the card on a pass whose log read fails, writes no capture, and takes it whole on the next", async () => {
    const recording = recordingMonitorDeps({ nowIso: NOW });
    const { processes, onsetCalls, cardsAtLog } = balloonAt({ logs: [err("timed out"), ok(LOG_LINE)], mem: "7.4G" });
    const deps = { ...recording.deps, processes };

    const first = await fireFseventsdBloated({ bySession: "worktree prune", deps, home });
    const afterFirst = postedCards();
    const second = await fireFseventsdBloated({ bySession: "worktree prune", deps, home });

    const card = { id: "mon-fsev-582", postedBy: "worktree prune" };
    expect([first, second]).toStrictEqual([EXIT_OK, EXIT_OK]);
    expect(afterFirst).toStrictEqual([card]);
    expect(postedCards()).toStrictEqual([card]);
    expect(cardsAtLog).toStrictEqual([[card], [card]]);
    expect(onsetCalls).toStrictEqual(["exists", "log", "exists", "log", "ps 4101", "create"]);
  });

  it("posts nothing while a voice call lease is live", async () => {
    const calls = join(stateHomePaths({ home }).homeDocsSite, "slopweaver-1a2b3c4d.hold", "calls");
    mkdirSync(calls, { recursive: true });
    writeFileSync(join(calls, "live.json"), JSON.stringify({ untilMs: Date.parse(NOW) + 60_000 }));
    const recording = recordingMonitorDeps({ nowIso: NOW });
    const { processes, onsetCalls } = balloonAt({ mem: "7.4G" });

    const code = await fireFseventsdBloated({
      bySession: "worktree prune",
      deps: { ...recording.deps, processes },
      home,
    });

    expect(code).toBe(EXIT_OK);
    expect(postedCards()).toStrictEqual([]);
    expect(recording.launches()).toBe(0);
    // The reading is unmeasurable, but the evidence is still taken: the capture runs over the line whatever the leases say.
    expect(onsetCalls).toStrictEqual(["exists", "log", "ps 4101", "create"]);
  });

  it("posts nothing at the 2 GiB line, and takes no capture", async () => {
    const recording = recordingMonitorDeps({ nowIso: NOW });
    const { processes, onsetCalls } = balloonAt({ mem: "2048M" });

    const code = await fireFseventsdBloated({
      bySession: "worktree prune",
      deps: { ...recording.deps, processes },
      home,
    });

    expect(code).toBe(EXIT_OK);
    expect(postedCards()).toStrictEqual([]);
    expect(recording.launches()).toBe(0);
    expect(onsetCalls).toStrictEqual([]);
  });
});

describe("standDownForFseventsdBalloon", () => {
  it("fires the card pass once and still exits expected-empty when the pass fails", async () => {
    let fired = 0;
    const result = await standDownForFseventsdBalloon({
      fire: async () => {
        fired += 1;
        return EXIT_ERROR;
      },
      holdLine: "worktree prune: fseventsd reads 7.4 GB; stood down",
    });

    expect([result, fired]).toStrictEqual([EXIT_EXPECTED_EMPTY, 1]);
  });
});
