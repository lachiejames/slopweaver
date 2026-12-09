/**
 * Unit: the claim one `gmail draft --board` press holds on a mail while it talks to Gmail, the release that removes only
 * this press's own claim, and the deliberate clearing of one a dead press left behind — over the in-memory registers
 * (`../../../../boardDraftFixture.ts`), with liveness a plain injected function and the retired `.claim` files as the
 * one-time import's input.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GmailBoardDraftErrors } from "../../../../../cli/commands/gmail/boardDraft.js";
import { claimBoardDraft, releaseBoardDraft } from "../../../../../cli/commands/gmail/boardDraftClaim.js";
import { unwrap } from "../../../../../lib/result.js";
import { memoryBoardDraftPort } from "../../../../boardDraftFixture.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../../keyedRegisterFake.js";

const SLUG = "iso-compliance-mail";
const DIGEST = "7e1e324125e4d424";
const KEY = `${SLUG}.${DIGEST}`;
const now = (): Date => new Date("2026-12-09T01:00:00.000Z");

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "board-claim-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write a retired claim file the way a pre-store press left it, returning where. */
function legacyClaim({ contents }: { contents: string }): string {
  const dir = join(home, "live", "gmail", "board-drafts");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${KEY}.claim`);
  writeFileSync(path, contents);
  return path;
}

describe("claimBoardDraft", () => {
  it("takes a free claim, and refuses a second one while its live holder is still drafting", async () => {
    const { port } = memoryBoardDraftPort({ now });
    const first = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 111,
      slug: SLUG,
    });
    expect(first.isOk()).toBe(true);
    const second = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 222,
      slug: SLUG,
    });
    expect(second._unsafeUnwrapErr()).toEqual(GmailBoardDraftErrors.inFlight({ digest: DIGEST, pid: 111, slug: SLUG }));
  });

  it("is free again once released, and a second release of the same claim is a no-op", async () => {
    const { port, claims } = memoryBoardDraftPort({ now });
    const claim = unwrap(
      await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 111, slug: SLUG }),
    );
    unwrap(await releaseBoardDraft({ boardDrafts: port, claim }));
    unwrap(await releaseBoardDraft({ boardDrafts: port, claim }));
    expect(claims.store.rows.has(KEY)).toBe(false);
    expect(
      (
        await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 222, slug: SLUG })
      ).isOk(),
    ).toBe(true);
  });

  it("refuses a claim whose holder died as ABANDONED, never taking it over, and names the flag that clears it", async () => {
    const { port, claims } = memoryBoardDraftPort({ now });
    await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 111, slug: SLUG });
    const after = await claimBoardDraft({
      alive: () => false,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 222,
      slug: SLUG,
    });
    expect(after._unsafeUnwrapErr()).toEqual(
      GmailBoardDraftErrors.claimAbandoned({ digest: DIGEST, pid: 111, slug: SLUG }),
    );
    expect(after._unsafeUnwrapErr().message).toContain(
      `slopweaver gmail draft --board ${SLUG} --expect ${DIGEST} --clear-abandoned-claim`,
    );
    expect(claims.store.rows.get(KEY)!.document).toEqual({ claimId: expect.any(String), pid: 111 });
  });

  it("imports a half-written retired claim as an abandoned one: refused, never treated as dead and free", async () => {
    legacyClaim({ contents: "" });
    const { port } = memoryBoardDraftPort({ now });

    const after = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 222,
      slug: SLUG,
    });

    expect(after._unsafeUnwrapErr()).toEqual(
      GmailBoardDraftErrors.claimAbandoned({ digest: DIGEST, pid: null, slug: SLUG }),
    );
  });

  it("imports a retired claim once: a later change to the file is ignored", async () => {
    const path = legacyClaim({ contents: `${JSON.stringify({ claimId: "old", pid: 4242 })}\n` });
    const { port } = memoryBoardDraftPort({ now });
    const first = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 1,
      slug: SLUG,
    });
    writeFileSync(path, `${JSON.stringify({ claimId: "old", pid: 9999 })}\n`);
    const second = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 2,
      slug: SLUG,
    });

    expect(first._unsafeUnwrapErr()).toEqual(GmailBoardDraftErrors.inFlight({ digest: DIGEST, pid: 4242, slug: SLUG }));
    expect(second._unsafeUnwrapErr()).toEqual(
      GmailBoardDraftErrors.inFlight({ digest: DIGEST, pid: 4242, slug: SLUG }),
    );
  });

  it("refuses as already drafted when a press finished between the first check and this claim, and lets go", async () => {
    const { port } = memoryBoardDraftPort({ now });
    unwrap(
      await port.recordReceipt({
        home,
        receipt: { atIso: "2026-09-23T05:00:00.000Z", digest: DIGEST, draftId: "r-9", slug: SLUG },
      }),
    );
    const claimed = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 111,
      slug: SLUG,
    });
    expect(claimed._unsafeUnwrapErr().code).toBe("ALREADY_DRAFTED");
    expect(
      (
        await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 222, slug: SLUG })
      )._unsafeUnwrapErr().code,
    ).toBe("ALREADY_DRAFTED");
  });

  it("answers an outage with the typed refusal, and leaves the retired claim file unread", async () => {
    legacyClaim({ contents: `${JSON.stringify({ claimId: "old", pid: 4242 })}\n` });
    const { port, claims } = memoryBoardDraftPort({ now });
    claims.failNext({ code: "storeUnavailable" });

    const refused = await claimBoardDraft({
      alive: () => true,
      boardDrafts: port,
      digest: DIGEST,
      home,
      pid: 1,
      slug: SLUG,
    });

    expect(refused._unsafeUnwrapErr()).toEqual(
      GmailBoardDraftErrors.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON }),
    );
    expect(claims.store.marker).toBe(undefined);
  });
});

describe("releaseBoardDraft removes only this press's own claim", () => {
  it("leaves a claim another press now holds exactly as it found it", async () => {
    const { port, claims } = memoryBoardDraftPort({ now });
    const mine = unwrap(
      await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 111, slug: SLUG }),
    );
    claims.store.rows.set(KEY, {
      ...claims.store.rows.get(KEY)!,
      document: { claimId: "another-press", pid: 222 },
      revision: 2,
    });

    unwrap(await releaseBoardDraft({ boardDrafts: port, claim: mine }));

    expect(claims.store.rows.get(KEY)!.document).toEqual({ claimId: "another-press", pid: 222 });
  });

  it("returns a claim that moved under the release once, as the revision conflict, and leaves it held", async () => {
    const { port, claims } = memoryBoardDraftPort({ now });
    const mine = unwrap(
      await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 111, slug: SLUG }),
    );
    claims.failNext({ code: "revisionConflict" });
    const writesBefore = claims.store.writes;

    const released = await releaseBoardDraft({ boardDrafts: port, claim: mine });

    expect(released._unsafeUnwrapErr()).toEqual(GmailBoardDraftErrors.claimRevisionConflict({ key: KEY }));
    expect(claims.store.writes - writesBefore).toBe(1);
    expect(claims.store.rows.get(KEY)!.document).toEqual({ claimId: mine.claimId, pid: 111 });
  });
});

describe("clearAbandoned", () => {
  it("refuses while the holder's process is alive, and leaves the claim", async () => {
    const { port, claims } = memoryBoardDraftPort({ now });
    await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 111, slug: SLUG });

    const cleared = await port.clearAbandoned({ digest: DIGEST, home, pidAlive: () => true, slug: SLUG });

    expect(cleared._unsafeUnwrapErr()).toEqual(
      GmailBoardDraftErrors.inFlight({ digest: DIGEST, pid: 111, slug: SLUG }),
    );
    expect(claims.store.rows.has(KEY)).toBe(true);
  });

  it("deletes a claim whose holder is gone, so the press can be made again", async () => {
    const { port, claims } = memoryBoardDraftPort({ now });
    await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 111, slug: SLUG });

    unwrap(await port.clearAbandoned({ digest: DIGEST, home, pidAlive: () => false, slug: SLUG }));

    expect(claims.store.rows.has(KEY)).toBe(false);
    expect(
      (
        await claimBoardDraft({ alive: () => true, boardDrafts: port, digest: DIGEST, home, pid: 222, slug: SLUG })
      ).isOk(),
    ).toBe(true);
  });

  it("deletes an imported claim whose holder nothing can name, and a missing claim is success", async () => {
    legacyClaim({ contents: "" });
    const { port, claims } = memoryBoardDraftPort({ now });

    unwrap(await port.clearAbandoned({ digest: DIGEST, home, pidAlive: () => true, slug: SLUG }));
    unwrap(await port.clearAbandoned({ digest: DIGEST, home, pidAlive: () => true, slug: SLUG }));

    expect(claims.store.rows.has(KEY)).toBe(false);
  });
});
