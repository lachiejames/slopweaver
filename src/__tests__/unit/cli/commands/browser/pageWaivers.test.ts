/**
 * {@link loadPageWaivers} and {@link pageWaiver} — the session's break-glass grants read ONCE per browser verb, then
 * asked about any page synchronously. The two properties worth failing over: one read answers every page the verb
 * meets (so `aim`'s last rail can ask about a page that moved), and a store that cannot answer is a refusal, never
 * an empty set that would read as "no waiver".
 */
import { describe, expect, it } from "vitest";

import { buildBrowserBreakGlassGrant } from "../../../../../browser/breakGlass.js";
import { loadPageWaivers, pageWaiver } from "../../../../../cli/commands/browser/sessionShell.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { browserBreakGlassFake } from "../../../../browserBreakGlassFixture.js";

const HOME = "/fixture-home";
const SESSION = "session-a";
const FORM = "https://example.test/form";
const OTHER_FORM = "https://example.test/other-form";
const ISSUED = "2026-12-09T01:00:00.000Z";

/** A fake holding one page grant for each of two pages, and one for another session. */
async function seeded(): Promise<ReturnType<typeof browserBreakGlassFake>> {
  const fake = browserBreakGlassFake();
  for (const [page, sessionId] of [
    [FORM, SESSION],
    [OTHER_FORM, SESSION],
    ["https://example.test/theirs", "session-b"],
  ] as const) {
    await fake.port.record({
      grant: buildBrowserBreakGlassGrant({ issuedAtIso: ISSUED, page, reason: `for ${page}`, sessionId }),
      home: HOME,
    });
  }
  return fake;
}

describe("loadPageWaivers + pageWaiver", () => {
  it("answers every page from ONE read of the store", async () => {
    const fake = await seeded();
    const closesBefore = fake.state.closes;

    const waivers = unwrap(
      await loadPageWaivers({
        breakGlass: fake.port,
        home: HOME,
        nowIso: "2026-12-09T01:10:00.000Z",
        readSessionId: () => SESSION,
      }),
    );

    expect(pageWaiver({ url: FORM, waivers })).toEqual({
      expiresAtIso: "2026-12-09T01:30:00.000Z",
      reason: `for ${FORM}`,
      url: FORM,
    });
    expect(pageWaiver({ url: OTHER_FORM, waivers })!.reason).toBe(`for ${OTHER_FORM}`);
    expect(pageWaiver({ url: "https://example.test/theirs", waivers })).toBe(undefined);
    expect(fake.state.closes - closesBefore).toBe(1);
  });

  it("waives nothing once the grant has expired at the verb's instant", async () => {
    const fake = await seeded();

    const waivers = unwrap(
      await loadPageWaivers({
        breakGlass: fake.port,
        home: HOME,
        nowIso: "2026-12-09T01:30:00.000Z",
        readSessionId: () => SESSION,
      }),
    );

    expect(pageWaiver({ url: FORM, waivers })).toBe(undefined);
  });

  it("refuses when the store cannot answer, rather than handing back an empty set", async () => {
    const fake = await seeded();
    fake.state.connection = "unavailable";

    const waivers = await loadPageWaivers({
      breakGlass: fake.port,
      home: HOME,
      nowIso: "2026-12-09T01:10:00.000Z",
      readSessionId: () => SESSION,
    });

    expect(unwrapErr(waivers).code).toBe("BROWSER_BREAK_GLASS_STORE_UNAVAILABLE");
  });
});
