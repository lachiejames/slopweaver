/**
 * `browser break-glass`'s own shell — the two refusals it makes before recording anything, the exact grant it
 * records once a reason and a live session are both established, and the refusal a store outage is. The session id
 * and the clock are injected as functions, so the test can prove each is sampled only past the refusal before it;
 * the grants go through a plain in-memory port (`src/__tests__/browserBreakGlassFixture.ts`), never a file.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runBreakGlass } from "../../../../../cli/commands/browser/journalRun.js";
import { type BrowserOptions, parseBrowserArgs } from "../../../../../cli/commands/browser/profileCore.js";
import { unwrap } from "../../../../../lib/result.js";
import { browserBreakGlassFake } from "../../../../browserBreakGlassFixture.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "journal-run-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The resolved `browser break-glass` invocation for an argv tail, parsed by the verb's own parser. */
const optionsFor = ({ rest }: { rest: readonly string[] }): BrowserOptions =>
  unwrap(parseBrowserArgs({ rest: ["break-glass", ...rest] }));

/** Every path under the temp home, relative — the filesystem witness for "writes nothing to the home". */
const homeContents = (): readonly string[] => readdirSync(home, { recursive: true }).map(String).toSorted();

/** A pair of counting seams, so a test can say which effect was sampled and how often. */
const countingSeams = ({ sessionId, iso }: { sessionId: string | undefined; iso: string }) => {
  const calls = { now: 0, readSessionId: 0 };
  return {
    calls,
    now: (): Date => {
      calls.now += 1;
      return new Date(iso);
    },
    readSessionId: (): string | undefined => {
      calls.readSessionId += 1;
      return sessionId;
    },
  };
};

describe("runBreakGlass — refusals before anything is recorded", () => {
  it("refuses an absent or whitespace-only reason with exit 2, sampling neither seam and opening no store", async () => {
    const fake = browserBreakGlassFake();
    const blank = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: "session-a" });
    const absent = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: "session-a" });

    expect(
      await runBreakGlass({
        breakGlass: fake.port,
        home,
        now: blank.now,
        options: optionsFor({ rest: ["--reason", "   "] }),
        readSessionId: blank.readSessionId,
      }),
    ).toBe(2);
    expect(
      await runBreakGlass({
        breakGlass: fake.port,
        home,
        now: absent.now,
        options: optionsFor({ rest: [] }),
        readSessionId: absent.readSessionId,
      }),
    ).toBe(2);

    expect(blank.calls).toEqual({ now: 0, readSessionId: 0 });
    expect(absent.calls).toEqual({ now: 0, readSessionId: 0 });
    expect(fake.state.closes).toBe(0);
    expect(fake.state.rows).toEqual([]);
  });

  it("refuses an absent or empty session id with exit 1, never sampling the clock and opening no store", async () => {
    const fake = browserBreakGlassFake();
    const unset = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: undefined });
    const empty = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: "" });
    const options = optionsFor({ rest: ["--reason", "the door cannot reach this console"] });

    expect(
      await runBreakGlass({ breakGlass: fake.port, home, now: unset.now, options, readSessionId: unset.readSessionId }),
    ).toBe(1);
    expect(
      await runBreakGlass({ breakGlass: fake.port, home, now: empty.now, options, readSessionId: empty.readSessionId }),
    ).toBe(1);

    expect(unset.calls).toEqual({ now: 0, readSessionId: 1 });
    expect(empty.calls).toEqual({ now: 0, readSessionId: 1 });
    expect(fake.state.closes).toBe(0);
    expect(fake.state.rows).toEqual([]);
  });
});

describe("runBreakGlass — the grant it records", () => {
  it("exits 0 and records one grant, trimmed reason, expiring 30 minutes after the injected instant", async () => {
    const fake = browserBreakGlassFake();
    const seams = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: "session-a" });

    const code = await runBreakGlass({
      breakGlass: fake.port,
      home,
      now: seams.now,
      options: optionsFor({ rest: ["--reason", "  the door cannot reach this console  "] }),
      readSessionId: seams.readSessionId,
    });

    expect(code).toBe(0);
    expect(seams.calls).toEqual({ now: 1, readSessionId: 1 });
    expect(fake.state.rows).toEqual([
      {
        expiresAtIso: "2026-10-13T01:30:00.000Z",
        importLine: null,
        issuedAtIso: "2026-10-13T01:00:00.000Z",
        page: null,
        reason: "the door cannot reach this console",
        sequence: 1,
        sessionId: "session-a",
      },
    ]);
    // The retired journal is never written: the home holds nothing the verb made.
    expect(homeContents()).toEqual([]);
  });

  it("carries --page onto the grant when one is named", async () => {
    const fake = browserBreakGlassFake();
    const seams = countingSeams({ iso: "2026-10-13T02:15:00.000Z", sessionId: "session-b" });

    const code = await runBreakGlass({
      breakGlass: fake.port,
      home,
      now: seams.now,
      options: optionsFor({ rest: ["--reason", "one form", "--page", "https://example.test/form"] }),
      readSessionId: seams.readSessionId,
    });

    expect(code).toBe(0);
    expect(fake.state.rows.map((row) => [row.page, row.expiresAtIso])).toEqual([
      ["https://example.test/form", "2026-10-13T02:45:00.000Z"],
    ]);
  });

  it("records a second grant for the same session rather than overwriting the first", async () => {
    const fake = browserBreakGlassFake();
    const first = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: "session-a" });
    const second = countingSeams({ iso: "2026-10-13T01:05:00.000Z", sessionId: "session-a" });
    const options = optionsFor({ rest: ["--reason", "again"] });

    expect(
      await runBreakGlass({ breakGlass: fake.port, home, now: first.now, options, readSessionId: first.readSessionId }),
    ).toBe(0);
    expect(
      await runBreakGlass({
        breakGlass: fake.port,
        home,
        now: second.now,
        options,
        readSessionId: second.readSessionId,
      }),
    ).toBe(0);

    expect(fake.state.rows.map((row) => [row.sequence, row.issuedAtIso])).toEqual([
      [1, "2026-10-13T01:00:00.000Z"],
      [2, "2026-10-13T01:05:00.000Z"],
    ]);
  });

  it("refuses with exit 1 when the store cannot record it, and writes no file in its place", async () => {
    const fake = browserBreakGlassFake();
    fake.state.connection = "unavailable";
    const seams = countingSeams({ iso: "2026-10-13T01:00:00.000Z", sessionId: "session-a" });

    const code = await runBreakGlass({
      breakGlass: fake.port,
      home,
      now: seams.now,
      options: optionsFor({ rest: ["--reason", "the door cannot reach this console"] }),
      readSessionId: seams.readSessionId,
    });

    expect(code).toBe(1);
    expect(fake.state.rows).toEqual([]);
    expect(homeContents()).toEqual([]);
  });
});
