/*
 * In the src lane, not the site one, because the reader returns a neverthrow Result through `#lib/` imports the site
 * build cannot resolve. The console writes a failed sync itself (`site/lib/consoleSyncFailureAppend.ts`) — into the
 * store's ledger, or into the fallback file when the store refuses — and the monitor reads both
 * (`src/live/consoleSyncFailureStore.ts`); this binds the two, so a row the console writes is one the monitor sweep can
 * read: the line it inserts is one the ledger's reader decodes, and the fallback sits at the path the reader reads,
 * owner-only. The store insert is the site's seam, filled here by the REAL ledger over an in-memory store
 * (`../../consoleSyncFailureFake.ts`), so the line the site hands the store is exactly the line the reader reads. The
 * site module is imported at run time, by address, because `src/`'s `rootDir` may not contain a `site/` file (TS6059).
 *
 * The cases that held down the ledger FILE's generation header and the byte sizes each row recorded of the other file
 * went out with that machinery, now the store's sequence orders the rows.
 * deleted-with-code: GENERATION_READ_BYTES, isOptionalByteCount
 */

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { err, type Result, unwrap, unwrapErr } from "../../../lib/result.js";
import { ConsoleSyncFailureStoreErrors } from "../../../live/consoleSyncFailureErrors.js";
import {
  type ConsoleSyncFailure,
  type ConsoleSyncFailurePort,
  readConsoleSyncAppendFailures,
  readConsoleSyncFailures,
} from "../../../live/consoleSyncFailureStore.js";
import { evaluateConsoleSyncFailed } from "../../../monitor/consoleSyncFailed.js";
import type { FiringReading, MonitorReading } from "../../../monitor/types.js";
import { stateHomePaths } from "../../../stateHome.js";
import { inMemoryConsoleSyncFailures } from "../../consoleSyncFailureFake.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../ledgerFake.js";

const CONSOLE_HOME = new URL("../../../../site/lib/consoleHome.ts", import.meta.url).href;
const CONSOLE_SYNC_FAILURE_APPEND = new URL("../../../../site/lib/consoleSyncFailureAppend.ts", import.meta.url).href;

/** Where the site says a failure landed, as far as this test reads it. */
type SiteRecord =
  | { readonly kind: "recorded" }
  | { readonly kind: "fallback"; readonly path: string; readonly appendError: string; readonly notice: string }
  | { readonly kind: "lost"; readonly appendError: string; readonly fallbackError: string; readonly notice: string };

/** The site's store insert seam, as this test fills it. */
type SiteInsert = (request: {
  readonly line: string;
  readonly home?: string;
}) => Promise<Result<null, { message: string }>>;

/** The site's two functions, as far as this test calls them. */
interface SiteLedger {
  readonly consoleHomePaths: (args: { home: string }) => { consoleSyncFailureAppendFailures: string };
  readonly appendConsoleSyncFailure: (args: {
    failure: ConsoleSyncFailure;
    insert: SiteInsert;
    home: string;
  }) => Promise<SiteRecord>;
}

/**
 * Whether a module exposes the named function.
 *
 * @param module what the run-time import returned
 * @param name the export it must carry
 * @returns true when it carries that function
 */
function exportsFunction({ module, name }: { module: unknown; name: string }): boolean {
  return typeof module === "object" && module !== null && typeof Reflect.get(module, name) === "function";
}

/**
 * The site's path owner and writer, loaded by address.
 *
 * @returns both functions
 */
async function siteLedger(): Promise<SiteLedger> {
  const home: unknown = await import(CONSOLE_HOME);
  const append: unknown = await import(CONSOLE_SYNC_FAILURE_APPEND);
  expect(exportsFunction({ module: home, name: "consoleHomePaths" })).toBe(true);
  expect(exportsFunction({ module: append, name: "appendConsoleSyncFailure" })).toBe(true);
  return {
    appendConsoleSyncFailure: (append as Pick<SiteLedger, "appendConsoleSyncFailure">).appendConsoleSyncFailure,
    consoleHomePaths: (home as Pick<SiteLedger, "consoleHomePaths">).consoleHomePaths,
  };
}

/** A store that takes every line, through the real ledger, and the port that reads it back. */
function acceptingStore({ home }: { home: string }): { insert: SiteInsert; port: ConsoleSyncFailurePort } {
  const { ledger, port } = inMemoryConsoleSyncFailures();
  const insert: SiteInsert = async ({ line }) =>
    (await ledger.append({ home, line, stream: "", uniqueKey: undefined })).map(() => null);
  return { insert, port };
}

/** The store's refusal every refusing insert answers with. */
const STORE_REFUSAL = "the store would not take the row: connect ECONNREFUSED 127.0.0.1:54322";

/** A store that refuses every line, as a console with its store down sees it. */
const refusingInsert: SiteInsert = () => Promise.resolve(err({ message: STORE_REFUSAL }));

/**
 * The monitor's reading of a home, read the way the sweep reads it: the store's ledger and the fallback, judged at one
 * instant.
 *
 * @param home the throwaway state home
 * @param port the ledger's port
 * @param nowIso the instant the reading is judged at
 * @returns what the `console-sync-failed` monitor reads
 */
async function readingAt({
  home,
  port,
  nowIso,
}: {
  home: string;
  port: ConsoleSyncFailurePort;
  nowIso: string;
}): Promise<MonitorReading> {
  return evaluateConsoleSyncFailed({
    appendFailures: readConsoleSyncAppendFailures({ home }),
    ledger: await readConsoleSyncFailures({ consoleSyncFailures: port, home }),
    nowIso,
  });
}

const homes: string[] = [];

afterEach(() => {
  homes.splice(0).forEach((home) => rmSync(home, { force: true, recursive: true }));
});

/**
 * A throwaway state home, removed after each test.
 *
 * @returns its absolute path
 */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "console-sync-mirror-"));
  homes.push(home);
  return home;
}

const FAILURE: ConsoleSyncFailure = {
  failureId: "a0000016-0000-4000-8000-000000000017",
  slug: "landing",
  startedAtIso: "2026-11-12T09:58:00.000Z",
  title: "slopweaver github landing",
  tookMs: 1_200,
  why: "GitHub answered 502",
};

describe("the console's sync failure writer matches the monitor's reader", () => {
  it("names the fallback path the reader reads", async () => {
    const site = await siteLedger();
    const home = freshHome();

    expect(site.consoleHomePaths({ home }).consoleSyncFailureAppendFailures).toBe(
      stateHomePaths({ home }).consoleSyncFailureAppendFailuresJsonl,
    );
    expect(site.consoleHomePaths({ home }).consoleSyncFailureAppendFailures).toBe(
      join(home, "console-sync-failure-append-failures.jsonl"),
    );
  });

  it("hands the store one line per failure that the ledger's reader decodes back, in the order written", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const { insert, port } = acceptingStore({ home });
    const second: ConsoleSyncFailure = { ...FAILURE, failureId: "failure-2", slug: "currency", why: "timed out" };

    const records = [
      await site.appendConsoleSyncFailure({ failure: FAILURE, home, insert }),
      await site.appendConsoleSyncFailure({ failure: second, home, insert }),
    ];

    expect(records).toStrictEqual([{ kind: "recorded" }, { kind: "recorded" }]);
    expect(unwrap(await readConsoleSyncFailures({ consoleSyncFailures: port, home }))).toStrictEqual({
      damaged: 0,
      failures: [FAILURE, second],
    });
  });

  it("clamps a run time a clock stepped back made negative, which the reader would refuse", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const { insert, port } = acceptingStore({ home });

    await site.appendConsoleSyncFailure({ failure: { ...FAILURE, tookMs: -250 }, home, insert });

    expect(unwrap(await readConsoleSyncFailures({ consoleSyncFailures: port, home })).failures).toStrictEqual([
      { ...FAILURE, tookMs: 0 },
    ]);
  });

  it("writes a failure the store refused to the fallback, owner-only, where the monitor reads and cards it", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const { port } = acceptingStore({ home });

    const record = await site.appendConsoleSyncFailure({ failure: FAILURE, home, insert: refusingInsert });
    const fallback = stateHomePaths({ home }).consoleSyncFailureAppendFailuresJsonl;
    const reading = (await readingAt({ home, nowIso: "2026-11-12T10:00:00.000Z", port })) as FiringReading;

    expect(record).toStrictEqual({
      appendError: STORE_REFUSAL,
      kind: "fallback",
      notice: `the store refused this failure (${STORE_REFUSAL}), so the fleet reads it from ${fallback} instead`,
      path: fallback,
    });
    expect(statSync(fallback).mode & 0o777).toBe(0o600);
    expect(readFileSync(fallback, "utf8")).toBe(
      `${JSON.stringify({ appendError: STORE_REFUSAL, failure: FAILURE })}\n`,
    );
    expect(unwrap(readConsoleSyncAppendFailures({ home }))).toStrictEqual({
      damaged: 0,
      failures: [{ appendError: STORE_REFUSAL, failure: FAILURE }],
      path: fallback,
    });
    expect(reading.subjects[0]!.key).toBe(FAILURE.failureId);
  });

  it("narrows a fallback an earlier writer left wider, and ends a torn tail before its row", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const fallback = stateHomePaths({ home }).consoleSyncFailureAppendFailuresJsonl;
    writeFileSync(fallback, '{"appendError":"x","fail', { mode: 0o644 });

    await site.appendConsoleSyncFailure({ failure: FAILURE, home, insert: refusingInsert });

    expect(statSync(fallback).mode & 0o777).toBe(0o600);
    expect(unwrap(readConsoleSyncAppendFailures({ home }))).toStrictEqual({
      damaged: 1,
      failures: [{ appendError: STORE_REFUSAL, failure: FAILURE }],
      path: fallback,
    });
  });

  it("reads an insert that throws as the store's refusal, never as a throw into the route", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const throwing: SiteInsert = () => Promise.reject(new Error("driver blew up"));

    const record = await site.appendConsoleSyncFailure({ failure: FAILURE, home, insert: throwing });

    expect(record.kind).toBe("fallback");
    expect(unwrap(readConsoleSyncAppendFailures({ home })).failures).toStrictEqual([
      { appendError: "driver blew up", failure: FAILURE },
    ]);
  });

  it("answers lost, naming both errors, when the store and the fallback both refuse", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const fallback = stateHomePaths({ home }).consoleSyncFailureAppendFailuresJsonl;
    mkdirSync(fallback, { recursive: true });

    const record = await site.appendConsoleSyncFailure({ failure: FAILURE, home, insert: refusingInsert });

    expect(record.kind).toBe("lost");
    const lost = record as Extract<SiteRecord, { kind: "lost" }>;
    expect(lost.appendError).toBe(STORE_REFUSAL);
    expect(lost.fallbackError).toContain("EISDIR");
    expect(lost.notice).toBe(
      `the server could not record this failure for the fleet: the store refused it (${STORE_REFUSAL}) and so did the fallback (${lost.fallbackError})`,
    );
  });

  it("still reads a fallback an older console opened on a generation header, the header skipped", async () => {
    const home = freshHome();
    const fallback = stateHomePaths({ home }).consoleSyncFailureAppendFailuresJsonl;
    const older = { appendError: "EISDIR", failure: FAILURE, ledgerBytes: 0 };
    writeFileSync(fallback, `${JSON.stringify({ generation: "0b5c1a3e-7d2f-4c88-9e10-2f6a4b8c9d01" })}\n`);
    appendFileSync(fallback, `${JSON.stringify(older)}\n`);

    expect(unwrap(readConsoleSyncAppendFailures({ home }))).toStrictEqual({
      damaged: 0,
      failures: [{ appendError: "EISDIR", failure: FAILURE }],
      path: fallback,
    });
  });

  it("reads a failure the console inserts and one the store refused as ONE card, keyed by the later to finish", async () => {
    const site = await siteLedger();
    const home = freshHome();
    const { insert, port } = acceptingStore({ home });
    const later: ConsoleSyncFailure = { ...FAILURE, failureId: "later", startedAtIso: "2026-11-12T09:59:00.000Z" };

    await site.appendConsoleSyncFailure({ failure: FAILURE, home, insert });
    await site.appendConsoleSyncFailure({ failure: later, home, insert: refusingInsert });
    const reading = (await readingAt({ home, nowIso: "2026-11-12T10:00:00.000Z", port })) as FiringReading;

    expect(reading.subjects.map((subject) => subject.key)).toStrictEqual(["later"]);
    expect(reading.subjects[0]!.detailsInFull!.length).toBe(3);
  });

  it("refuses a read the store will not answer, never reading the fallback in its place", async () => {
    const home = freshHome();
    const { ledger, port } = inMemoryConsoleSyncFailures();
    ledger.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await readConsoleSyncFailures({ consoleSyncFailures: port, home }));

    expect(refused).toStrictEqual(
      ConsoleSyncFailureStoreErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
  });
});
