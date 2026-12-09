// The cases that ordered the two records by the byte sizes and generations each row recorded of the other file went
// out with that machinery; the store's ledger needs no recorded size to order its own rows.
// deleted-with-code: recordedSizeApplies
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { err } from "../../../lib/result.js";
import { ConsoleSyncFailureStoreErrors } from "../../../live/consoleSyncFailureErrors.js";
import { type ConsoleSyncFailure, readConsoleSyncAppendFailures } from "../../../live/consoleSyncFailureStore.js";
import { evaluateConsoleSyncFailed } from "../../../monitor/consoleSyncFailed.js";
import type { FiringReading } from "../../../monitor/types.js";
import { stateHomePaths } from "../../../stateHome.js";

import { NOW, refusedOf, rowsOf } from "./consoleSyncFailedFixtures.js";

const homes: string[] = [];

afterEach(() => {
  homes.splice(0).forEach((dir) => rmSync(dir, { force: true, recursive: true }));
});

function home(): string {
  const path = mkdtempSync(join(tmpdir(), "console-sync-refused-"));
  homes.push(path);
  return path;
}

describe("a failure the store refused still reaches the card", () => {
  const REFUSED: ConsoleSyncFailure = {
    failureId: "refused-1",
    slug: "landing",
    startedAtIso: "2026-11-12T09:58:00.000Z",
    title: "slopweaver github landing",
    tookMs: 1_000,
    why: "GitHub answered 502",
  };
  const KEPT: ConsoleSyncFailure = {
    failureId: "kept-1",
    slug: "currency",
    startedAtIso: "2026-11-12T09:57:00.000Z",
    title: "slopweaver handover currency",
    tookMs: 1_000,
    why: "timed out",
  };
  const REFUSAL = "the store would not take the row: connect ECONNREFUSED 127.0.0.1:54322";
  const URL_MISSING = "no store is selected";
  const OUTAGE = ConsoleSyncFailureStoreErrors.storeUnavailable({ doing: "be opened", reason: "connect ECONNREFUSED" });
  const refusalLine = ({ count, error }: { count: number; error: string }): string =>
    `the store refused ${String(count)} console sync failure(s), read from its fallback file instead; the latest refusal: ${error}`;

  it("cards a refused failure while the store is down, naming the unread ledger as the blind spot", () => {
    const reading = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: REFUSAL, failure: REFUSED }),
      ledger: err(OUTAGE),
      nowIso: NOW,
    });

    expect(reading).toStrictEqual({
      blindSpot: OUTAGE.message,
      monitorId: "console-sync-failed",
      state: "firing",
      subjects: [
        {
          checkIn: true,
          details: [
            refusalLine({ count: 1, error: REFUSAL }),
            "slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
          ],
          detailsInFull: [
            refusalLine({ count: 1, error: REFUSAL }),
            "slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
          ],
          id: "console sync refused-1",
          key: "refused-1",
          label: "slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
        },
      ],
    });
  });

  it("cards a refused failure when no store is selected and the ledger reads empty, with no blind spot", () => {
    const reading = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: URL_MISSING, failure: REFUSED }),
      ledger: rowsOf(),
      nowIso: NOW,
    }) as FiringReading;

    expect(reading.state).toBe("firing");
    expect(reading.blindSpot).toBeUndefined();
    expect(reading.subjects[0]!.key).toBe("refused-1");
    expect(reading.subjects[0]!.details![0]).toBe(refusalLine({ count: 1, error: URL_MISSING }));
  });

  it("keys the card on whichever failure finished last across the two ledgers", () => {
    const refusedLater = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: URL_MISSING, failure: REFUSED }),
      ledger: rowsOf(KEPT),
      nowIso: NOW,
    }) as FiringReading;
    const keptLater = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: URL_MISSING, failure: REFUSED }),
      ledger: rowsOf({ ...KEPT, tookMs: 120_000 }),
      nowIso: NOW,
    }) as FiringReading;

    expect(refusedLater.subjects[0]!.key).toBe("refused-1");
    expect(refusedLater.subjects[0]!.label).toBe(
      "2 console refreshes failed in 24 hours; the latest to fail: slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
    );
    expect(keptLater.subjects[0]!.key).toBe("kept-1");
    expect(keptLater.subjects[0]!.detailsInFull).toStrictEqual([
      refusalLine({ count: 1, error: URL_MISSING }),
      "slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
      "slopweaver handover currency failed at 2026-11-12T09:57:00.000Z: timed out",
    ]);
  });

  it("orders across the two records by when each run finished, a tie taking the refused row as the later", () => {
    const tied = { ...KEPT, startedAtIso: REFUSED.startedAtIso, tookMs: REFUSED.tookMs };
    const reading = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: URL_MISSING, failure: REFUSED }),
      ledger: rowsOf(tied),
      nowIso: NOW,
    }) as FiringReading;

    expect(reading.subjects[0]!.key).toBe("refused-1");
  });

  it("orders a kept row whose run finished after a refused one's as the later, whatever its start", () => {
    const keptStartedEarlierFinishedLater = { ...KEPT, startedAtIso: "2026-11-12T09:56:00.000Z", tookMs: 180_000 };
    const reading = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: URL_MISSING, failure: REFUSED }),
      ledger: rowsOf(keptStartedEarlierFinishedLater),
      nowIso: NOW,
    }) as FiringReading;

    expect(reading.subjects[0]!.key).toBe("kept-1");
  });

  it("counts a failure both ledgers hold once, still naming the refusal", () => {
    const reading = evaluateConsoleSyncFailed({
      appendFailures: refusedOf({ appendError: "EIO: i/o error, fsync", failure: REFUSED }),
      ledger: rowsOf(REFUSED),
      nowIso: NOW,
    }) as FiringReading;

    expect(reading.subjects[0]!.detailsInFull).toStrictEqual([
      refusalLine({ count: 1, error: "EIO: i/o error, fsync" }),
      "slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
    ]);
    expect(reading.subjects[0]!.label).toBe(
      "slopweaver github landing failed at 2026-11-12T09:58:00.000Z: GitHub answered 502",
    );
  });

  it("keeps a refused failure started exactly 24 hours ago and clears one a millisecond older", () => {
    const atEdge = { ...REFUSED, startedAtIso: "2026-11-11T10:00:00.000Z" };
    const past = { ...REFUSED, startedAtIso: "2026-11-11T09:59:59.999Z" };

    expect(
      evaluateConsoleSyncFailed({
        appendFailures: refusedOf({ appendError: URL_MISSING, failure: atEdge }),
        ledger: rowsOf(),
        nowIso: NOW,
      }).state,
    ).toBe("firing");
    expect(
      evaluateConsoleSyncFailed({
        appendFailures: refusedOf({ appendError: URL_MISSING, failure: past }),
        ledger: rowsOf(),
        nowIso: NOW,
      }),
    ).toStrictEqual({ monitorId: "console-sync-failed", state: "clear" });
  });

  it("names an unreadable fallback as the blind spot while the ledger still cards a failure", () => {
    const reading = evaluateConsoleSyncFailed({
      appendFailures: err(["the console sync failure fallback ledger at /home/x could not be read: EISDIR"]),
      ledger: rowsOf(KEPT),
      nowIso: NOW,
    }) as FiringReading;

    expect(reading.blindSpot).toBe("the console sync failure fallback ledger at /home/x could not be read: EISDIR");
    expect(reading.subjects[0]!.key).toBe("kept-1");
  });

  it("reads unmeasurable, naming both, when neither ledger can be read", () => {
    expect(
      evaluateConsoleSyncFailed({
        appendFailures: err(["fallback unreadable"]),
        ledger: err(OUTAGE),
        nowIso: NOW,
      }),
    ).toStrictEqual({
      because: `${OUTAGE.message}; fallback unreadable, and no failure inside 24 hours decodes`,
      monitorId: "console-sync-failed",
      state: "unmeasurable",
    });
  });

  it("reads an unreadable fallback as unmeasurable, never clear, when the ledger holds nothing recent", () => {
    expect(
      evaluateConsoleSyncFailed({ appendFailures: err(["fallback unreadable"]), ledger: rowsOf(), nowIso: NOW }),
    ).toStrictEqual({
      because: "fallback unreadable, and no failure inside 24 hours decodes",
      monitorId: "console-sync-failed",
      state: "unmeasurable",
    });
  });

  it("reads a damaged fallback with nothing recent as unmeasurable", () => {
    const root = home();
    const path = stateHomePaths({ home: root }).consoleSyncFailureAppendFailuresJsonl;
    writeFileSync(path, `${JSON.stringify({ appendError: "", failure: REFUSED })}\n`);

    expect(
      evaluateConsoleSyncFailed({
        appendFailures: readConsoleSyncAppendFailures({ home: root }),
        ledger: rowsOf(),
        nowIso: NOW,
      }),
    ).toStrictEqual({
      because: `1 line(s) in the console sync failure fallback ledger at ${path} did not decode, and no failure inside 24 hours decodes`,
      monitorId: "console-sync-failed",
      state: "unmeasurable",
    });
  });
});
