/*
 * `github lap --train` over a base requiring a context its workflow has no job for, end to end over plain fakes: the
 * run is judged on what `ci.yml` declares, and `dev-gate` on each member's own head after the run is green and before
 * the first merge. Pinned: a member whose `dev-gate` is red, missing, still running, or running or queued with a
 * SUCCESS conclusion already on it lands nothing; a context neither side shows lands nothing; a split leaving the run
 * nothing to judge publishes nothing; and the dry run says which context it will judge where. The read before each
 * member's own merge is `lapTrainMembers.test.ts`'s.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runGithubLap } from "../../../../../cli/commands/github/lapRun.js";
import { ok } from "../../../../../lib/result.js";
import type { GithubCheck } from "../../../../../live/github/checksDedupe.js";
import type { GithubTrainApi } from "../../../../../outbound/github/lapTrainApi.js";
import { ARGS, batchDeps, HEADS, observe } from "../../../../lapBatchFixture.js";
import {
  BEFORE_MEMBERS,
  checksRead,
  DEV_GATE_PASSED,
  type MemberTrainRun,
  RUN_URL,
  runMemberTrain,
  TESTED,
  trainApi,
} from "../../../../lapTrainFixture.js";

let homes: string[] = [];
afterEach(() => {
  for (const home of homes) {
    rmSync(home, { force: true, recursive: true });
  }
  homes = [];
});

/** A fresh home this file removes after each test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-lap-split-"));
  homes.push(home);
  return home;
}

/** Run a train over a base requiring `contexts`, build and dev-gate unless named, `ci.yml` declaring build only. */
function train({
  memberChecks,
  contexts,
}: {
  memberChecks: GithubTrainApi["memberChecks"];
  contexts?: readonly string[];
}): Promise<MemberTrainRun> {
  return runMemberTrain({ home: freshHome(), memberChecks, ...(contexts === undefined ? {} : { contexts }) });
}

describe("runGithubLap --train over a context ci.yml has no job for", () => {
  it("judges build on the run and dev-gate on every member's head after the green, then lands every member", async () => {
    const ran = await train({ memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    expect(ran.code).toBe(0);
    expect(ran.landing.slice(0, 8)).toEqual([...BEFORE_MEMBERS, "read checks #7", "hold #7"]);
    expect(ran.landing.filter((line) => line.startsWith("merge"))).toEqual([
      "merge #7 acknowledging none",
      "merge #8 acknowledging base-moved",
      "merge #9 acknowledging base-moved",
    ]);
    expect(ran.out).toContain(
      `github lap: train green — all 1 required contexts ci.yml declares passed on ${TESTED.slice(0, 10)} (${RUN_URL})`,
    );
    expect(ran.out).toContain("github lap: train members — dev-gate passed on every member's own head (3 read)");
  });

  it("lands nothing when one member's dev-gate is red", async () => {
    const red: GithubCheck = { ...DEV_GATE_PASSED, conclusion: "FAILURE", state: "failed" };
    const ran = await train({ memberChecks: checksRead({ at: 8, checks: [DEV_GATE_PASSED], odd: [red] }) });
    expect(ran.code).toBe(1);
    expect(ran.landing).toEqual(BEFORE_MEMBERS);
    expect(ran.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — dev-gate concluded failure on #8's head ${HEADS[8]!.slice(0, 10)}`,
    ]);
  });

  it("lands nothing when one member's dev-gate is missing, or still running", async () => {
    const running: GithubCheck = { ...DEV_GATE_PASSED, conclusion: undefined, state: "running" };
    const missing = await train({ memberChecks: checksRead({ at: 9, checks: [DEV_GATE_PASSED], odd: [] }) });
    const stillRunning = await train({
      memberChecks: checksRead({ at: 7, checks: [DEV_GATE_PASSED], odd: [running] }),
    });
    expect([missing.code, stillRunning.code]).toEqual([1, 1]);
    expect([missing.landing, stillRunning.landing]).toEqual([BEFORE_MEMBERS, BEFORE_MEMBERS]);
    expect([...missing.diagnostic, ...stillRunning.diagnostic]).toEqual([
      `github lap: train stopped, nothing landed — #9's head ${HEADS[9]!.slice(0, 10)} carries no dev-gate check and ci.yml has no dev-gate job, so neither shows it`,
      `github lap: train stopped, nothing landed — dev-gate is still running on #7's head ${HEADS[7]!.slice(0, 10)}, so it has proved nothing yet`,
    ]);
  });

  it("lands nothing on a running or queued dev-gate that already carries a SUCCESS conclusion", async () => {
    const ran: MemberTrainRun[] = [];
    for (const state of ["running", "queued"] as const) {
      const unfinished: GithubCheck = { ...DEV_GATE_PASSED, conclusion: "SUCCESS", state };
      ran.push(await train({ memberChecks: checksRead({ at: 8, checks: [DEV_GATE_PASSED], odd: [unfinished] }) }));
    }
    expect(ran.map((one) => one.code)).toEqual([1, 1]);
    expect(ran.map((one) => one.landing)).toEqual([BEFORE_MEMBERS, BEFORE_MEMBERS]);
    expect(ran.map((one) => one.diagnostic)).toEqual(
      ["running", "queued"].map((state) => [
        `github lap: train stopped, nothing landed — dev-gate is still ${state} on #8's head ${HEADS[8]!.slice(0, 10)}, so it has proved nothing yet`,
      ]),
    );
  });

  it("lands nothing on a required context neither the workflow nor any member shows", async () => {
    const ran = await train({
      contexts: ["build", "dev-gate", "security"],
      memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }),
    });
    expect(ran.code).toBe(1);
    expect(ran.landing).toEqual(BEFORE_MEMBERS);
    expect(ran.diagnostic).toEqual(
      [7, 8, 9].map(
        (number) =>
          `github lap: train stopped, nothing landed — #${String(number)}'s head ${HEADS[number]!.slice(0, 10)} carries no security check and ci.yml has no security job, so neither shows it`,
      ),
    );
  });

  it("publishes nothing when no required context is a job of ci.yml, so the run would judge nothing", async () => {
    const ran = await train({ contexts: ["dev-gate"], memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    expect(ran.code).toBe(1);
    expect(ran.landing).toEqual([]);
    expect(ran.diagnostic).toEqual([
      `github lap: train refused, nothing published — no context main requires is a job of ci.yml at ${TESTED.slice(0, 10)}, so no run could prove it green`,
    ]);
  });

  it("names on a dry run each required context it will judge on the members, and reads and publishes nothing", async () => {
    const observed = observe();
    const api = trainApi({ landing: observed.landing, memberChecks: checksRead({ checks: [] }), standing: undefined });
    const deps = batchDeps({ home: freshHome(), observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: [...ARGS, "--train", "--dry-run"] })).toBe(0);
    expect(observed.landing).toEqual([]);
    // The batch fixture's base requires build and integration; its ci.yml declares build alone.
    expect(observed.out.filter((line) => line.includes(" is no job of ") || line.includes("would then"))).toEqual([
      `github lap: note — "integration" is no job of ci.yml at ${TESTED.slice(0, 10)}, so the train judges it on each member's own head once its run is green`,
      "github lap: train would then read every member's own head, and land nothing unless each other context main requires is a check there that concluded success, reading it again on each member just before its merge",
    ]);
  });

  it("reads no member when ci.yml declares every required context", async () => {
    const ran = await train({ contexts: ["build"], memberChecks: checksRead({ checks: [] }) });
    expect(ran.code).toBe(0);
    expect(ran.landing.filter((line) => line.startsWith("read checks"))).toEqual([]);
  });
});
