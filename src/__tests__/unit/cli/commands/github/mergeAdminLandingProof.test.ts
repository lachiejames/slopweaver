/*
 * `github merge --admin` and the landing proof hold: a description whose proof slots are reasons never merges, a dry
 * run (so `github lap --land`'s preflight) refuses the same way, and only a dependency bot's bump is exempt, by its
 * author. Every edge is a plain fake from `mergeAdminRunFixture.ts` — no mocks.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { okAsync } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { performAdminMerge } from "../../../../../cli/commands/github/mergeAdminRun.js";
import type { AdminMergeRequest, GithubAdminMergeDeps } from "../../../../../cli/commands/github/mergeAdminTypes.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../cli/exitCodes.js";
import type { AdminMergePr } from "../../../../../outbound/github/adminMerge.js";
import { LandingProofErrors, landingProofRefusalLines } from "../../../../../outbound/github/landingProof.js";
import { type MemoryDoorLedger, memoryDoorLedger } from "../../../../doorLedgerFixture.js";
import { ACME_BUMP_BOT, PR_242_BODY, recordingOrganisation } from "../../../../landingProofFixture.js";
import {
  type AdminMergeHarness,
  adminMergeHarness,
  adminMergePr,
  adminMergeRequest,
} from "../../../../mergeAdminRunFixture.js";

let home: string;
let door: MemoryDoorLedger;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-landing-proof-"));
  door = memoryDoorLedger();
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** A harness whose GitHub read answers the pull request `over` describes. */
function harness({
  pr,
  over = {},
}: {
  pr: Partial<AdminMergePr>;
  over?: Partial<GithubAdminMergeDeps>;
}): AdminMergeHarness {
  return adminMergeHarness({ door, over: { ...over, api: { read: () => okAsync(adminMergePr(pr)) } } });
}

/** Every merge argument in this case's own home. */
function request(over: Partial<AdminMergeRequest> = {}): AdminMergeRequest {
  return adminMergeRequest({ home, over });
}

/** What the verb prints for the merged chair move's body: both slots named, every line prefixed as a refusal. */
const HELD_242 = landingProofRefusalLines({
  command: "github merge --admin",
  error: LandingProofErrors.proofNotShown({ slots: ["Proof of the problem", "Proof of the solution"] }),
  number: 21,
}).map((line) => `refused: ${line}`);

describe("performAdminMerge and the landing proof hold", () => {
  it("refuses the merged chair move's body, merges nothing, records no door decision and never reads the Codex floor", async () => {
    const h = harness({ pr: { body: PR_242_BODY } });
    const code = await performAdminMerge({ deps: h.deps, request: request() });

    expect(code).toBe(EXIT_ERROR);
    expect(h.merges).toEqual([]);
    expect(door.records()).toEqual([]);
    expect(h.order.includes("readCodexLoop")).toBe(false);
    expect(h.lines.slice(-4)).toEqual(HELD_242);
  });

  it("refuses the same body under --dry-run, so lap --land's preflight stops before a lane", async () => {
    const h = harness({ pr: { body: PR_242_BODY } });
    const code = await performAdminMerge({ deps: h.deps, request: request({ execution: "dry-run" }) });

    expect(code).toBe(EXIT_ERROR);
    expect(h.lines.slice(-4)).toEqual(HELD_242);
    expect(h.lines.some((line) => line.startsWith("would merge"))).toBe(false);
  });

  it("refuses an empty body as unreadable, never as filled", async () => {
    const h = harness({ pr: { body: "" } });
    const code = await performAdminMerge({ deps: h.deps, request: request() });

    expect(code).toBe(EXIT_ERROR);
    expect(h.merges).toEqual([]);
    expect(h.lines.at(-4)).toContain("github merge --admin blocked because pull request #21's description cannot land");
  });

  it("does not take an acknowledgement: --acknowledge-all still refuses", async () => {
    const h = harness({ pr: { body: PR_242_BODY } });
    const acknowledgement = { acknowledge: [], acknowledgeAll: true, reason: "everything" };
    const code = await performAdminMerge({ deps: h.deps, request: request({ acknowledgement }) });

    expect(code).toBe(EXIT_ERROR);
    expect(h.merges).toEqual([]);
  });

  it("merges a person's filled body without reading the organisation record", async () => {
    const reads: string[] = [];
    const h = harness({
      over: { landingProof: recordingOrganisation({ reads }) },
      pr: { author: { login: "acme-dev", type: "User" } },
    });
    const code = await performAdminMerge({ deps: h.deps, request: request() });

    expect(code).toBe(EXIT_OK);
    expect(h.merges.length).toBe(1);
    expect(reads).toEqual([]);
  });

  it("merges the public Renovate App's bump with reason slots, without reading the organisation record", async () => {
    const reads: string[] = [];
    const h = harness({
      over: { landingProof: recordingOrganisation({ reads }) },
      pr: { author: { login: "renovate", type: "Bot" }, body: PR_242_BODY },
    });
    const code = await performAdminMerge({ deps: h.deps, request: request() });

    expect(code).toBe(EXIT_OK);
    expect(h.merges.length).toBe(1);
    expect(reads).toEqual([]);
  });

  it("merges the organisation's configured bump bot's bump, reading the record once", async () => {
    const reads: string[] = [];
    const h = harness({
      over: { landingProof: recordingOrganisation({ reads }) },
      pr: { author: ACME_BUMP_BOT, body: PR_242_BODY },
    });
    const code = await performAdminMerge({ deps: h.deps, request: request() });

    expect(code).toBe(EXIT_OK);
    expect(reads).toEqual([home]);
  });

  it("refuses a person whose login is the configured bot's", async () => {
    const h = harness({
      over: { landingProof: recordingOrganisation({ reads: [] }) },
      pr: { author: { login: "acme-bot", type: "User" }, body: PR_242_BODY },
    });

    expect(await performAdminMerge({ deps: h.deps, request: request() })).toBe(EXIT_ERROR);
    expect(h.merges).toEqual([]);
  });

  it("keeps the hold, and says why, when the record a Bot's exemption needs does not read", async () => {
    const h = harness({
      over: { landingProof: recordingOrganisation({ broken: true, reads: [] }) },
      pr: { author: ACME_BUMP_BOT, body: PR_242_BODY },
    });
    const code = await performAdminMerge({ deps: h.deps, request: request() });

    expect(code).toBe(EXIT_ERROR);
    expect(h.merges).toEqual([]);
    expect(h.lines.at(-1)).toContain("refused: note: the organisation record did not read (");
  });
});
