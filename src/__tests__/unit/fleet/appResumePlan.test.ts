/**
 * The pure half of resuming the seats the desktop app hosts: which open app rows are workers, when the pin's app arm
 * is a chair the pass may resume, what each lifecycle the app reports leads to, and the exact `cmux spawn` argv.
 */
import { describe, expect, it } from "vitest";

import {
  type AppResumeDocLookup,
  type AppResumeDocRead,
  appChairDecision,
  appResumeArgv,
  appResumeSpawnArgv,
  appSeatAction,
  appWorkerTargets,
  planAppResume,
} from "../../../fleet/appResumePlan.js";
import { decodeFleetJournalEvent } from "../../../fleet/journal.js";
import type { FleetAppResumeTarget } from "../../../fleet/resumePlan.js";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";

const HOME = "/home/acme";
const CHAIR_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const WORKER_ID = "6a1d3b2f-8e4c-4d9f-8b7a-2c3d4e5f6a71";
const SESSION = { host: "claude-code", id: "00000000-0000-4000-8000-00000000dead" } as const;
const PINNED_AT = "2026-10-04T05:00:00.000Z";

/** One ledger row, keyed by its slug as `cmux spawn --harness app` writes it. */
function appRow({
  slug,
  sessionId,
  harness = "app",
  status = "open",
}: {
  slug: string;
  sessionId: string | undefined;
  harness?: string;
  status?: "open" | "closed";
}): SessionItem {
  return {
    bootModel: { kind: "pinned", model: "opus" },
    harness,
    lastEventIso: PINNED_AT,
    sessionId,
    sessionKey: slug,
    slug,
    status,
  };
}

/** A board over a fixed map: a slug it does not name has no doc. */
function boardOf({ docs }: { docs: ReadonlyMap<string, AppResumeDocRead> }): AppResumeDocLookup {
  return ({ slug }) => {
    const read = docs.get(slug);
    if (read === undefined) {
      return { kind: "none" };
    }
    return read;
  };
}

const WORKER_DOC: AppResumeDocRead = { kind: "doc", priority: "p1", supervisor: false };
const CHAIR_DOC: AppResumeDocRead = { kind: "doc", priority: "p0", supervisor: true };

const APP_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: { appSessionId: CHAIR_ID, pinnedAtIso: PINNED_AT, session: SESSION },
};
const CMUX_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: { pinnedAtIso: PINNED_AT, session: SESSION, workspaceId: "chair-id", workspaceRef: "workspace:chair-id" },
};

const WORKER_TARGET: FleetAppResumeTarget = {
  kind: "app",
  model: "opus",
  priority: "p1",
  role: "worker",
  sessionId: WORKER_ID,
  slug: "ABC-1",
  title: "ABC-1",
};

/** The refusal an unmatched chair decision carries. */
function unmatched({ why }: { why: string }): ReturnType<typeof appChairDecision> {
  return {
    kind: "unmatched",
    refusal: {
      code: "APP_CHAIR_UNMATCHED",
      message: `the supervisor pin names app:${CHAIR_ID}, and ${why}, so it was left alone`,
    },
  };
}

describe("appWorkerTargets", () => {
  it("makes one worker per open app slug on the session the spawn would continue, with its doc's priority", () => {
    const plan = appWorkerTargets({
      docOf: boardOf({ docs: new Map([["ABC-1", WORKER_DOC]]) }),
      rows: [appRow({ sessionId: WORKER_ID, slug: "ABC-1" })],
    });
    expect(plan).toEqual({ passedOver: [], targets: [WORKER_TARGET] });
  });

  it("passes over, by name, a row with no session id and one whose doc is gone or unreadable", () => {
    const plan = appWorkerTargets({
      docOf: boardOf({ docs: new Map([["acme-broken", { kind: "unreadable", why: "bad yaml" }]]) }),
      rows: [
        appRow({ sessionId: undefined, slug: "acme-no-id" }),
        appRow({ sessionId: WORKER_ID, slug: "acme-gone" }),
        appRow({ sessionId: CHAIR_ID, slug: "acme-broken" }),
      ],
    });
    expect(plan.targets).toEqual([]);
    expect(plan.passedOver.map((passed) => passed.slug)).toEqual(["acme-no-id", "acme-gone", "acme-broken"]);
    expect(plan.passedOver[2]!.why).toBe("its board doc would not read (bad yaml)");
  });

  it("never makes a worker of a closed row, a cmux row, or a row on a supervisor doc", () => {
    const plan = appWorkerTargets({
      docOf: boardOf({
        docs: new Map([
          ["acme-chair", CHAIR_DOC],
          ["acme-closed", WORKER_DOC],
          ["acme-cmux", WORKER_DOC],
        ]),
      }),
      rows: [
        appRow({ sessionId: WORKER_ID, slug: "acme-closed", status: "closed" }),
        appRow({ harness: "cmux", sessionId: WORKER_ID, slug: "acme-cmux" }),
        appRow({ sessionId: CHAIR_ID, slug: "acme-chair" }),
      ],
    });
    expect(plan).toEqual({ passedOver: [], targets: [] });
  });
});

describe("appChairDecision", () => {
  const docOf = boardOf({
    docs: new Map([
      ["acme-chair", CHAIR_DOC],
      ["acme-worker", WORKER_DOC],
    ]),
  });

  it("is the chair's target when the app pin and exactly one open app row on a supervisor doc agree", () => {
    const decision = appChairDecision({
      docOf,
      pin: APP_PIN,
      rows: [appRow({ sessionId: CHAIR_ID, slug: "acme-chair" })],
    });
    expect(decision).toEqual({
      kind: "target",
      target: {
        kind: "app",
        model: "opus",
        priority: "p0",
        role: "supervisor",
        sessionId: CHAIR_ID,
        slug: "acme-chair",
        title: "acme-chair",
      },
    });
  });

  it("never makes a cmux pin an app chair, even with an app row on a supervisor doc in the ledger", () => {
    const decision = appChairDecision({
      docOf,
      pin: CMUX_PIN,
      rows: [appRow({ sessionId: CHAIR_ID, slug: "acme-chair" })],
    });
    expect(decision).toEqual({ kind: "not-app" });
  });

  it("never makes a missing or unreadable pin an app chair", () => {
    const rows = [appRow({ sessionId: CHAIR_ID, slug: "acme-chair" })];
    expect(appChairDecision({ docOf, pin: { kind: "absent" }, rows })).toEqual({ kind: "not-app" });
    const unreadable: SupervisorPinDisposition = { kind: "unreadable", named: [], why: "not JSON" };
    expect(appChairDecision({ docOf, pin: unreadable, rows })).toEqual({ kind: "not-app" });
  });

  it("refuses when no open row carries the pin's session", () => {
    expect(appChairDecision({ docOf, pin: APP_PIN, rows: [] })).toEqual(
      unmatched({ why: "0 open ledger rows carry its id" }),
    );
  });

  it("refuses when two open rows carry the pin's session", () => {
    const rows = [
      appRow({ sessionId: CHAIR_ID, slug: "acme-chair" }),
      appRow({ sessionId: CHAIR_ID, slug: "acme-worker" }),
    ];
    expect(appChairDecision({ docOf, pin: APP_PIN, rows })).toEqual(
      unmatched({ why: "2 open ledger rows carry its id" }),
    );
  });

  it("refuses when the one row carrying the pin's session sits on a worker doc", () => {
    const rows = [appRow({ sessionId: CHAIR_ID, slug: "acme-worker" })];
    expect(appChairDecision({ docOf, pin: APP_PIN, rows })).toEqual(
      unmatched({ why: "its doc acme-worker does not declare `role: supervisor`" }),
    );
  });

  it("refuses when the one row carrying the pin's session was not recorded by the app", () => {
    const rows = [appRow({ harness: "cmux", sessionId: CHAIR_ID, slug: "acme-chair" })];
    expect(appChairDecision({ docOf, pin: APP_PIN, rows })).toEqual(
      unmatched({ why: "the one open ledger row carrying its id was not recorded by the app" }),
    );
  });
});

describe("planAppResume", () => {
  it("touches no app seat when the ledger would not read, and says so once", () => {
    const plan = planAppResume({
      docOf: boardOf({ docs: new Map() }),
      ledger: err(["the session ledger did not read (EACCES)"]),
      pin: APP_PIN,
    });
    expect(plan).toEqual({
      kind: "unreadable",
      refusal: {
        code: "APP_SEAT_UNREADABLE",
        message: "the session ledger did not read (EACCES), so no seat the desktop app hosts was looked at",
      },
    });
  });

  it("plans the chair and the workers off one read", () => {
    const plan = planAppResume({
      docOf: boardOf({
        docs: new Map([
          ["ABC-1", WORKER_DOC],
          ["acme-chair", CHAIR_DOC],
        ]),
      }),
      ledger: ok([
        appRow({ sessionId: WORKER_ID, slug: "ABC-1" }),
        appRow({ sessionId: CHAIR_ID, slug: "acme-chair" }),
      ]),
      pin: APP_PIN,
    });
    expect(plan).toMatchObject({
      chair: { kind: "target", target: { role: "supervisor", sessionId: CHAIR_ID } },
      kind: "planned",
      workers: { passedOver: [], targets: [WORKER_TARGET] },
    });
  });
});

describe("appSeatAction", () => {
  it("leaves a starting, idle or running seat alone", () => {
    expect(appSeatAction({ look: ok("starting") })).toEqual({ kind: "leave", lifecycle: "starting" });
    expect(appSeatAction({ look: ok("idle") })).toEqual({ kind: "leave", lifecycle: "idle" });
    expect(appSeatAction({ look: ok("running") })).toEqual({ kind: "leave", lifecycle: "running" });
  });

  it("resumes a failed or absent seat", () => {
    expect(appSeatAction({ look: ok("failed") })).toEqual({ kind: "resume", lifecycle: "failed" });
    expect(appSeatAction({ look: ok("absent") })).toEqual({ kind: "resume", lifecycle: "absent" });
  });

  it("holds a seat the app would not answer for", () => {
    expect(appSeatAction({ look: err({ message: "the app socket refused" }) })).toEqual({
      kind: "hold",
      why: "the app socket refused",
    });
  });
});

describe("appResumeSpawnArgv", () => {
  it("names --harness app explicitly, on the row's own model and the pass's home", () => {
    expect(unwrap(appResumeSpawnArgv({ env: {}, home: HOME, target: WORKER_TARGET }))).toEqual([
      "cmux",
      "spawn",
      "ABC-1",
      "--driver",
      "claude",
      "--model",
      "opus",
      "--home",
      HOME,
      "--harness",
      "app",
    ]);
    const argv = appResumeArgv({ driver: "claude", home: HOME, model: "sonnet", slug: "ABC-1" });
    expect(argv.slice(-2)).toEqual(["--harness", "app"]);
  });

  it("names --driver codex for a row that booted the Codex pin, never leaving the host to the register's default", () => {
    const target = { ...WORKER_TARGET, model: "gpt-5.6-sol" };
    expect(unwrap(appResumeSpawnArgv({ env: {}, home: HOME, target })).slice(3, 7)).toEqual([
      "--driver",
      "codex",
      "--model",
      "gpt-5.6-sol",
    ]);
  });

  it("refuses NO_MODEL rather than guess a model a row never pinned", () => {
    const target = { ...WORKER_TARGET, model: undefined };
    expect(unwrapErr(appResumeSpawnArgv({ env: {}, home: HOME, target }))).toEqual({
      code: "NO_MODEL",
      message: `app:${WORKER_ID} (ABC-1): its ledger row records no pinned model, and recovery never guesses one`,
    });
  });

  it("refuses MODEL_REFUSED by the spawn's own gate on a Fable row, and passes it with the owner's override set", () => {
    const target = { ...WORKER_TARGET, model: "fable" };
    expect(unwrapErr(appResumeSpawnArgv({ env: {}, home: HOME, target })).code).toBe("MODEL_REFUSED");
    const passed = unwrap(appResumeSpawnArgv({ env: { ALLOW_FABLE_OVERRIDE: "1" }, home: HOME, target }));
    expect(passed.slice(3, 7)).toEqual(["--driver", "claude", "--model", "fable"]);
  });
});

describe("the app-seat journal line", () => {
  it("decodes with its app session and slug, never a workspace ref", () => {
    const line = {
      appSessionId: WORKER_ID,
      atIso: PINNED_AT,
      attemptId: "att-1",
      kind: "app-seat",
      phase: "refused",
      refusal: { code: "APP_RESUME_FAILED", message: "exit 1" },
      role: "worker",
      schemaVersion: 1,
      slug: "ABC-1",
    };
    expect(decodeFleetJournalEvent({ value: line })).toEqual(line);
  });

  it("decodes a retired CHAIR_IN_APP refusal as UNKNOWN, keeping the code it carried", () => {
    const event = decodeFleetJournalEvent({
      value: {
        atIso: PINNED_AT,
        attemptId: "att-1",
        kind: "seat",
        phase: "refused",
        refusal: { code: "CHAIR_IN_APP", message: "old" },
        role: "supervisor",
        schemaVersion: 1,
        workspaceRef: "supervisor",
      },
    });
    expect(event).toMatchObject({ refusal: { code: "UNKNOWN", originalCode: "CHAIR_IN_APP" } });
  });
});
