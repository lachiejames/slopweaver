/*
 * The train's reads of each member's own head (`lapTrainMembers.ts`): once for every member after the run is green,
 * and again for each member immediately before its own merge. Pinned directly: no read at all when the workflow
 * declares every required context, one read per member, and the same judgement at both reads, a running or queued
 * check carrying SUCCESS included. Pinned end to end: a member's dev-gate re-run to queued, running or failure on an
 * unchanged head between the two reads stops the train at that member, the members before it landed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { BatchMember } from "../../../../../cli/commands/github/lapBatchPhases.js";
import { memberRecheck, membersUnshown } from "../../../../../cli/commands/github/lapTrainMembers.js";
import type { GithubCheck } from "../../../../../live/github/checksDedupe.js";
import type { GithubTrainApi } from "../../../../../outbound/github/lapTrainApi.js";
import { HEADS, sha } from "../../../../lapBatchFixture.js";
import {
  checksRead,
  DEV_GATE_PASSED,
  type MemberTrainRun,
  rerunBetweenReads,
  runMemberTrain,
} from "../../../../lapTrainFixture.js";

let homes: string[] = [];
afterEach(() => {
  for (const home of homes) {
    rmSync(home, { force: true, recursive: true });
  }
  homes = [];
});

/** One member at its fixture head, as the batch would land it. */
function member({ number }: { number: number }): BatchMember {
  return {
    link: { commit: sha({ tag: `c${String(number)}` }), headSha: HEADS[number]!, number, tree: sha({ tag: "tree" }) },
    onto: sha({ tag: "base" }),
    simulatedBaseMoved: [],
  };
}

/** A session over `o/r` printing into `out`, and an api logging each member it reads into `reads`. */
function reader({ memberChecks }: { memberChecks: GithubTrainApi["memberChecks"] }): {
  session: { args: { owner: string; repo: string }; deps: { out: (line: string) => void } };
  api: Pick<GithubTrainApi, "memberChecks">;
  out: string[];
  reads: number[];
} {
  const out: string[] = [];
  const reads: number[] = [];
  return {
    api: {
      memberChecks: (args) => {
        reads.push(args.number);
        return memberChecks(args);
      },
    },
    out,
    reads,
    session: { args: { owner: "o", repo: "r" }, deps: { out: (line) => out.push(line) } },
  };
}

const UNFINISHED: readonly GithubCheck[] = [
  { ...DEV_GATE_PASSED, conclusion: "SUCCESS", state: "running" },
  { ...DEV_GATE_PASSED, conclusion: "SUCCESS", state: "queued" },
];

describe("membersUnshown", () => {
  it("reads no member when the workflow declares every required context", async () => {
    const one = reader({ memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    const batch = { members: [member({ number: 7 })] };
    expect(await membersUnshown({ ...one, batch, perMember: [] })).toEqual([]);
    expect(one.reads).toEqual([]);
  });

  it("reads every member once and reports the pass when each shows dev-gate passed", async () => {
    const one = reader({ memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    const batch = { members: [member({ number: 7 }), member({ number: 8 })] };
    expect(await membersUnshown({ ...one, batch, perMember: ["dev-gate"] })).toEqual([]);
    expect(one.reads).toEqual([7, 8]);
    expect(one.out).toEqual(["github lap: train members — dev-gate passed on every member's own head (2 read)"]);
  });
});

describe("memberRecheck", () => {
  it("is absent when the workflow declares every required context, so nothing is read before a merge", () => {
    const one = reader({ memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    expect(memberRecheck({ ...one, perMember: [] })).toBe(undefined);
  });

  it("answers nothing and reports the pass for a member whose dev-gate passed on its head", async () => {
    const one = reader({ memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    const recheck = memberRecheck({ ...one, perMember: ["dev-gate"] })!;
    expect(await recheck(member({ number: 8 }))).toEqual([]);
    expect(one.reads).toEqual([8]);
    expect(one.out).toEqual([
      `github lap: #8 re-read just before its merge — dev-gate passed on its head ${HEADS[8]!.slice(0, 10)}`,
    ]);
  });

  it("refuses a running or queued dev-gate that already carries a SUCCESS conclusion", async () => {
    const lines: (readonly string[])[] = [];
    for (const check of UNFINISHED) {
      const one = reader({ memberChecks: checksRead({ checks: [check] }) });
      lines.push(await memberRecheck({ ...one, perMember: ["dev-gate"] })!(member({ number: 8 })));
    }
    expect(lines).toEqual(
      ["running", "queued"].map((state) => [
        `dev-gate is still ${state} on #8's head ${HEADS[8]!.slice(0, 10)}, so it has proved nothing yet`,
      ]),
    );
  });
});

describe("runGithubLap --train, the read before each member's merge", () => {
  /** Run the batch fixture's train under a fresh home this file removes. */
  function train({ memberChecks }: { memberChecks: GithubTrainApi["memberChecks"] }): Promise<MemberTrainRun> {
    const home = mkdtempSync(join(tmpdir(), "sw-lap-members-"));
    homes.push(home);
    return runMemberTrain({ home, memberChecks });
  }

  it("reads every member twice, once before the first merge and once before its own", async () => {
    const ran = await train({ memberChecks: checksRead({ checks: [DEV_GATE_PASSED] }) });
    expect(ran.code).toBe(0);
    expect(ran.landing.filter((line) => line.startsWith("read checks"))).toEqual(
      ["#7", "#8", "#9", "#7", "#8", "#9"].map((number) => `read checks ${number}`),
    );
    expect(ran.out).toContain(
      `github lap: #8 re-read just before its merge — dev-gate passed on its head ${HEADS[8]!.slice(0, 10)}`,
    );
  });

  it("stops at the second member when its dev-gate is re-run to queued, running or failure on an unchanged head between the two reads", async () => {
    const second: readonly GithubCheck[] = [
      { ...DEV_GATE_PASSED, conclusion: undefined, state: "queued" },
      { ...DEV_GATE_PASSED, conclusion: undefined, state: "running" },
      { ...DEV_GATE_PASSED, conclusion: "FAILURE", state: "failed" },
    ];
    const ran: MemberTrainRun[] = [];
    for (const check of second) {
      ran.push(await train({ memberChecks: rerunBetweenReads({ at: 8, second: check }) }));
    }
    const head = HEADS[8]!.slice(0, 10);
    expect(ran.map((one) => one.code)).toEqual([1, 1, 1]);
    expect(ran.map((one) => one.landing.filter((line) => line.startsWith("merge")))).toEqual([
      ["merge #7 acknowledging none"],
      ["merge #7 acknowledging none"],
      ["merge #7 acknowledging none"],
    ]);
    expect(ran.map((one) => one.diagnostic)).toEqual([
      [`github lap: batch stopped — dev-gate is still queued on #8's head ${head}, so it has proved nothing yet`],
      [`github lap: batch stopped — dev-gate is still running on #8's head ${head}, so it has proved nothing yet`],
      [`github lap: batch stopped — dev-gate concluded failure on #8's head ${head}`],
    ]);
    expect(ran.map((one) => one.out.filter((line) => /^github lap: (landed|batch landed) /u.test(line)))).toEqual(
      second.map(() => [
        expect.stringMatching(/^github lap: landed #7 as \S{10}, the tree the batch simulated$/u),
        "github lap: batch landed 1 of 3 on one lap",
      ]),
    );
  });

  it("stops at the second member on a running or queued dev-gate carrying SUCCESS at the read before its merge", async () => {
    const ran: MemberTrainRun[] = [];
    for (const check of UNFINISHED) {
      ran.push(await train({ memberChecks: rerunBetweenReads({ at: 8, second: check }) }));
    }
    expect(ran.map((one) => one.landing.filter((line) => line.startsWith("merge")))).toEqual([
      ["merge #7 acknowledging none"],
      ["merge #7 acknowledging none"],
    ]);
    expect(ran.map((one) => one.diagnostic)).toEqual(
      ["running", "queued"].map((state) => [
        `github lap: batch stopped — dev-gate is still ${state} on #8's head ${HEADS[8]!.slice(0, 10)}, so it has proved nothing yet`,
      ]),
    );
  });
});
