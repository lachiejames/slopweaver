/**
 * `session close-done`'s app pass over a real ledger in a throwaway home: an ended session's row is closed and
 * nothing else touched, a done run's seat is closed only on two idle looks and through the (fake) guarded close, and
 * every hold reaches the ledger as no write.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AppCloseDoneDeps, sweepAppRows } from "../../../../../cli/commands/session/closeDoneApp.js";
import { err, ok, type Result } from "../../../../../lib/result.js";
import type { AppLifecycle } from "../../../../../sessionHarness/appLifecycle.js";
import { type SessionHarnessError, SessionHarnessErrors } from "../../../../../sessionHarness/errors.js";
import type { HarnessCloseOutcome } from "../../../../../sessionHarness/sessionHarness.js";
import type { AppCloseDoneLook, AppCloseDoneOutcome } from "../../../../../sessions/appCloseDone.js";
import type { DoneEvidence } from "../../../../../sessions/dispatchDoneEvidence.js";
import { foldSessions, parseSessionLog, type SessionItem } from "../../../../../sessions/session.js";
import { appendSessionEvent, readSessionLogText } from "../../../../../sessions/sessionStore.js";
import { noOpenRuns } from "../../../sessions/closeDonePlanFixtures.js";

const NOW = "2026-12-02T03:00:00.000Z";
const DONE: DoneEvidence = { endedAtIso: "2026-12-02T02:00:00.000Z", kind: "run-closed" };

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "app-close-done-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Seed one spawned row, as the recording harness writes one: an app row when it carries a session id.
 *
 * @param recordedRef a ref the row records in place of the one its session id names, for a torn row
 */
function seed({
  slug,
  sessionId,
  harness,
  recordedRef,
}: {
  slug: string;
  sessionId?: string;
  harness: "app" | "cmux";
  recordedRef?: string;
}): void {
  let ref = sessionId === undefined ? "workspace:3" : `app:${sessionId}`;
  if (recordedRef !== undefined) {
    ref = recordedRef;
  }
  appendSessionEvent({
    event: {
      branch: slug,
      cwd: `/wt/${slug}`,
      harness,
      kind: "spawned",
      ...(sessionId === undefined ? {} : { sessionId }),
      sessionKey: slug,
      slug,
      surfaceRef: ref,
      tsIso: "2026-12-02T01:00:00.000Z",
      workspaceRef: ref,
    },
    home,
  });
}

/** Seed one app-hosted row. */
function seedAppRow({ slug, sessionId }: { slug: string; sessionId: string }): void {
  seed({ harness: "app", sessionId, slug });
}

/** The folded ledger. */
function rows(): readonly SessionItem[] {
  return foldSessions({ events: parseSessionLog({ text: readSessionLogText({ home }) }).events });
}

/** The open session keys, sorted, since the fold does not keep append order. */
function openKeys(): readonly string[] {
  return rows()
    .filter((row) => row.status === "open")
    .map((row) => row.sessionKey)
    .toSorted();
}

/** Each outcome as `<key> <kind>[ <keep reason>]`, sorted. */
function namedOutcomes({ outcomes }: { outcomes: readonly AppCloseDoneOutcome[] }): readonly string[] {
  return outcomes
    .map((outcome) => {
      const reason = outcome.kind === "kept" ? ` ${outcome.reason}` : "";
      return `${outcome.row.sessionKey} ${outcome.kind}${reason}`;
    })
    .toSorted();
}

/** A look reading one lifecycle, in the session's own directory, submitted to when `latestSubmittedAtIso` says. */
function lookAt({
  lifecycle,
  latestSubmittedAtIso,
}: {
  lifecycle: AppLifecycle;
  latestSubmittedAtIso?: string;
}): AppCloseDoneLook {
  if (lifecycle === "absent") {
    return { kind: "absent" };
  }
  return { directory: "/wt/app-dir", kind: "present", latestSubmittedAtIso, lifecycle };
}

/**
 * A fake app whose looks at each session answer that session's list in order, recording every look, pause and close.
 * Keyed by session id, because the ledger fold does not keep append order. A bare lifecycle is a look never submitted to.
 */
function fakeApp({
  looks,
  close = ok({ forced: false, kind: "closed" }),
}: {
  looks: Readonly<Record<string, readonly Result<AppLifecycle | AppCloseDoneLook, SessionHarnessError>[]>>;
  close?: Result<HarnessCloseOutcome, SessionHarnessError>;
}): { deps: AppCloseDoneDeps; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      close: async ({ handle }) => {
        calls.push(`close ${handle}`);
        return close;
      },
      look: async ({ sessionId }) => {
        calls.push(`look ${sessionId}`);
        const index = calls.filter((call) => call === `look ${sessionId}`).length - 1;
        return looks[sessionId]![index]!.map((look) => (typeof look === "string" ? lookAt({ lifecycle: look }) : look));
      },
      pause: async () => {
        calls.push("pause");
      },
    },
  };
}

describe("sweepAppRows", () => {
  it("closes only the ledger row of a session the app reads absent", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-gone" });
    const app = fakeApp({ looks: { "s-1": [ok("absent")] } });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => undefined,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["drift-closed"]);
    expect(app.calls).toEqual(["look s-1"]);
    expect(openKeys()).toEqual([]);
  });

  it("closes a done run's seat after two idle looks, through the close, then its row", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-done" });
    const app = fakeApp({ looks: { "s-1": [ok("idle"), ok("idle"), ok("idle")] } });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["closed"]);
    expect(app.calls).toEqual(["look s-1", "look s-1", "pause", "look s-1", "close app:s-1"]);
    expect(openKeys()).toEqual([]);
  });

  it("keeps a done run's seat the owner submitted to since, taking no second look and closing nothing", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-done" });
    const submitted = "2026-12-02T02:40:00.000Z";
    const app = fakeApp({ looks: { "s-1": [ok(lookAt({ latestSubmittedAtIso: submitted, lifecycle: "idle" }))] } });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(outcomes).toEqual([
      {
        hold: { endedAtIso: DONE.endedAtIso, latestSubmittedAtIso: submitted, reason: "worked-past-run-end" },
        kind: "candidate-held",
        row: rows()[0],
      },
    ]);
    expect(app.calls).toEqual(["look s-1"]);
    expect(openKeys()).toEqual(["acme-done"]);
  });

  it("keeps a done run's seat whose recorded cwd another open run names", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-done" });
    const asked: string[] = [];
    const app = fakeApp({ looks: { "s-1": [ok("idle")] } });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: ({ worktree }) => {
        asked.push(worktree);
        return { kind: "known", slugs: ["acme-other"] };
      },
      rows: rows(),
      standingFor: () => undefined,
    });
    expect(namedOutcomes({ outcomes })).toEqual(["acme-done candidate-held"]);
    expect(asked).toEqual(["/wt/acme-done"]);
    expect(app.calls).toEqual(["look s-1"]);
  });

  it("closes the session it looked at, never another session a torn row's ref names", async () => {
    seed({ harness: "app", recordedRef: "app:s-other", sessionId: "s-1", slug: "acme-done" });
    const app = fakeApp({ looks: { "s-1": [ok("idle"), ok("idle"), ok("idle")] } });
    await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(app.calls).toEqual(["look s-1", "look s-1", "pause", "look s-1", "close app:s-1"]);
  });

  it("holds a done run's seat that reads running on the second look, writing nothing", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-done" });
    const app = fakeApp({ looks: { "s-1": [ok("idle"), ok("idle"), ok("running")] } });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(outcomes).toEqual([
      {
        detail: "app:s-1 read idle then running, and only a session idle on two looks is closed",
        handle: "app:s-1",
        kind: "held",
        row: rows()[0],
      },
    ]);
    expect(app.calls).toEqual(["look s-1", "look s-1", "pause", "look s-1"]);
    expect(openKeys()).toEqual(["acme-done"]);
  });

  it("carries the guarded close's hold through, writing nothing", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-done" });
    const app = fakeApp({
      close: ok({
        detail: "acme#7 is open and nothing wakes on its checks",
        kind: "held",
        reason: "open-pull-request",
      }),
      looks: { "s-1": [ok("idle"), ok("idle"), ok("idle")] },
    });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(outcomes.map((outcome) => [outcome.kind, "detail" in outcome ? outcome.detail : ""])).toEqual([
      ["held", "acme#7 is open and nothing wakes on its checks"],
    ]);
    expect(openKeys()).toEqual(["acme-done"]);
  });

  it("reports a failed close and keeps the row open", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-done" });
    const app = fakeApp({
      close: err(
        SessionHarnessErrors.unavailable({
          causeCode: "ENOENT",
          message: "the app socket is gone",
          operation: "close",
        }),
      ),
      looks: { "s-1": [ok("idle"), ok("idle"), ok("idle")] },
    });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["close-failed"]);
    expect(openKeys()).toEqual(["acme-done"]);
  });

  it("on a dry run reports both acts and writes and closes nothing", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-gone" });
    seedAppRow({ sessionId: "s-2", slug: "acme-done" });
    const app = fakeApp({ looks: { "s-1": [ok("failed")], "s-2": [ok("idle"), ok("idle"), ok("idle")] } });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: true,
      evidenceFor: () => DONE,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(namedOutcomes({ outcomes })).toEqual(["acme-done closed", "acme-gone drift-closed"]);
    expect(app.calls.filter((call) => call.startsWith("close"))).toEqual([]);
    expect(openKeys()).toEqual(["acme-done", "acme-gone"]);
  });

  it("keeps an unreadable row, a working seat and a row with no session id, and skips every cmux row", async () => {
    seedAppRow({ sessionId: "s-1", slug: "acme-unread" });
    seedAppRow({ sessionId: "s-2", slug: "acme-working" });
    seed({ harness: "app", slug: "acme-noid" });
    seed({ harness: "cmux", slug: "acme-cmux" });
    const app = fakeApp({
      looks: {
        "s-1": [
          err(SessionHarnessErrors.unavailable({ causeCode: "ENOENT", message: "no socket", operation: "list" })),
        ],
        "s-2": [ok("running")],
      },
    });
    const outcomes = await sweepAppRows({
      deps: app.deps,
      dryRun: false,
      evidenceFor: () => undefined,
      home,
      nowIso: NOW,
      openRunsIn: noOpenRuns,
      standingFor: () => undefined,
      rows: rows(),
    });
    expect(namedOutcomes({ outcomes })).toEqual([
      "acme-noid kept no-session-id",
      "acme-unread kept unreadable",
      "acme-working kept working",
    ]);
    expect(app.calls.toSorted()).toEqual(["look s-1", "look s-2"]);
    expect(openKeys()).toEqual(["acme-cmux", "acme-noid", "acme-unread", "acme-working"]);
  });
});
