/**
 * {@link storeBrowserBreakGlassPort} over the in-memory fake — the one-time import, the record, and every refusal a
 * store that cannot answer must be, never an empty set of grants. What only a real database proves (the CHECK, the
 * transactional claim, `seq` order) is `integration/browserBreakGlassStore.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { type BrowserBreakGlassGrant, buildBrowserBreakGlassGrant } from "../../../browser/breakGlass.js";
import { BrowserBreakGlassErrors } from "../../../browser/breakGlassErrors.js";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { browserBreakGlassFake } from "../../browserBreakGlassFixture.js";

const HOME = "/fixture-home";
const SESSION = "session-a";

/** One grant, issued at a fixed instant, for {@link SESSION} unless another is named. */
function grant({ reason, sessionId = SESSION }: { reason: string; sessionId?: string }): BrowserBreakGlassGrant {
  return buildBrowserBreakGlassGrant({ issuedAtIso: "2026-12-09T01:00:00.000Z", reason, sessionId });
}

describe("storeBrowserBreakGlassPort — the one-time import", () => {
  it("imports an absent journal as an empty record, reads none, and never reads the file again", async () => {
    const fake = browserBreakGlassFake();

    const first = await fake.port.readForSession({ home: HOME, sessionId: SESSION });
    const second = await fake.port.readForSession({ home: HOME, sessionId: SESSION });

    expect(unwrap(first)).toEqual([]);
    expect(unwrap(second)).toEqual([]);
    expect(fake.state.marker).toBe(0);
    expect(fake.state.legacyReads).toBe(1);
    expect(fake.state.closes).toBe(2);
  });

  it("imports the legacy history BEFORE a first write, so the old grants come first", async () => {
    const fake = browserBreakGlassFake({
      legacy: ok({
        records: [
          { grant: grant({ reason: "old" }), line: 1 },
          { grant: null, line: 2 },
        ],
        state: "present",
      }),
    });

    const receipt = await fake.port.record({ grant: grant({ reason: "new" }), home: HOME });

    expect(unwrap(receipt)).toEqual({ sequence: 3, takenBySession: 2 });
    expect(fake.state.rows.map((row) => [row.sequence, row.reason, row.importLine])).toEqual([
      [1, "old", 1],
      [2, null, 2],
      [3, "new", null],
    ]);
    const read = await fake.port.readForSession({ home: HOME, sessionId: SESSION });
    expect(unwrap(read).map((one) => one.reason)).toEqual(["old", "new"]);
  });

  it("ignores the journal once imported, however it changes afterwards", async () => {
    const fake = browserBreakGlassFake();
    await fake.port.readForSession({ home: HOME, sessionId: SESSION });
    fake.state.legacy = ok({ records: [{ grant: grant({ reason: "appended late" }), line: 1 }], state: "present" });

    const read = await fake.port.readForSession({ home: HOME, sessionId: SESSION });

    expect(unwrap(read)).toEqual([]);
    expect(fake.state.legacyReads).toBe(1);
  });

  it("refuses a journal that will not read, importing nothing", async () => {
    const fake = browserBreakGlassFake({
      legacy: err(
        BrowserBreakGlassErrors.importUnreadable({ path: "/fixture-home/ledgers/x.jsonl", reason: "EACCES" }),
      ),
    });

    const read = await fake.port.readForSession({ home: HOME, sessionId: SESSION });

    expect(unwrapErr(read).code).toBe("BROWSER_BREAK_GLASS_IMPORT_UNREADABLE");
    expect(fake.state.marker).toBe(undefined);
  });
});

describe("storeBrowserBreakGlassPort — reads", () => {
  it("returns only the asking session's grants, oldest first", async () => {
    const fake = browserBreakGlassFake();
    await fake.port.record({ grant: grant({ reason: "first" }), home: HOME });
    await fake.port.record({ grant: grant({ reason: "theirs", sessionId: "session-b" }), home: HOME });
    await fake.port.record({ grant: grant({ reason: "second" }), home: HOME });

    const read = await fake.port.readForSession({ home: HOME, sessionId: SESSION });

    expect(unwrap(read).map((one) => one.reason)).toEqual(["first", "second"]);
  });

  it("refuses a marker that claims imported grants over a table that has lost them all", async () => {
    const fake = browserBreakGlassFake({
      legacy: ok({ records: [{ grant: grant({ reason: "old" }), line: 1 }], state: "present" }),
    });
    await fake.port.readForSession({ home: HOME, sessionId: SESSION });
    fake.state.rows = [];

    const read = await fake.port.readForSession({ home: HOME, sessionId: "session-without-grants" });

    expect(unwrapErr(read).code).toBe("BROWSER_BREAK_GLASS_STORE_UNAVAILABLE");
    expect(unwrapErr(read).message).toContain("the table holds none");
  });

  it("reads a session holding no grant as an ordinary empty answer while the table holds others", async () => {
    const fake = browserBreakGlassFake({
      legacy: ok({ records: [{ grant: grant({ reason: "old" }), line: 1 }], state: "present" }),
    });

    const read = await fake.port.readForSession({ home: HOME, sessionId: "session-without-grants" });

    expect(unwrap(read)).toEqual([]);
  });

  it("names a stored row that is not a whole grant rather than skipping it", async () => {
    const fake = browserBreakGlassFake();
    await fake.port.readForSession({ home: HOME, sessionId: SESSION });
    fake.state.rows.push({
      expiresAtIso: null,
      importLine: null,
      issuedAtIso: "2026-12-09T01:00:00.000Z",
      page: null,
      reason: "half a grant",
      sequence: 7,
      sessionId: SESSION,
    });

    const read = await fake.port.readForSession({ home: HOME, sessionId: SESSION });

    expect(unwrapErr(read)).toEqual(BrowserBreakGlassErrors.storedInvalid({ sequence: 7 }));
  });

  it("refuses an outage — a connection, a statement or a close — never answering an empty set", async () => {
    const opened = browserBreakGlassFake();
    opened.state.connection = "unavailable";
    const statement = browserBreakGlassFake();
    statement.state.readFailure = "relation does not exist";
    const closing = browserBreakGlassFake();
    closing.state.closeFailure = "socket hang up";

    const codes = await Promise.all(
      [opened, statement, closing].map(
        async (fake) => unwrapErr(await fake.port.readForSession({ home: HOME, sessionId: SESSION })).code,
      ),
    );

    expect(codes).toEqual([
      "BROWSER_BREAK_GLASS_STORE_UNAVAILABLE",
      "BROWSER_BREAK_GLASS_STORE_UNAVAILABLE",
      "BROWSER_BREAK_GLASS_STORE_UNAVAILABLE",
    ]);
    expect(statement.state.closes).toBe(1);
  });
});

describe("storeBrowserBreakGlassPort — records", () => {
  it("answers the committed sequence and the session's count, expired grants included", async () => {
    const fake = browserBreakGlassFake();
    await fake.port.record({
      grant: { ...grant({ reason: "long gone" }), expiresAtIso: "1999-01-01T00:00:00.000Z" },
      home: HOME,
    });

    const receipt = await fake.port.record({ grant: grant({ reason: "again" }), home: HOME });

    expect(unwrap(receipt)).toEqual({ sequence: 2, takenBySession: 2 });
  });

  it("refuses a failed insert and records nothing", async () => {
    const fake = browserBreakGlassFake();
    fake.state.recordFailure = "deadlock detected";

    const receipt = await fake.port.record({ grant: grant({ reason: "blocked" }), home: HOME });

    expect(unwrapErr(receipt).code).toBe("BROWSER_BREAK_GLASS_STORE_UNAVAILABLE");
    expect(fake.state.rows).toEqual([]);
  });

  it("refuses a close that fails after the commit, the grant still standing", async () => {
    const fake = browserBreakGlassFake();
    fake.state.closeFailure = "socket hang up";

    const receipt = await fake.port.record({ grant: grant({ reason: "committed" }), home: HOME });

    expect(unwrapErr(receipt).code).toBe("BROWSER_BREAK_GLASS_STORE_UNAVAILABLE");
    expect(fake.state.rows.map((row) => row.reason)).toEqual(["committed"]);
  });
});
