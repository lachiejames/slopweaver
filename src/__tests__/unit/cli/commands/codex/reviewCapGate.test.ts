/**
 * The past-the-cap refusal, read over a real state home and a real checkout: two reviewed diffs refuse a third
 * before anything is spent, a diff already reviewed still runs, and a later fix is refused again. Past the cap is a
 * hold: the break-glass variable opens only a fold that cannot be read, and only the pinned supervisor's extension —
 * for THIS exact diff in THIS repository, granted by the session holding the pin — admits a diff past it. A
 * baseline-bump witness counts in its own lane: two spent general passes leave it its first, and a third witness is
 * refused in the witness lane's words.
 *
 * Zero mocks: general passes are Claude fallback receipts written through the in-memory register port — the cap is
 * on review, not on a provider, so they spend the same two passes a Codex row does — and witness passes are Codex
 * pass records published through the in-memory pass register (`./reviewCapGateFixture.ts`).
 */

import { appendFileSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ALLOW_CODEX_REVIEW_PASS_CAP_ENV,
  pastCapVerdict,
  reviewCapVerdict,
} from "../../../../../cli/commands/codex/reviewCapGate.js";
import type { FallbackRegisterPort } from "../../../../../codex/fallbackPort.js";
import { resolveGitCommonDir } from "../../../../../codex/gitDiff.js";
import { appendPassExtension } from "../../../../../codex/passExtensionStore.js";
import type { ReviewLane } from "../../../../../codex/reviewLane.js";
import { hatchFor } from "../../../../../hatch/lookup.js";
import { unwrap } from "../../../../../lib/result.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { FALLBACK_FIXTURE_OUTAGE, unavailableFallbackRegisterPort } from "../../../../fallbackRegisterFixture.js";
import { memorySupersessionPort } from "../../../../landingRegistersFixture.js";
import { REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";
import { diffAtMinute, recordFallback, removeScratch, scratch } from "./fallbackBranchFixture.js";
import {
  CHAIR_ID,
  clearPassPorts,
  passPortFor,
  pinChair,
  refusalTail,
  reviewedBranch,
  syntheticDiff,
  VERB,
  verdictAt,
  witnessRecord,
} from "./reviewCapGateFixture.js";

afterEach(() => {
  removeScratch();
  clearPassPorts();
});

/** The last line every past-cap hold ends with. */
const NO_HATCH =
  "This hold has no escape hatch: a pass past the cap is the pinned supervisor's to approve, and a variable any " +
  "session could set would be a seat granting itself one. SLOPWEAVER_ALLOW_CODEX_REVIEW_PASS_CAP opens only a fold " +
  "that cannot be read.";

/** The material-rebase line every hold over these pre-identity receipts carries. */
const NO_EVIDENCE =
  "Not a material-rebase pass either: pass two's newest row, or this diff, records no usable base, head and patch " +
  "identity, so no material change can be shown (a row written before the identity existed proves nothing).";

/** The general lane's way on, as the past-cap hold prints it. */
const GENERAL_WAY_ON =
  "The way on: send the pinned supervisor one line naming the run, this diff and why; only it records " +
  '`slopweaver codex extend --run <slug> --diff <sha256> --lane general --reason "<why>"`, or land it with every ' +
  "finding still standing acknowledged as codex-loop-incomplete with a --reason (`codex status --check` prints " +
  "each one).";

const EXTENSION_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const SEAT_ID = "66666666-0000-8888-9999-000000000000";

/** One Codex witness pass on `feature`, over the diff at `minute`, published as `codex review` publishes it. */
async function recordWitness({ dir, home, minute }: { dir: string; home: string; minute: number }): Promise<void> {
  const written = await passPortFor({ home }).publish({ home, record: witnessRecord({ dir, minute }) });
  expect(written.isOk()).toBe(true);
}

describe("reviewCapVerdict", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("lets the second pass run over a new diff, and says which pass it is", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10] });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 20, repoRoot });
    expect(verdict).toEqual({ lines: ["codex review: review pass 2 of 2 on feature"], refused: false });
  });

  it("holds a third diff before anything is spent, printing its full sha256 and the supervisor's route", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict).toEqual({
      lines: [
        "codex review: PAST THE CAP — feature has had 2 review passes (diffs dddddddddddd…, dddddddddddd…) " +
          `against a cap of 2, and no extension by the pinned supervisor approves this diff, ${diffAtMinute({ minute: 30 })}.`,
        NO_EVIDENCE,
        GENERAL_WAY_ON,
        NO_HATCH,
      ],
      refused: true,
    });
  });

  it("holds a third diff with the break-glass variable set and no extension — the variable is no grant", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const env = { [ALLOW_CODEX_REVIEW_PASS_CAP_ENV]: "1" };
    const verdict = await verdictAt({ env, fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines.at(-1)).toBe(NO_HATCH);
  });

  it("still runs another property over a diff the branch already reviewed — that is the same pass", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 10, repoRoot });
    expect(verdict).toEqual({ lines: ["codex review: review pass 1 of 2 on feature"], refused: false });
  });

  it("refuses when the fold cannot be read, since it cannot tell this diff is within the cap", async () => {
    const { home, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const verdict = await verdictAt({ fallbackPort: unavailableFallbackRegisterPort(), home, minute: 30, repoRoot });
    const hatch = hatchFor({ id: "codex-review-pass-cap" });
    expect(verdict).toEqual({
      lines: [
        `${hatch.command} blocked because ${hatch.caught} (which review pass this diff, ` +
          `${diffAtMinute({ minute: 30 })}, would be on feature cannot ` +
          `be told, so it might be past the cap: the fallback receipts could not be read: ${FALLBACK_FIXTURE_OUTAGE.message} ` +
          "— the landing floor refuses on the same read, so repair it first).",
        ...refusalTail(),
      ],
      refused: true,
    });
  });

  it("runs under the hatch when the fold cannot be read, and says so", async () => {
    const { home, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const verdict = await verdictAt({
      env: { [ALLOW_CODEX_REVIEW_PASS_CAP_ENV]: "1" },
      fallbackPort: unavailableFallbackRegisterPort(),
      home,
      minute: 30,
      repoRoot,
    });
    expect(verdict).toEqual({
      lines: [
        "codex review: the two-pass review cap could not be checked (the fallback receipts could not be read: " +
          `${FALLBACK_FIXTURE_OUTAGE.message}), and SLOPWEAVER_ALLOW_CODEX_REVIEW_PASS_CAP=1 runs this review ` +
          "anyway — say why in the pull request",
      ],
      refused: false,
    });
  });

  it("refuses nothing on a detached HEAD, which no branch's count covers", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const verdict = await reviewCapVerdict({
      branch: null,
      diff: syntheticDiff({ minute: 30, repoRoot }),
      env: {},
      fallbackPort: port,
      home,
      lane: "general",
      passPort: passPortFor({ home }),
      supersessions: memorySupersessionPort(),
      verb: VERB,
    });
    expect(verdict).toEqual({ lines: [], refused: false });
  });

  it("lets a witness run on a branch whose two general passes are spent, announced as a witness pass", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    const verdict = await verdictAt({ fallbackPort: port, home, lane: "baseline-bump-witness", minute: 30, repoRoot });
    expect(verdict).toEqual({ lines: ["codex review: baseline-bump witness pass 1 of 2 on feature"], refused: false });
  });
});

describe("pastCapVerdict in the witness lane", () => {
  it("holds a third witness diff in its own words, sending the bump to the supervisor rather than a leftover", () => {
    const verdict = pastCapVerdict({
      branch: "feature",
      diffSha256: "c".repeat(64),
      extensionNote: undefined,
      lane: "baseline-bump-witness",
      refusal: "identical-patch",
      reviewed: ["a".repeat(64), "b".repeat(64)],
      verb: VERB,
    });
    expect(verdict).toEqual({
      lines: [
        "codex review: PAST THE CAP — feature has had 2 baseline-bump witness passes (diffs aaaaaaaaaaaa…, " +
          `bbbbbbbbbbbb…) against a cap of 2, and no extension by the pinned supervisor approves this diff, ${"c".repeat(64)}.`,
        "Not a material-rebase pass either: the base moved, but with its movement removed the edit is one already " +
          "reviewed — an identical patch after a rebase earns no extra review.",
        "The way on: send the pinned supervisor one line naming the run, this diff and why; only it records " +
          '`slopweaver codex extend --run <slug> --diff <sha256> --lane baseline-bump-witness --reason "<why>"`, ' +
          "since baseline-bump-unwitnessed has no landing acknowledgement.",
        NO_HATCH,
      ],
      refused: true,
    });
  });
});

describe("reviewCapVerdict past the cap, with the supervisor's extension", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  /** One extension row for `feature`, approving the diff at `minute` in `lane` of the repository `gitCommonDir` names. */
  function extension({
    gitCommonDir,
    grantor = CHAIR_ID,
    home,
    lane = "general",
    minute = 30,
    run = "acme-parser",
  }: {
    gitCommonDir: string;
    grantor?: string;
    home: string;
    lane?: ReviewLane;
    minute?: number;
    run?: string;
  }): void {
    const appended = appendPassExtension({
      home,
      row: {
        after: undefined,
        atIso: "2026-11-27T01:00:00.000Z",
        branch: "feature",
        diffSha256: diffAtMinute({ minute }),
        gitCommonDir,
        grantedBy: { host: "claude-code", id: grantor },
        id: EXTENSION_ID,
        lane,
        reason: "the fix moved the parser",
        repoRoot: "/nowhere",
        run,
        schemaVersion: 1,
      },
    });
    expect(appended.isOk()).toBe(true);
  }

  /** A branch with two spent general passes, the chair pinned, and the checkout's shared `.git`. */
  async function cappedAndPinned(): Promise<{
    dir: string;
    gitCommonDir: string;
    home: string;
    port: FallbackRegisterPort;
    repoRoot: string;
  }> {
    const branch = await reviewedBranch({ minutes: [10, 20] });
    pinChair({ home: branch.home });
    return { ...branch, gitCommonDir: unwrap(resolveGitCommonDir({ cwd: branch.repoRoot })) };
  }

  const ADMITTED =
    `codex review: review pass 3 on feature, past its cap of 2, extension ${EXTENSION_ID} by the pinned supervisor ` +
    "for run acme-parser: the fix moved the parser";

  /** The opening line of a general-lane hold over the diff at minute 30 after two passes, with `note` inside it. */
  function heldLine({ note }: { note: string }): string {
    return (
      "codex review: PAST THE CAP — feature has had 2 review passes (diffs dddddddddddd…, dddddddddddd…) against " +
      `a cap of 2, and no extension by the pinned supervisor approves this diff, ${diffAtMinute({ minute: 30 })} (${note}).`
    );
  }

  it("admits the exact diff the pinned supervisor extended, naming the row, the run and the reason", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict).toEqual({ lines: [ADMITTED], refused: false });
  });

  it("holds a later fix once the approved diff was reviewed, and keeps admitting the approved diff", async () => {
    const { dir, gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home });
    await recordFallback({ dir, home, minute: 30, port, propertyId: "r3-07", verdict: "BROKEN" });
    const next = await verdictAt({ fallbackPort: port, home, minute: 40, repoRoot });
    expect(next.refused).toBe(true);
    expect(next.lines[0]).toBe(
      "codex review: PAST THE CAP — feature has had 3 review passes (diffs dddddddddddd…, dddddddddddd…, " +
        "dddddddddddd…) against a cap of 2, and no extension by the pinned supervisor approves this diff, " +
        `${diffAtMinute({ minute: 40 })}.`,
    );
    const same = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(same).toEqual({ lines: [ADMITTED], refused: false });
  });

  it("holds a new diff the extension does not name, though the branch holds one", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home, minute: 50 });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
  });

  it("admits the approved diff whichever run on the branch reviews it, since it is the same pass", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home, run: "acme-earlier" });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(false);
    expect(verdict.lines[0]).toContain(`extension ${EXTENSION_ID} by the pinned supervisor for run acme-earlier`);
  });

  it("holds still when the extension names another repository's branch of the same name", async () => {
    const { home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir: "/elsewhere/.git", home });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toBe(
      "codex review: PAST THE CAP — feature has had 2 review passes (diffs dddddddddddd…, dddddddddddd…) against " +
        `a cap of 2, and no extension by the pinned supervisor approves this diff, ${diffAtMinute({ minute: 30 })}.`,
    );
  });

  it("never lends a witness extension to the general lane", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home, lane: "baseline-bump-witness" });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
  });

  it("admits a third witness diff the supervisor extended in the witness lane, announced as a witness pass", async () => {
    const { dir, gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    await recordWitness({ dir, home, minute: 41 });
    await recordWitness({ dir, home, minute: 42 });
    const capped = await verdictAt({ fallbackPort: port, home, lane: "baseline-bump-witness", minute: 30, repoRoot });
    expect(capped.refused).toBe(true);
    extension({ gitCommonDir, home, lane: "baseline-bump-witness" });
    const verdict = await verdictAt({ fallbackPort: port, home, lane: "baseline-bump-witness", minute: 30, repoRoot });
    expect(verdict).toEqual({
      lines: [
        `codex review: baseline-bump witness pass 3 on feature, past its cap of 2, extension ${EXTENSION_ID} by the ` +
          "pinned supervisor for run acme-parser: the fix moved the parser",
      ],
      refused: false,
    });
  });

  it("admits the exact diff the pinned supervisor extended when the fold cannot be read, and says the fold went unread", async () => {
    const { gitCommonDir, home, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home });
    const verdict = await verdictAt({ fallbackPort: unavailableFallbackRegisterPort(), home, minute: 30, repoRoot });
    expect(verdict).toEqual({
      lines: [
        "codex review: which review pass this diff would be on feature cannot be told (the fallback receipts could " +
          `not be read: ${FALLBACK_FIXTURE_OUTAGE.message}), and extension ${EXTENSION_ID} by the pinned supervisor ` +
          "for run acme-parser approves this exact diff past the cap: the fix moved the parser",
      ],
      refused: false,
    });
  });

  it("admits the extended diff over an unreadable fold beside an undecodable row, as the readable fold does", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home });
    appendFileSync(stateHomePaths({ home }).codexPassExtensionsJsonl, "{not json\n");
    const unreadable = await verdictAt({ fallbackPort: unavailableFallbackRegisterPort(), home, minute: 30, repoRoot });
    expect(unreadable.refused).toBe(false);
    expect(unreadable.lines[0]).toContain(`extension ${EXTENSION_ID} by the pinned supervisor for run acme-parser`);
    const readable = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(readable).toEqual({ lines: [ADMITTED], refused: false });
  });

  it("still refuses an unreadable fold when the only extension names another diff", async () => {
    const { gitCommonDir, home, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, home, minute: 50 });
    const verdict = await verdictAt({ fallbackPort: unavailableFallbackRegisterPort(), home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines.slice(1)).toEqual(refusalTail());
  });

  it("still refuses an unreadable fold when the extension's grantor does not hold the pin, and says so", async () => {
    const { gitCommonDir, home, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, grantor: SEAT_ID, home });
    const verdict = await verdictAt({ fallbackPort: unavailableFallbackRegisterPort(), home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toContain(
      "repair it first; 1 extension row(s) naming this diff were granted by a session that does not hold the " +
        "supervisor pin (workspace:374) and approve nothing).",
    );
    expect(verdict.lines.slice(1)).toEqual(refusalTail());
  });

  it("refuses an unreadable fold over an undecodable register row, naming both reads that failed", async () => {
    const { home, repoRoot } = await cappedAndPinned();
    const path = stateHomePaths({ home }).codexPassExtensionsJsonl;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, "{not json\n");
    const verdict = await verdictAt({ fallbackPort: unavailableFallbackRegisterPort(), home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toContain(`the fallback receipts could not be read: ${FALLBACK_FIXTURE_OUTAGE.message}`);
    expect(verdict.lines[0]).toContain(
      "repair it first; 1 pass-extension row(s) would not decode and approve nothing (line 1: not JSON)).",
    );
    expect(verdict.lines.slice(1)).toEqual(refusalTail());
  });

  it("holds a row granted by a session that does not hold the pin, and says so", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    extension({ gitCommonDir, grantor: SEAT_ID, home });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toBe(
      heldLine({
        note:
          "1 extension row(s) naming this diff were granted by a session that does not hold the supervisor pin " +
          "(workspace:374) and approve nothing",
      }),
    );
  });

  it("holds every row when no supervisor pin is recorded, since no grantor can be shown to hold it", async () => {
    const { home, port, repoRoot } = await reviewedBranch({ minutes: [10, 20] });
    extension({ gitCommonDir: unwrap(resolveGitCommonDir({ cwd: repoRoot })), home });
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toBe(
      heldLine({ note: "no supervisor pin is recorded, so no extension's grantor can be shown to hold it" }),
    );
  });

  it("holds over an unreadable register row and says so, approving nothing from it", async () => {
    const { home, port, repoRoot } = await cappedAndPinned();
    const path = stateHomePaths({ home }).codexPassExtensionsJsonl;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, "{not json\n");
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toBe(
      heldLine({ note: "1 pass-extension row(s) would not decode and approve nothing (line 1: not JSON)" }),
    );
  });

  it("holds when the whole register will not read — its directory a link to another home's — approving nothing", async () => {
    const { gitCommonDir, home, port, repoRoot } = await cappedAndPinned();
    const elsewhere = scratch({ label: "elsewhere" });
    extension({ gitCommonDir, home: elsewhere });
    const path = stateHomePaths({ home }).codexPassExtensionsJsonl;
    mkdirSync(dirname(dirname(path)), { recursive: true });
    symlinkSync(dirname(stateHomePaths({ home: elsewhere }).codexPassExtensionsJsonl), dirname(path));
    const verdict = await verdictAt({ fallbackPort: port, home, minute: 30, repoRoot });
    expect(verdict.refused).toBe(true);
    expect(verdict.lines[0]).toBe(
      heldLine({
        note:
          `the pass-extension register at ${path} would not read: its directory ${dirname(path)} is a symbolic ` +
          "link, which a register never is, so no extension was read",
      }),
    );
  });
});
