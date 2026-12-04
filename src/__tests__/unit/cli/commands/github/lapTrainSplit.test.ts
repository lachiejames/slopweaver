/*
 * The train's split of a base's required contexts, as pure functions: which job names `ci.yml` declares, which
 * contexts the run judges and which each member's own head does, the preflight's train half, and every way a member's
 * check fails to stand — red, missing on both sides, still running, a status in place of a check, a moved head, a
 * list cut short.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  memberContextLines,
  splitRequiredContexts,
  TRAIN_WORKFLOW_PATH,
  workflowJobNames,
} from "../../../../../cli/commands/github/lapTrainSplit.js";
import { type LapPreflightFacts, lapPreflightVerdict } from "../../../../../cli/commands/github/lapVerdict.js";
import { repoRootOf } from "../../../../../lib/gitRepo.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { GithubChecksSnapshot } from "../../../../../live/github/checks.js";
import type { GithubCheck } from "../../../../../live/github/checksDedupe.js";

const HEAD = "a".repeat(40);
const TESTED = "5".repeat(40);

/** A member's head as the checks read answers it, `over` replacing any field. */
function snapshot(over: Partial<GithubChecksSnapshot>): GithubChecksSnapshot {
  return {
    baseRef: "main",
    checks: [],
    headSha: HEAD,
    mergeable: "MERGEABLE",
    residue: [],
    rollupState: "SUCCESS",
    supersededChecks: [],
    truncated: false,
    ...over,
  };
}

/** A check run named `dev-gate`, `over` replacing any field. */
function devGate(over: Partial<GithubCheck>): GithubCheck {
  return { conclusion: "SUCCESS", kind: "check-run", name: "dev-gate", state: "passed", url: undefined, ...over };
}

/** The lines one member at `HEAD` gets for `dev-gate`, reading `checks`. */
function linesFor({ checks }: { checks: readonly GithubCheck[] }): readonly string[] {
  return memberContextLines({
    contexts: ["dev-gate"],
    members: [{ headSha: HEAD, number: 7, read: { kind: "read", snapshot: snapshot({ checks }) } }],
  });
}

describe("workflowJobNames", () => {
  it("names each job by its key, or by its name when it sets one", () => {
    const text = "jobs:\n  lint:\n    runs-on: x\n  build:\n    name: Build all\n    runs-on: x\n";
    expect(unwrap(workflowJobNames({ text }))).toEqual(["lint", "Build all"]);
  });

  it("reads this repository's own ci.yml as declaring build and integration but not dev-gate", () => {
    const path = join(repoRootOf({ importMetaUrl: import.meta.url }), TRAIN_WORKFLOW_PATH);
    const names = unwrap(workflowJobNames({ text: readFileSync(path, "utf8") }));
    expect(names.length).toBeGreaterThan(0);
    expect([names.includes("build"), names.includes("integration"), names.includes("dev-gate")]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("refuses a file that does not parse, and one with no jobs map", () => {
    const unparseable = unwrapErr(workflowJobNames({ text: "jobs: [" }));
    const jobless = unwrapErr(workflowJobNames({ text: "on: push\n" }));
    expect([unparseable.code, jobless.code]).toEqual(["WORKFLOW_UNPARSEABLE", "WORKFLOW_WITHOUT_JOBS"]);
    expect(unparseable.message).toContain(".github/workflows/ci.yml does not parse as YAML: ");
    expect(jobless.message).toBe(".github/workflows/ci.yml has no jobs map");
  });
});

describe("splitRequiredContexts", () => {
  it("judges a declared context on the run and every other one on the members, in required order", () => {
    expect(
      splitRequiredContexts({ jobs: ["lint", "build", "integration"], required: ["build", "dev-gate", "integration"] }),
    ).toEqual({
      onRun: ["build", "integration"],
      perMember: ["dev-gate"],
    });
  });
});

describe("memberContextLines", () => {
  it("stands on a check run that concluded success", () => {
    expect(linesFor({ checks: [devGate({})] })).toEqual([]);
  });

  it("is red on a check run that concluded failure", () => {
    expect(linesFor({ checks: [devGate({ conclusion: "FAILURE", state: "failed" })] })).toEqual([
      "dev-gate concluded failure on #7's head aaaaaaaaaa",
    ]);
  });

  it("is red on a skipped check, which never ran the gate though the rollup folds it into passed", () => {
    expect(linesFor({ checks: [devGate({ conclusion: "SKIPPED", state: "passed" })] })).toEqual([
      "dev-gate concluded skipped on #7's head aaaaaaaaaa",
    ]);
  });

  it("is red, never waiting, on a check still running or queued", () => {
    expect([
      linesFor({ checks: [devGate({ conclusion: undefined, state: "running" })] }),
      linesFor({ checks: [devGate({ conclusion: undefined, state: "queued" })] }),
    ]).toEqual([
      ["dev-gate is still running on #7's head aaaaaaaaaa, so it has proved nothing yet"],
      ["dev-gate is still queued on #7's head aaaaaaaaaa, so it has proved nothing yet"],
    ]);
  });

  it("is red on a check still running or queued that already carries a SUCCESS conclusion, enforcing the pairing itself", () => {
    expect([
      linesFor({ checks: [devGate({ conclusion: "SUCCESS", state: "running" })] }),
      linesFor({ checks: [devGate({ conclusion: "SUCCESS", state: "queued" })] }),
    ]).toEqual([
      ["dev-gate is still running on #7's head aaaaaaaaaa, so it has proved nothing yet"],
      ["dev-gate is still queued on #7's head aaaaaaaaaa, so it has proved nothing yet"],
    ]);
  });

  it("is red on a context neither the workflow nor the member shows", () => {
    expect(linesFor({ checks: [devGate({ name: "lint" })] })).toEqual([
      "#7's head aaaaaaaaaa carries no dev-gate check and ci.yml has no dev-gate job, so neither shows it",
    ]);
  });

  it("is red on a commit status of that name, which any token can post", () => {
    expect(linesFor({ checks: [devGate({ conclusion: undefined, kind: "status" })] })).toEqual([
      "#7's head aaaaaaaaaa carries dev-gate only as a commit status, not a check run",
    ]);
  });

  it("is red on a head that moved off the one the train tested, a list cut short, or a read that failed", () => {
    const moved = { kind: "read" as const, snapshot: snapshot({ checks: [devGate({})], headSha: "b".repeat(40) }) };
    const cut = { kind: "read" as const, snapshot: snapshot({ checks: [devGate({})], truncated: true }) };
    const lines = memberContextLines({
      contexts: ["dev-gate"],
      members: [
        { headSha: HEAD, number: 7, read: moved },
        { headSha: HEAD, number: 8, read: cut },
        { headSha: HEAD, number: 9, read: { kind: "unreadable", message: "graphql rate limited" } },
      ],
    });
    expect(lines).toEqual([
      `#7's head is now ${"b".repeat(40)}, not the ${HEAD} the train tested`,
      "#8's check list was cut short, so a newer dev-gate could be missing from it",
      "#9's checks could not be read, so dev-gate cannot be shown: graphql rate limited",
    ]);
  });

  it("asks nothing of a member when the workflow shows every context", () => {
    const members = [{ headSha: HEAD, number: 7, read: { kind: "unreadable" as const, message: "down" } }];
    expect(memberContextLines({ contexts: [], members })).toEqual([]);
  });
});

/** A batch preflight's facts over a base requiring build, integration and dev-gate, `over` replacing any field. */
function facts(over: Partial<LapPreflightFacts>): LapPreflightFacts {
  return {
    baseRef: "main",
    baseTip: "4".repeat(40),
    enforceAdmins: false,
    headContainsBase: true,
    headSha: TESTED,
    isAdmin: true,
    planSourcesDiffering: [],
    prState: "open",
    protection: "protected",
    required: [
      { appId: undefined, context: "build" },
      { appId: undefined, context: "dev-gate" },
      { appId: undefined, context: "integration" },
    ],
    trainJobs: undefined,
    ...over,
  };
}

describe("lapPreflightVerdict's train half", () => {
  it("keeps refusing a context a lap never posts when the lap runs here", () => {
    expect(lapPreflightVerdict({ facts: facts({}) }).refusals).toEqual([
      'main requires "dev-gate", which a lap never posts',
    ]);
  });

  it("lets a train run, noting the context its workflow has no job for is judged on each member's own head", () => {
    expect(lapPreflightVerdict({ facts: facts({ trainJobs: ["lint", "build", "integration"] }) })).toEqual({
      notes: [
        '"dev-gate" is no job of ci.yml at 5555555555, so the train judges it on each member\'s own head once its run is green',
      ],
      refusals: [],
    });
  });

  it("refuses a train whose workflow has a job for no required context, so no run could prove it", () => {
    expect(lapPreflightVerdict({ facts: facts({ trainJobs: ["lint"] }) }).refusals).toEqual([
      "no context main requires is a job of ci.yml at 5555555555, so no train run could prove the batch green",
    ]);
  });
});
