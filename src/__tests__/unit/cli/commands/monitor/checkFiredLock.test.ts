/*
 * A fired `monitor check` runs its sources' deferred evidence only once its fired-pass lock is released: the onset
 * capture's `log` read may take its 120 s bound, and a second fired pass waiting on the lock gives up after about
 * 30 s and posts nothing. The `log` seam here tries the lock exactly as that second pass would, mid-read.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runMonitorCheck } from "../../../../../cli/commands/monitor/check.js";
import { underFiredPassLock } from "../../../../../cli/commands/monitor/checkFiredLock.js";
import type { MonitorDeps } from "../../../../../cli/commands/monitor/deps.js";
import { EXIT_OK } from "../../../../../cli/exitCodes.js";
import { err, ok, unwrap } from "../../../../../lib/result.js";
import { holdFiredPassLock } from "../../../../../monitor/firedPassLock.js";
import { fseventsdSpec } from "../../../../../monitor/fseventsdBloated.js";
import type { FseventsdSeams } from "../../../../../monitor/fseventsdBloatedSource.js";
import type { OnsetCaptureSeams } from "../../../../../monitor/fseventsdOnset/capture.js";
import { memoryPlanHealthPorts } from "../../../../claudePlanProbesFixture.js";
import { memoryCodexFleetCapPort } from "../../../../codexFleetCapFixture.js";
import { fileHandRegister } from "../../../../handRegisterFixture.js";
import { memoryHandStatePorts } from "../../../../handSingletonStoresFixture.js";
import { memoryMonitorStorePorts } from "../../../../monitorStorePortsFixture.js";
import { memoryOrgHealthPort } from "../../../../orgHealthStoreFixture.js";
import { memoryPlanRegisterPort } from "../../../../planRegisterFixture.js";

const NOW = "2026-09-19T06:00:00.000Z";

let home = "";
let out: string[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "monlock-"));
  out = [];
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The verb's seams over `processes`, stdout recorded, every other channel answering nothing a pass here reaches. */
function deps({ processes }: { processes: FseventsdSeams }): MonitorDeps {
  return {
    claudeProjectsDir: join(home, "claude-projects"),
    cmuxConfigPath: join(home, "cmux.json"),
    fleetCapPort: memoryCodexFleetCapPort(),
    orgHealthPort: memoryOrgHealthPort(),
    pagePublished: async () => ok(false),
    registerPort: memoryPlanRegisterPort(),
    ...memoryPlanHealthPorts(),
    ...memoryMonitorStorePorts({ now: () => new Date(0) }),
    processes,
    hand: {
      ...memoryHandStatePorts(),
      branchesDeclaring: () => [],
      consoleBase: () => "http://localhost:3000",
      lookAt: () => {
        throw new Error("the monitor lane posts through the store and looks at no page");
      },
      now: () => NOW,
      platform: "darwin",
      register: fileHandRegister(),
      rowPullRequests: () => ({ kind: "not-asked" }),
      run: () => undefined,
      writeDiagnostic: () => undefined,
      writeOut: () => undefined,
    },
    now: () => NOW,
    openPage: async ({ url }) => err(`no page opens in this test: ${url}`),
    platform: "darwin",
    writeDiagnostic: () => undefined,
    writeOut: (line) => {
      out.push(line);
    },
  };
}

describe("runMonitorCheck — a fired pass's deferred evidence runs after the fired-pass lock is released", () => {
  it("lets a second fired pass hold the lock while the first one's onset log read is still running", async () => {
    const during: ReturnType<typeof holdFiredPassLock>[] = [];
    const reportedAtLog: string[] = [];
    const onset: OnsetCaptureSeams = {
      createExclusive: () => ok("created"),
      exists: () => false,
      // The `log` read stands in for one at its 120 s bound: a second fired pass tries the lock once, right here.
      readLog: () => {
        during.push(holdFiredPassLock({ attempts: 1, home, now: () => NOW, wait: async () => undefined }));
        reportedAtLog.push(...out);
        return ok("");
      },
      readPs: () => err("the empty log names no client, so ps is never asked"),
    };
    const processes: FseventsdSeams = {
      comms: () => [{ comm: fseventsdSpec().comm, pid: 345 }],
      onset,
      watchedTopReport: () => "PID    MEM  \n345    3G\n",
    };
    const rest = ["--home", home, "--json", "--fire", "--only", "fseventsd-bloated", "--now", NOW];

    expect(await runMonitorCheck({ deps: deps({ processes }), rest })).toBe(EXIT_OK);

    expect(during.length).toBe(1);
    const second = unwrap(await during[0]!);
    expect(second.stillHeld()).toBe(true);
    second.release();
    // The pass had posted its card and printed its whole report before the `log` read began.
    expect(reportedAtLog).toStrictEqual(out);
    expect(JSON.parse(out[0]!).actions.map((action: { kind: string }) => action.kind)).toStrictEqual(["posted"]);
  });
});

describe("underFiredPassLock", () => {
  const evidenceLog: string[] = [];
  beforeEach(() => {
    evidenceLog.length = 0;
  });

  /** Try the lock once, as a second fired pass would; its one attempt runs synchronously, at the call. */
  function tryLock(): ReturnType<typeof holdFiredPassLock> {
    return holdFiredPassLock({ attempts: 1, home, now: () => NOW, wait: async () => undefined });
  }

  /** Whether a tried lock was free, releasing it when it was. */
  async function wasFree({ tried }: { tried: ReturnType<typeof holdFiredPassLock> }): Promise<boolean> {
    const probe = await tried;
    probe.map((lease) => lease.release());
    return probe.isOk();
  }

  it("runs the held evidence after the release, and answers the body's own exit code", async () => {
    const atEvidence: ReturnType<typeof holdFiredPassLock>[] = [];
    let freeInBody = true;
    const code = await underFiredPassLock({
      body: async ({ evidenceHolder }) => {
        evidenceHolder.hold({
          effects: [
            () => {
              atEvidence.push(tryLock());
            },
          ],
        });
        freeInBody = await wasFree({ tried: tryLock() });
        return 7;
      },
      home,
      now: () => NOW,
      writeDiagnostic: () => undefined,
    });
    expect(atEvidence.length).toBe(1);
    expect([code, freeInBody, await wasFree({ tried: atEvidence[0]! })]).toStrictEqual([7, false, true]);
  });

  it("runs no held evidence when the body throws, and still releases the lock", async () => {
    const running = underFiredPassLock({
      body: async ({ evidenceHolder }) => {
        evidenceHolder.hold({ effects: [() => evidenceLog.push("evidence")] });
        throw new Error("hand register write failed");
      },
      home,
      now: () => NOW,
      writeDiagnostic: () => undefined,
    });
    await expect(running).rejects.toThrow("hand register write failed");
    expect([evidenceLog, await wasFree({ tried: tryLock() })]).toStrictEqual([[], true]);
  });
});
