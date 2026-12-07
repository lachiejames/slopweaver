/**
 * `session close-done`'s pure judgement over app-hosted rows: which rows drift, which are close candidates, which
 * are kept, and how each outcome and the summary read.
 */
import { describe, expect, it } from "vitest";
import type { StandingSessionRuling } from "../../../handover/standingSession.js";
import type { AppLifecycle } from "../../../sessionHarness/appLifecycle.js";
import type { AppSessionSnapshot } from "../../../sessionHarness/appProtocol.js";
import {
  type AppCloseDoneLook,
  type AppCloseDoneOutcome,
  appCloseDoneLookOf,
  appCloseDoneSummary,
  decideAppRow,
  renderAppCloseDoneOutcome,
} from "../../../sessions/appCloseDone.js";
import type { OpenRunsAtWorktree } from "../../../sessions/closeDoneCandidateHold.js";
import type { DoneEvidence } from "../../../sessions/dispatchDoneEvidence.js";
import type { SessionItem } from "../../../sessions/session.js";

const ROW: SessionItem = {
  harness: "app",
  lastEventIso: "2026-12-02T00:00:00.000Z",
  sessionId: "s-1",
  sessionKey: "acme-run",
  slug: "acme-run",
  status: "open",
  workspaceRef: "app:s-1",
};

const DONE: DoneEvidence = { endedAtIso: "2026-12-01T00:00:00.000Z", kind: "run-closed" };
const NOW = "2026-12-02T01:00:00.000Z";
const SEAT_DIR = "/w/.claude/worktrees/acme-run";

/** No other open run anywhere. */
const NONE = (): OpenRunsAtWorktree => ({ kind: "known", slugs: [] });

/** No standing-session ruling on any row. */
const NO_STANDING = (): StandingSessionRuling | undefined => undefined;

/** An unbounded standing-session ruling, as `handover rule --standing-session` records one. */
const STANDING: StandingSessionRuling = {
  anchor: "talk:standing",
  atIso: "2026-12-02T00:40:00.000Z",
  decidedIso: "2026-12-02T00:40:00.000Z",
  kind: "ruling",
  ruling: "keep that session open for me",
  standingSession: {},
};

/** A present look at the seat, never submitted to unless a case says so. */
function present({
  lifecycle,
  latestSubmittedAtIso,
}: {
  lifecycle: Exclude<AppLifecycle, "absent">;
  latestSubmittedAtIso?: string;
}): AppCloseDoneLook {
  return { directory: SEAT_DIR, kind: "present", latestSubmittedAtIso, lifecycle };
}

describe("decideAppRow", () => {
  it("reads an absent session as drift, whatever the run says", () => {
    expect(
      decideAppRow({
        evidenceFor: () => DONE,
        look: { kind: "absent" },
        nowIso: NOW,
        openRunsIn: NONE,
        standingFor: NO_STANDING,
        row: ROW,
      }),
    ).toEqual({ kind: "drift", lifecycle: "absent" });
  });

  it("reads a failed session as drift, whatever the run says", () => {
    expect(
      decideAppRow({
        evidenceFor: () => DONE,
        look: present({ lifecycle: "failed" }),
        nowIso: NOW,
        openRunsIn: NONE,
        standingFor: NO_STANDING,
        row: ROW,
      }),
    ).toEqual({ kind: "drift", lifecycle: "failed" });
  });

  it("makes a done run's idle seat a close candidate carrying its evidence", () => {
    expect(
      decideAppRow({
        evidenceFor: () => DONE,
        look: present({ lifecycle: "idle" }),
        nowIso: NOW,
        openRunsIn: NONE,
        standingFor: NO_STANDING,
        row: ROW,
      }),
    ).toEqual({ evidence: DONE, kind: "candidate" });
  });

  it("keeps a seat whose run is not done as working", () => {
    expect(
      decideAppRow({
        evidenceFor: () => undefined,
        look: present({ lifecycle: "running" }),
        nowIso: NOW,
        openRunsIn: NONE,
        standingFor: NO_STANDING,
        row: ROW,
      }),
    ).toEqual({ kind: "kept", reason: "working" });
  });

  it("keeps a row with no slug, asking no evidence", () => {
    const asked: string[] = [];
    const decision = decideAppRow({
      evidenceFor: ({ slug }) => {
        asked.push(slug);
        return DONE;
      },
      look: present({ lifecycle: "idle" }),
      nowIso: NOW,
      openRunsIn: NONE,
      standingFor: NO_STANDING,
      row: { ...ROW, slug: undefined },
    });
    expect(decision).toEqual({ kind: "kept", reason: "no-slug" });
    expect(asked).toEqual([]);
  });

  it("holds a done seat whose directory another open run names — the row recorded no cwd, so the app's is asked", () => {
    const asked: string[] = [];
    const decision = decideAppRow({
      evidenceFor: () => DONE,
      look: present({ lifecycle: "idle" }),
      nowIso: NOW,
      openRunsIn: ({ worktree }) => {
        asked.push(worktree);
        return { kind: "known", slugs: ["acme-other"] };
      },
      row: ROW,
      standingFor: NO_STANDING,
    });
    expect(decision).toEqual({ hold: { heldSlugs: ["acme-other"], reason: "holds-open-run" }, kind: "candidate-held" });
    expect(asked).toEqual([SEAT_DIR]);
  });

  it("holds a done seat submitted to since its run ended, and frees it once the bound has passed", () => {
    const submitted = "2026-12-02T00:30:00.000Z";
    const decide = ({ nowIso }: { nowIso: string }): ReturnType<typeof decideAppRow> =>
      decideAppRow({
        evidenceFor: () => DONE,
        look: present({ latestSubmittedAtIso: submitted, lifecycle: "idle" }),
        nowIso,
        openRunsIn: NONE,
        standingFor: NO_STANDING,
        row: ROW,
      });
    expect(decide({ nowIso: NOW })).toEqual({
      hold: { endedAtIso: DONE.endedAtIso, latestSubmittedAtIso: submitted, reason: "worked-past-run-end" },
      kind: "candidate-held",
    });
    expect(decide({ nowIso: "2026-12-02T02:30:00.000Z" })).toEqual({ evidence: DONE, kind: "candidate" });
  });

  it("keeps a done, idle seat whose row carries the owner's standing-session ruling, asking no evidence", () => {
    const asked: string[] = [];
    const decision = decideAppRow({
      evidenceFor: ({ slug }) => {
        asked.push(slug);
        return DONE;
      },
      look: present({ lifecycle: "idle" }),
      nowIso: NOW,
      openRunsIn: NONE,
      row: ROW,
      standingFor: () => STANDING,
    });
    expect(decision).toEqual({ kind: "kept", reason: "standing-session" });
    expect(asked).toEqual([]);
  });

  it("closes a done seat once its standing ruling's bound has passed", () => {
    const decision = decideAppRow({
      evidenceFor: () => DONE,
      look: present({ lifecycle: "idle" }),
      nowIso: NOW,
      openRunsIn: NONE,
      row: ROW,
      standingFor: () => ({ ...STANDING, standingSession: { untilIso: NOW } }),
    });
    expect(decision).toEqual({ evidence: DONE, kind: "candidate" });
  });
});

describe("appCloseDoneLookOf", () => {
  it("keeps the snapshot's directory and last submission beside its lifecycle, and reads a missing one absent", () => {
    const snapshots: readonly AppSessionSnapshot[] = [
      {
        directory: SEAT_DIR,
        handle: "app:s-1",
        lastSubmittedAtIso: "2026-12-02T00:30:00.000Z",
        ledgerKey: "acme-run",
        openedAtIso: "2026-12-01T00:00:00.000Z",
        sessionId: "s-1",
        state: "stopping",
        title: "acme run",
        vendor: "claude",
      },
    ];
    expect(appCloseDoneLookOf({ sessionId: "s-1", snapshots })).toEqual({
      directory: SEAT_DIR,
      kind: "present",
      latestSubmittedAtIso: "2026-12-02T00:30:00.000Z",
      lifecycle: "running",
    });
    expect(appCloseDoneLookOf({ sessionId: "s-2", snapshots })).toEqual({ kind: "absent" });
  });
});

describe("renderAppCloseDoneOutcome", () => {
  it.each<{ outcome: AppCloseDoneOutcome; dryRun: boolean; line: string | undefined }>([
    {
      dryRun: false,
      line: "closed app:s-1 acme-run — run done, idle on two looks",
      outcome: { handle: "app:s-1", kind: "closed", row: ROW },
    },
    {
      dryRun: true,
      line: "would close app:s-1 acme-run — run done, idle on two looks",
      outcome: { handle: "app:s-1", kind: "closed", row: ROW },
    },
    {
      dryRun: false,
      line: "held app:s-1 acme-run — run done, but app:s-1 read idle then running",
      outcome: { detail: "app:s-1 read idle then running", handle: "app:s-1", kind: "held", row: ROW },
    },
    {
      dryRun: false,
      line: "FAILED to close app:s-1 acme-run — socket gone",
      outcome: { handle: "app:s-1", kind: "close-failed", reason: "socket gone", row: ROW },
    },
    {
      dryRun: false,
      line: "closed ledger row app:s-1 acme-run — the app reads the session absent",
      outcome: { handle: "app:s-1", kind: "drift-closed", lifecycle: "absent", row: ROW },
    },
    { dryRun: false, line: undefined, outcome: { kind: "kept", reason: "working", row: ROW } },
    {
      dryRun: false,
      line: "kept app row acme-run — run done, but holds-open-run: its worktree still holds acme-other",
      outcome: { hold: { heldSlugs: ["acme-other"], reason: "holds-open-run" }, kind: "candidate-held", row: ROW },
    },
    {
      dryRun: false,
      line: "kept app row acme-run — unreadable: no socket",
      outcome: { detail: "no socket", kind: "kept", reason: "unreadable", row: ROW },
    },
    {
      dryRun: false,
      line: "kept app row acme-key — no-slug",
      outcome: { kind: "kept", reason: "no-slug", row: { ...ROW, sessionKey: "acme-key", slug: undefined } },
    },
  ])("renders $outcome.kind (dry run $dryRun)", ({ outcome, dryRun, line }) => {
    expect(renderAppCloseDoneOutcome({ dryRun, outcome })).toBe(line);
  });
});

describe("appCloseDoneSummary", () => {
  it("is absent when the sweep met no app row", () => {
    expect(appCloseDoneSummary({ dryRun: false, outcomes: [] })).toBe(undefined);
  });

  it("counts each kind and names a failure only when there is one", () => {
    const outcomes: readonly AppCloseDoneOutcome[] = [
      { handle: "app:s-1", kind: "closed", row: ROW },
      { handle: "app:s-2", kind: "drift-closed", lifecycle: "failed", row: ROW },
      { detail: "busy", handle: "app:s-3", kind: "held", row: ROW },
      { kind: "kept", reason: "working", row: ROW },
    ];
    expect(appCloseDoneSummary({ dryRun: false, outcomes })).toBe(
      "app: closed 1 done app session(s), 1 ended app row(s), held 1, kept 1",
    );
    const held: AppCloseDoneOutcome = {
      hold: { heldSlugs: ["acme-other"], reason: "holds-open-run" },
      kind: "candidate-held",
      row: ROW,
    };
    expect(appCloseDoneSummary({ dryRun: false, outcomes: [...outcomes, held] })).toBe(
      "app: closed 1 done app session(s), 1 ended app row(s), held 1, kept 2",
    );
    expect(
      appCloseDoneSummary({
        dryRun: true,
        outcomes: [...outcomes, { handle: "app:s-4", kind: "close-failed", reason: "gone", row: ROW }],
      }),
    ).toBe("app: would close 1 done app session(s), 1 ended app row(s), held 1, kept 1, 1 FAILED");
  });
});
