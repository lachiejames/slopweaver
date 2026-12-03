/**
 * The successor claim: what parses as one, and the file round trip under a throwaway home — absent, written and read
 * back, replaced, and a file that is there but not a claim.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { acquireSupervisorPinLock } from "../../../supervisor/pinLock.js";
import { parseAppSuccessorClaim } from "../../../supervisor/successorClaim.js";
import { readSuccessorClaim, writeSuccessorClaim } from "../../../supervisor/successorClaimStore.js";

const APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const OTHER_APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f61";
const SESSION = { host: "claude-code", id: "a0000013-0000-4000-8000-000000000014" } as const;
const AT = "2026-12-03T06:00:00.000Z";
const CLAIM = { appSessionId: APP_ID, claimedAtIso: AT, session: SESSION };

describe("parseAppSuccessorClaim", () => {
  it("parses one well-formed claim", () => {
    expect(parseAppSuccessorClaim({ text: JSON.stringify(CLAIM) })).toEqual(CLAIM);
  });

  it("refuses text that is not JSON", () => {
    expect(parseAppSuccessorClaim({ text: "{" })).toBeUndefined();
  });

  it("refuses an app id that is not a bare session id", () => {
    expect(parseAppSuccessorClaim({ text: JSON.stringify({ ...CLAIM, appSessionId: "../x" }) })).toBeUndefined();
  });

  it("refuses a claim instant that is not a date", () => {
    expect(parseAppSuccessorClaim({ text: JSON.stringify({ ...CLAIM, claimedAtIso: "soon" }) })).toBeUndefined();
  });

  it("refuses a claim with no visible session", () => {
    expect(parseAppSuccessorClaim({ text: JSON.stringify({ ...CLAIM, session: {} }) })).toBeUndefined();
  });
});

describe("the successor claim file", () => {
  const homes: string[] = [];
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "claim-"));
    homes.push(home);
    return home;
  };
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });

  it("reads absent in a home that never recorded one", () => {
    expect(readSuccessorClaim({ home: freshHome() })).toEqual({ kind: "absent" });
  });

  it("reads back what it wrote, owner-only", () => {
    const home = freshHome();
    unwrap(writeSuccessorClaim({ claim: CLAIM, home }));
    expect(readSuccessorClaim({ home })).toEqual({ claim: CLAIM, kind: "claim" });
    expect(statSync(stateHomePaths({ home }).supervisorSuccessorClaimJson).mode & 0o777).toBe(0o600);
  });

  it("replaces an earlier claim rather than keeping both", () => {
    const home = freshHome();
    unwrap(writeSuccessorClaim({ claim: CLAIM, home }));
    const next = { ...CLAIM, appSessionId: OTHER_APP_ID };
    unwrap(writeSuccessorClaim({ claim: next, home }));
    expect(readSuccessorClaim({ home })).toEqual({ claim: next, kind: "claim" });
  });

  it("refuses to change the claim while the supervisor-pin lock is held, and writes once it is released", () => {
    const home = freshHome();
    unwrap(writeSuccessorClaim({ claim: CLAIM, home }));
    const held = unwrap(acquireSupervisorPinLock({ home, nowIso: AT }));
    const refused = writeSuccessorClaim({ claim: { ...CLAIM, appSessionId: OTHER_APP_ID }, home });
    held.release();
    expect(refused.isErr()).toBe(true);
    expect(unwrapErr(refused).code).toBe("CLAIM_LOCK_HELD");
    expect(readSuccessorClaim({ home })).toEqual({ claim: CLAIM, kind: "claim" });
    unwrap(writeSuccessorClaim({ claim: { ...CLAIM, appSessionId: OTHER_APP_ID }, home }));
    expect(readSuccessorClaim({ home })).toEqual({ claim: { ...CLAIM, appSessionId: OTHER_APP_ID }, kind: "claim" });
  });

  it("reads a file that is there but no claim as unreadable, never absent", () => {
    const home = freshHome();
    const paths = stateHomePaths({ home });
    mkdirSync(paths.sessions, { recursive: true });
    writeFileSync(paths.supervisorSuccessorClaimJson, "[]");
    expect(readSuccessorClaim({ home })).toEqual({
      kind: "unreadable",
      why: "the successor claim does not parse as one claim",
    });
  });
});
