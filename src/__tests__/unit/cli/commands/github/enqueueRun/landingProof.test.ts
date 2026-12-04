/*
 * `github enqueue` and the landing proof hold: a description whose proof slots are reasons is never pressed, under
 * `--dry-run` and `--json` too, `--dequeue` stays exempt because leaving a queue is not a landing, and only a
 * dependency bot's bump is exempt, by its author.
 */
import { afterEach, describe, expect, it } from "vitest";

import { runGithubEnqueue } from "../../../../../../cli/commands/github/enqueueRun.js";
import { LandingProofErrors, landingProofRefusalLines } from "../../../../../../outbound/github/landingProof.js";
import { ACME_BUMP_BOT, PR_242_BODY, recordingOrganisation } from "../../../../../landingProofFixture.js";
import { pr } from "./fixtures.js";
import { api, depsFor, noCalls, removeHomes, scratchHome } from "./harness.js";

afterEach(() => {
  removeHomes();
});

const REPO = ["--pr", "9", "--repo", "acme/widget"];

/** What the verb prints for the merged chair move's body. */
const HELD_242 = landingProofRefusalLines({
  command: "github enqueue",
  error: LandingProofErrors.proofNotShown({ slots: ["Proof of the problem", "Proof of the solution"] }),
  number: 9,
});

const QUEUED_242 = pr({ body: PR_242_BODY, entry: { estimatedSecondsToMerge: 60, position: 1, state: "QUEUED" } });

describe("github enqueue and the landing proof hold", () => {
  it("refuses the merged chair move's body and presses nothing, before any sweep", async () => {
    const out: string[] = [];
    const calls = noCalls();
    const sweeps: unknown[] = [];
    const code = await runGithubEnqueue({
      deps: depsFor({
        diagnostic: [],
        home: scratchHome({ label: "proof-held" }),
        out,
        surface: api({ calls, reads: [pr({ body: PR_242_BODY })] }),
        sweeps,
      }),
      rest: REPO,
    });

    expect(code).toBe(1);
    expect(calls.enqueued).toEqual([]);
    expect(calls.stackEnqueued).toEqual([]);
    expect(sweeps).toEqual([]);
    expect(out.slice(-4)).toEqual(HELD_242);
  });

  it("refuses the same body under --dry-run", async () => {
    const out: string[] = [];
    const code = await runGithubEnqueue({
      deps: depsFor({
        diagnostic: [],
        home: scratchHome({ label: "proof-dry" }),
        out,
        surface: api({ calls: noCalls(), reads: [pr({ body: PR_242_BODY })] }),
      }),
      rest: [...REPO, "--dry-run"],
    });

    expect(code).toBe(1);
    expect(out.slice(-4)).toEqual(HELD_242);
  });

  it("prints one refused --json document carrying the hold's lines", async () => {
    const out: string[] = [];
    const code = await runGithubEnqueue({
      deps: depsFor({
        diagnostic: [],
        home: scratchHome({ label: "proof-json" }),
        out,
        surface: api({ calls: noCalls(), reads: [pr({ body: PR_242_BODY })] }),
      }),
      rest: [...REPO, "--json"],
    });
    const report = JSON.parse(out.join("\n")) as { outcome: string; lines: string[] };

    expect(code).toBe(1);
    expect(out.length).toBe(1);
    expect(report.outcome).toBe("refused");
    expect(report.lines).toEqual(HELD_242);
  });

  it("still dequeues a pull request whose proof is not shown, reading no organisation record", async () => {
    const calls = noCalls();
    const reads: string[] = [];
    const code = await runGithubEnqueue({
      deps: {
        ...depsFor({
          diagnostic: [],
          home: scratchHome({ label: "proof-dequeue" }),
          out: [],
          surface: api({ calls, reads: [QUEUED_242, pr({ body: PR_242_BODY })] }),
        }),
        landingProof: recordingOrganisation({ reads }),
      },
      rest: [...REPO, "--dequeue"],
    });

    expect(code).toBe(0);
    expect(calls.dequeued).toEqual(["PR_kwabc"]);
    expect(reads).toEqual([]);
  });

  it("presses the configured bump bot's bump with reason slots", async () => {
    const calls = noCalls();
    const reads: string[] = [];
    const home = scratchHome({ label: "proof-bot" });
    const bump = pr({ author: ACME_BUMP_BOT, body: PR_242_BODY });
    const code = await runGithubEnqueue({
      deps: {
        ...depsFor({
          diagnostic: [],
          home,
          out: [],
          surface: api({ calls, reads: [bump, { ...bump, entry: QUEUED_242.entry }] }),
        }),
        landingProof: recordingOrganisation({ reads }),
      },
      rest: REPO,
    });

    expect(code).toBe(0);
    expect(calls.enqueued).toEqual([{ expectedHeadOid: "cafe1234", nodeId: "PR_kwabc" }]);
    expect(reads).toEqual([home]);
  });

  it("refuses a person whose login is the configured bot's", async () => {
    const calls = noCalls();
    const code = await runGithubEnqueue({
      deps: {
        ...depsFor({
          diagnostic: [],
          home: scratchHome({ label: "proof-imposter" }),
          out: [],
          surface: api({ calls, reads: [pr({ author: { login: "acme-bot", type: "User" }, body: PR_242_BODY })] }),
        }),
        landingProof: recordingOrganisation({ reads: [] }),
      },
      rest: REPO,
    });

    expect(code).toBe(1);
    expect(calls.enqueued).toEqual([]);
  });
});
