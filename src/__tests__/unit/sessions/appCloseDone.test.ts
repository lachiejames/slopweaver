/**
 * `session close-done`'s pure judgement over app-hosted rows: which rows drift, which are close candidates, which
 * are kept, and how each outcome and the summary read.
 */
import { describe, expect, it } from "vitest";
import type { AppLifecycle } from "../../../sessionHarness/appLifecycle.js";
import {
  type AppCloseDoneOutcome,
  appCloseDoneSummary,
  decideAppRow,
  renderAppCloseDoneOutcome,
} from "../../../sessions/appCloseDone.js";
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

const DONE: DoneEvidence = { kind: "run-closed" };

describe("decideAppRow", () => {
  it.each<{ lifecycle: AppLifecycle & ("absent" | "failed") }>([{ lifecycle: "absent" }, { lifecycle: "failed" }])(
    "reads a $lifecycle session as drift, whatever the run says",
    ({ lifecycle }) => {
      expect(decideAppRow({ evidenceFor: () => DONE, lifecycle, row: ROW })).toEqual({ kind: "drift", lifecycle });
    },
  );

  it("makes a done run's idle seat a close candidate carrying its evidence", () => {
    expect(decideAppRow({ evidenceFor: () => DONE, lifecycle: "idle", row: ROW })).toEqual({
      evidence: DONE,
      kind: "candidate",
    });
  });

  it("keeps a seat whose run is not done as working", () => {
    expect(decideAppRow({ evidenceFor: () => undefined, lifecycle: "running", row: ROW })).toEqual({
      kind: "kept",
      reason: "working",
    });
  });

  it("keeps a row with no slug, asking no evidence", () => {
    const asked: string[] = [];
    const decision = decideAppRow({
      evidenceFor: ({ slug }) => {
        asked.push(slug);
        return DONE;
      },
      lifecycle: "idle",
      row: { ...ROW, slug: undefined },
    });
    expect(decision).toEqual({ kind: "kept", reason: "no-slug" });
    expect(asked).toEqual([]);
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
    expect(
      appCloseDoneSummary({
        dryRun: true,
        outcomes: [...outcomes, { handle: "app:s-4", kind: "close-failed", reason: "gone", row: ROW }],
      }),
    ).toBe("app: would close 1 done app session(s), 1 ended app row(s), held 1, kept 1, 1 FAILED");
  });
});
