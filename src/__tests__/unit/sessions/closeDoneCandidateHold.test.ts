/**
 * What holds a seat whose own run is done (`../../../sessions/closeDoneCandidateHold.ts`): another open run in its
 * worktree, a journal that could not be read to rule one out, or a submission since its run ended, inside the bound.
 * The incident's own instants are the fixture. Pure — every input inline.
 */
import { describe, expect, it } from "vitest";

import {
  closeDoneCandidateHold,
  type OpenRunsAtWorktree,
  WORKED_PAST_RUN_END_HOLD_MS,
} from "../../../sessions/closeDoneCandidateHold.js";
import type { DoneEvidence } from "../../../sessions/dispatchDoneEvidence.js";

const ENDED = "2026-11-29T05:00:00.000Z";
const SUBMITTED = "2026-12-07T01:46:29.000Z";
/** The sweep that closed the seat, 22 minutes after the owner's last message (rounded to the second). */
const NOW = "2026-12-07T02:08:29.000Z";
const SEAT = "/w/.claude/worktrees.noindex/a-seat-the-owner-talks-to";
const OWN = "a-seat-the-owner-talks-to";
const RUN_CLOSED: DoneEvidence = { endedAtIso: ENDED, kind: "run-closed" };

/** A lookup answering `answer` for any worktree. */
function runs(answer: OpenRunsAtWorktree): (args: { readonly worktree: string }) => OpenRunsAtWorktree {
  return () => answer;
}

const NONE = runs({ kind: "known", slugs: [] });

/**
 * The hold for one seat, every input defaulted to the incident's. A `latestSubmittedAtIso` passed as `undefined` means
 * none, so it is read by presence rather than defaulted.
 */
function holdFor(over: {
  evidence?: DoneEvidence;
  latestSubmittedAtIso?: string | undefined;
  nowIso?: string;
  openRunsIn?: (args: { readonly worktree: string }) => OpenRunsAtWorktree;
}): ReturnType<typeof closeDoneCandidateHold> {
  const { evidence = RUN_CLOSED, nowIso = NOW, openRunsIn = NONE } = over;
  const latestSubmittedAtIso = "latestSubmittedAtIso" in over ? over.latestSubmittedAtIso : SUBMITTED;
  return closeDoneCandidateHold({ evidence, latestSubmittedAtIso, nowIso, openRunsIn, rowSlug: OWN, worktree: SEAT });
}

describe("closeDoneCandidateHold — another open run in the worktree", () => {
  it("holds the incident's seat on the four runs it still held, sorted, never counting its own slug", () => {
    const four = runs({
      kind: "known",
      slugs: ["acme-run-d", OWN, "acme-run-c", "acme-run-a", "acme-run-b"],
    });
    expect(holdFor({ latestSubmittedAtIso: undefined, openRunsIn: four })).toEqual({
      heldSlugs: ["acme-run-a", "acme-run-b", "acme-run-c", "acme-run-d"],
      reason: "holds-open-run",
    });
  });

  it("asks the lookup about the seat's own worktree", () => {
    const asked: string[] = [];
    holdFor({
      openRunsIn: ({ worktree }) => {
        asked.push(worktree);
        return { kind: "known", slugs: [] };
      },
    });
    expect(asked).toEqual([SEAT]);
  });

  it("frees a seat whose worktree holds only its own run", () => {
    expect(holdFor({ latestSubmittedAtIso: undefined, openRunsIn: runs({ kind: "known", slugs: [OWN] }) })).toBe(
      undefined,
    );
  });

  it("holds every seat, naming the journals, when one could not be read", () => {
    expect(holdFor({ openRunsIn: runs({ kind: "unreadable", slugs: ["b-run", "a-run", "b-run"] }) })).toEqual({
      reason: "open-run-evidence-unreadable",
      unreadableSlugs: ["a-run", "b-run"],
    });
  });

  it("reports the open run ahead of a recent submission, both being true", () => {
    expect(holdFor({ openRunsIn: runs({ kind: "known", slugs: ["acme-run-a"] }) })).toEqual({
      heldSlugs: ["acme-run-a"],
      reason: "holds-open-run",
    });
  });
});

describe("closeDoneCandidateHold — a submission since the run ended", () => {
  it("holds the incident's seat, submitted to 22 minutes before the sweep and eight days after its run ended", () => {
    expect(holdFor({})).toEqual({ endedAtIso: ENDED, latestSubmittedAtIso: SUBMITTED, reason: "worked-past-run-end" });
  });

  it("does not hold with no submission, one before the run ended, or one at the same instant", () => {
    expect(holdFor({ latestSubmittedAtIso: undefined })).toBe(undefined);
    expect(holdFor({ latestSubmittedAtIso: "2026-11-29T04:59:59.999Z" })).toBe(undefined);
    expect(holdFor({ latestSubmittedAtIso: ENDED })).toBe(undefined);
  });

  it("holds one millisecond inside the bound and lets go at it", () => {
    const at = ({ elapsedMs }: { elapsedMs: number }): string =>
      new Date(Date.parse(SUBMITTED) + elapsedMs).toISOString();
    expect(holdFor({ nowIso: at({ elapsedMs: WORKED_PAST_RUN_END_HOLD_MS - 1 }) })).toEqual({
      endedAtIso: ENDED,
      latestSubmittedAtIso: SUBMITTED,
      reason: "worked-past-run-end",
    });
    expect(holdFor({ nowIso: at({ elapsedMs: WORKED_PAST_RUN_END_HOLD_MS }) })).toBe(undefined);
  });

  it("never holds on an instant that does not parse or a submission in the future", () => {
    expect(holdFor({ latestSubmittedAtIso: "not a time" })).toBe(undefined);
    expect(holdFor({ evidence: { endedAtIso: "garbled", kind: "run-closed" } })).toBe(undefined);
    expect(holdFor({ latestSubmittedAtIso: "2026-12-07T02:08:29.001Z" })).toBe(undefined);
  });

  it("never holds a settled ask or a terminal doc on a submission — neither carries when its run ended", () => {
    expect(holdFor({ evidence: { kind: "ask-settled", settlement: "answered" } })).toBe(undefined);
    expect(holdFor({ evidence: { kind: "doc-terminal", status: "done" } })).toBe(undefined);
  });
});
