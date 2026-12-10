/**
 * The boot-refusal claim register over the in-memory keyed register, with the domain's REAL import reader over a
 * throwaway home: the retired directory imported once by name, every claim read back across pages, an unreadable row
 * refusing the read, and a claim taken exactly once.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { readBootRefusalClaimImport } from "../../../talk/bootRefusalClaimHomeImport.js";
import { bootRefusalClaimFake } from "../../bootRefusalClaimFixture.js";

const CARD = "mon-claude-register-0123456789abcdef";
const CLAIMED_AT = "2026-11-07T02:46:33.000Z";
const FILE_TIME = new Date("2026-11-01T09:00:00.000Z");

describe("the boot-refusal claim register", () => {
  let home: string;
  let directory: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "boot-claims-"));
    directory = stateHomePaths({ home }).talkBootRefusalClaims;
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("reads an absent retired directory as absent", () => {
    expect(unwrap(readBootRefusalClaimImport({ home }))).toEqual({ state: "absent" });
  });

  it("imports each empty claim file by name, stamped with its own time, and skips what is not a file", () => {
    mkdirSync(join(directory, "a-directory"), { recursive: true });
    writeFileSync(join(directory, CARD), "");
    utimesSync(join(directory, CARD), FILE_TIME, FILE_TIME);

    expect(unwrap(readBootRefusalClaimImport({ home }))).toEqual({
      records: [{ key: CARD, updatedAt: FILE_TIME, value: { claimedAtIso: FILE_TIME.toISOString() } }],
      state: "present",
    });
  });

  it("imports once, so a file an old courier writes after the marker is never adopted", async () => {
    mkdirSync(directory, { recursive: true });
    const claims = bootRefusalClaimFake();

    const before = unwrap(await claims.port.claimedCardIds({ home }));
    writeFileSync(join(directory, CARD), "");
    const after = unwrap(await claims.port.claimedCardIds({ home }));

    expect([...before]).toEqual([]);
    expect([...after]).toEqual([]);
    expect(claims.register.store.marker).toEqual({ records: 0 });
  });

  it("gives one card's claim to exactly one of two passes", async () => {
    const claims = bootRefusalClaimFake();

    const first = unwrap(await claims.port.claim({ cardId: CARD, claimedAtIso: CLAIMED_AT, home }));
    const second = unwrap(await claims.port.claim({ cardId: CARD, claimedAtIso: CLAIMED_AT, home }));

    expect(first).toEqual({ handle: { cardId: CARD, revision: 1 }, kind: "claimed" });
    expect(second).toEqual({ kind: "taken" });
  });

  it("releases at the claimed revision, and refuses, unretried, a release whose row moved", async () => {
    const claims = bootRefusalClaimFake();
    const held = unwrap(await claims.port.claim({ cardId: CARD, claimedAtIso: CLAIMED_AT, home }));
    const handle = (held as { handle: { cardId: string; revision: number } }).handle;

    const stale = await claims.port.release({ handle: { cardId: CARD, revision: 2 }, home });
    const writesAfterStale = claims.register.store.writes;
    unwrap(await claims.port.release({ handle, home }));

    expect(unwrapErr(stale).code).toBe("BOOT_REFUSAL_CLAIM_REVISION_CONFLICT");
    expect(writesAfterStale).toBe(2);
    expect(claims.register.store.rows.has(CARD)).toBe(false);
  });

  it("reads every claim across more than one page", async () => {
    const seed = Array.from({ length: 205 }, (_, index) => ({
      document: { claimedAtIso: CLAIMED_AT },
      key: `mon-claude-register-${String(index).padStart(16, "0")}`,
    }));
    const claims = bootRefusalClaimFake({ seed });

    const claimed = unwrap(await claims.port.claimedCardIds({ home }));

    expect(claimed.size).toBe(205);
    expect(claimed.has("mon-claude-register-0000000000000204")).toBe(true);
  });

  it("refuses the read on a row it cannot decode, rather than reading that card as unclaimed", async () => {
    const claims = bootRefusalClaimFake({ seed: [{ document: { claimedAtIso: "" }, key: CARD }] });

    const read = await claims.port.claimedCardIds({ home });

    expect(unwrapErr(read).code).toBe("BOOT_REFUSAL_CLAIM_INVALID");
  });

  it("never reads the retired directory when the store cannot be opened", async () => {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, CARD), "");
    const claims = bootRefusalClaimFake();
    claims.register.failNext({ code: "storeUnavailable" });

    const read = await claims.port.claimedCardIds({ home });

    expect(unwrapErr(read).code).toBe("BOOT_REFUSAL_CLAIM_STORE_UNAVAILABLE");
    expect(claims.register.store.marker).toBe(undefined);
  });
});
