/**
 * Why the store listener is down, as the page may show it, and how soon it tries again: a fixed sentence per code
 * whatever the error carried, a store lacking its triggers named with the count and the command, and every code put in
 * exactly one retry class. The broker's schedule is the same pure question asked of a backoff. No store, no clock.
 */
import { describe, expect, it } from "vitest";

import { BACKOFF_FIRST_MS, STORE_SLOW_RECHECK_MS, storeRetrySchedule } from "../../lib/liveChangesBroker";
import { StoreQueueSelectionErrors } from "../../lib/storeQueueCore";
import {
  isPublicStoreListenerFailure,
  isStoreListenerFailureCode,
  publicStoreListenerFailure,
  STORE_LISTENER_FAILURE_CODES,
  type StoreListenerFailure,
  StoreSecretErrors,
  storeRetryClassOf,
} from "../../lib/storeQueueFailure";
import { StoreQueueWatchErrors } from "../../lib/storeQueueWatch";

/** A driver error naming a host and carrying a connection string, as the page must never see. */
const HOSTILE = new Error(
  "connect ECONNREFUSED db.example.internal:5432 postgres://acme:FIXTURE-PASSWORD@db.example.internal/acme",
);

describe("publicStoreListenerFailure", () => {
  it("names how many triggers are missing and the command that installs them, never their names", () => {
    expect(
      publicStoreListenerFailure({
        error: StoreQueueWatchErrors.triggersMissing({ missing: ["trg_a_queue_change", "trg_b_queue_change"] }),
      }),
    ).toEqual({
      code: "TRIGGERS_MISSING",
      message: "the store lacks 2 notify trigger(s); run `slopweaver store push`",
    });
  });

  it("says a fixed sentence for every failure whose error carries a driver's or a filesystem's words", () => {
    expect(
      [
        StoreQueueWatchErrors.heartbeatFailed({ cause: HOSTILE }),
        StoreQueueWatchErrors.listenFailed({ cause: HOSTILE }),
        StoreQueueWatchErrors.triggerReadFailed({ cause: HOSTILE }),
        StoreSecretErrors.unreadable({ cause: HOSTILE }),
      ].map((error) => publicStoreListenerFailure({ error })),
    ).toEqual([
      { code: "HEARTBEAT_FAILED", message: "the store stopped answering" },
      { code: "LISTEN_FAILED", message: "the store's LISTEN could not open" },
      { code: "TRIGGER_READ_FAILED", message: "the store's triggers could not be read" },
      { code: "STORE_SECRET_UNREADABLE", message: "the store secret could not be read" },
    ]);
  });

  it("carries the hostile text in the error it was given, so the fixed sentence is what removed it", () => {
    expect(StoreQueueWatchErrors.heartbeatFailed({ cause: HOSTILE }).message).toContain("db.example.internal");
  });

  it("says a fixed sentence when no store, or a store off this machine, is selected", () => {
    expect(publicStoreListenerFailure({ error: StoreQueueSelectionErrors.urlMissing() })).toEqual({
      code: "STORE_URL_MISSING",
      message: "no store is selected",
    });
    expect(publicStoreListenerFailure({ error: StoreQueueSelectionErrors.remote() })).toEqual({
      code: "STORE_URL_REMOTE",
      message: "the selected store is not on this machine",
    });
  });
});

describe("isPublicStoreListenerFailure", () => {
  it("accepts every sentence publicStoreListenerFailure says, and only that sentence for its code", () => {
    const said = [
      StoreQueueWatchErrors.triggersMissing({ missing: ["trg_a_queue_change"] }),
      StoreQueueWatchErrors.heartbeatFailed({ cause: HOSTILE }),
      StoreQueueWatchErrors.listenFailed({ cause: HOSTILE }),
      StoreQueueWatchErrors.triggerReadFailed({ cause: HOSTILE }),
      StoreSecretErrors.unreadable({ cause: HOSTILE }),
      StoreQueueSelectionErrors.urlMissing(),
      StoreQueueSelectionErrors.remote(),
    ].map((error) => publicStoreListenerFailure({ error }));
    expect(said.map((failure) => isPublicStoreListenerFailure(failure))).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("refuses a driver's words, another code's sentence, and a count that is not a plain decimal", () => {
    const offWire: readonly StoreListenerFailure[] = [
      { code: "LISTEN_FAILED", message: HOSTILE.message },
      { code: "LISTEN_FAILED", message: "the store stopped answering" },
      { code: "TRIGGERS_MISSING", message: "the store lacks 021 notify trigger(s); run `slopweaver store push`" },
      { code: "TRIGGERS_MISSING", message: "the store lacks 2 notify trigger(s); run `slopweaver store push` now" },
      { code: "TRIGGERS_MISSING", message: "the store lacks db.example.internal notify trigger(s)" },
    ];
    expect(offWire.map((failure) => isPublicStoreListenerFailure(failure))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("storeRetryClassOf", () => {
  it("re-checks slowly only what a command or a fixed file must change, and backs off on the rest", () => {
    expect(STORE_LISTENER_FAILURE_CODES.length).toBeGreaterThan(0);
    expect(STORE_LISTENER_FAILURE_CODES.map((code) => [code, storeRetryClassOf({ code })])).toEqual([
      ["STORE_URL_MISSING", "slow-recheck"],
      ["STORE_URL_REMOTE", "slow-recheck"],
      ["STORE_SECRET_UNREADABLE", "slow-recheck"],
      ["TRIGGER_READ_FAILED", "backoff"],
      ["TRIGGERS_MISSING", "slow-recheck"],
      ["LISTEN_FAILED", "backoff"],
      ["HEARTBEAT_FAILED", "backoff"],
    ]);
  });
});

describe("isStoreListenerFailureCode", () => {
  it("accepts a declared code and refuses anything else", () => {
    expect(isStoreListenerFailureCode("TRIGGERS_MISSING")).toBe(true);
    expect(isStoreListenerFailureCode("TRIGGERS_GONE")).toBe(false);
    expect(isStoreListenerFailureCode(21)).toBe(false);
  });
});

describe("storeRetrySchedule", () => {
  it("waits the slow re-check at once for a store lacking its triggers, and keeps the backoff where it was", () => {
    expect(storeRetrySchedule({ backoffMs: BACKOFF_FIRST_MS, failureCode: "TRIGGERS_MISSING" })).toEqual({
      nextBackoffMs: BACKOFF_FIRST_MS,
      waitMs: STORE_SLOW_RECHECK_MS,
    });
    expect(STORE_SLOW_RECHECK_MS).toBe(300_000);
  });

  it("waits the current backoff and doubles it for a store that stopped answering", () => {
    expect(storeRetrySchedule({ backoffMs: BACKOFF_FIRST_MS, failureCode: "HEARTBEAT_FAILED" })).toEqual({
      nextBackoffMs: 10_000,
      waitMs: 5_000,
    });
  });

  it("treats a listener that threw, with no code, as a failure that can pass by itself", () => {
    expect(storeRetrySchedule({ backoffMs: 20_000, failureCode: undefined })).toEqual({
      nextBackoffMs: 40_000,
      waitMs: 20_000,
    });
  });

  it("never doubles past the cap", () => {
    expect(storeRetrySchedule({ backoffMs: 300_000, failureCode: "LISTEN_FAILED" })).toEqual({
      nextBackoffMs: 300_000,
      waitMs: 300_000,
    });
  });
});
