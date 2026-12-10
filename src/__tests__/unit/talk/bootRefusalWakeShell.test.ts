/**
 * The courier's boot-refusal pass over a throwaway home and an in-memory claim register: one wake per open register
 * card, claimed in the store before the keystroke, its cause read off a fresh register read, released only when nothing
 * was typed — and nothing typed for a register that reads, for a card already claimed, or when the claims cannot be read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildHandStep } from "../../../hand/step.js";
import { appendHandRow } from "../../../hand/store.js";
import { err, ok, type Result, unwrap } from "../../../lib/result.js";
import { type PlanRegisterError, PlanRegisterErrors } from "../../../plans/errors.js";
import { stateHomePaths } from "../../../stateHome.js";
import type { BootRefusalClaimPort } from "../../../talk/bootRefusalClaimStore.js";
import {
  type BootRefusalWakeOutcome,
  bootRefusalCauseOf,
  bootRefusalWakeReportLine,
  wakeChairForBootRefusal,
} from "../../../talk/bootRefusalWakeShell.js";
import type { Delivery } from "../../../talk/deliveryOutcome.js";
import { bootRefusalWakeLine } from "../../../transcripts/bootRefusalWake.js";
import { type BootRefusalClaimFake, bootRefusalClaimFake } from "../../bootRefusalClaimFixture.js";
import { fileHandRegister } from "../../handRegisterFixture.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../keyedRegisterFake.js";

const CARD = "mon-claude-register-0123456789abcdef";
const POSTED = "2026-11-07T02:46:30.000Z";
const AT = "2026-11-07T02:46:35.000Z";
const CLAIMED_AT = "2026-11-07T02:46:33.000Z";
const minted: string[] = [];

const freshHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), "boot-refusal-"));
  minted.push(home);
  return home;
};

afterEach(() => {
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** Post one open hand step under an id. */
async function postCard({ home, id }: { home: string; id: string }): Promise<void> {
  const step = unwrap(
    buildHandStep({
      draft: {
        id,
        postedBy: "supervisor",
        postedIso: POSTED,
        unblocks: "every new Claude session",
        url: "http://127.0.0.1:4317/queue",
        what: "Ask on this card for a plans register repair, so new Claude sessions can start again",
        witness: `slopweaver hand done ${id}`,
      },
    }),
  );
  unwrap(await appendHandRow({ home, register: fileHandRegister(), row: { kind: "posted", step } }));
}

const STALE = (): Promise<Result<unknown, PlanRegisterError>> =>
  Promise.resolve(
    err(PlanRegisterErrors.registerStoreUnavailable({ doing: "open", reason: "stale", staleStore: true })),
  );

const typed: Delivery = { atIso: AT, detail: "typed into the chair", kind: "typed", via: "courier" };
const busy: Delivery = {
  atIso: AT,
  detail: "the owner's words are in the composer",
  kind: "skipped",
  refusal: "composer-busy",
  via: "courier",
};

/** One pass over a home, its claim port, a deliverer and a register read. */
function pass({
  home,
  claims,
  deliver,
  readRegister = STALE,
}: {
  home: string;
  claims: BootRefusalClaimPort;
  deliver: (options: { line: string }) => Promise<Delivery>;
  readRegister?: () => Promise<Result<unknown, PlanRegisterError>>;
}): Promise<BootRefusalWakeOutcome> {
  return wakeChairForBootRefusal({
    claimRegister: claims,
    deliver,
    handRegister: fileHandRegister(),
    home,
    nowIso: () => CLAIMED_AT,
    readRegister,
  });
}

/** A deliverer that records each line and answers the next delivery in turn. */
function recording({ deliveries }: { deliveries: Delivery[] }): {
  lines: string[];
  deliver: (options: { line: string }) => Promise<Delivery>;
} {
  const lines: string[] = [];
  return {
    deliver: ({ line }) => {
      lines.push(line);
      return Promise.resolve(deliveries.shift()!);
    },
    lines,
  };
}

describe("bootRefusalCauseOf", () => {
  it("reads a register that reads as no cause, so the card is residue", () => {
    expect(bootRefusalCauseOf({ read: ok({}) })).toBe(undefined);
  });

  it("reads a store refused as stale as the one cause a hatch helps", () => {
    const read = err(PlanRegisterErrors.registerStoreUnavailable({ doing: "open", reason: "x", staleStore: true }));

    expect(bootRefusalCauseOf({ read })).toBe("stale-store");
  });

  it("reads every other failure as no hatch", () => {
    const unreachable = err(PlanRegisterErrors.registerStoreUnavailable({ doing: "open", reason: "refused" }));

    expect(bootRefusalCauseOf({ read: unreachable })).toBe("register-unreadable");
    expect(bootRefusalCauseOf({ read: err(PlanRegisterErrors.registerInvalid({ problems: ["bad"] })) })).toBe(
      "register-unreadable",
    );
  });
});

describe("wakeChairForBootRefusal", () => {
  it("types the stale-store line once and keeps its claim in the store, so the next pass is silent", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    const { deliver, lines } = recording({ deliveries: [typed, typed] });

    const first = await pass({ claims: claims.port, deliver, home });
    const second = await pass({ claims: claims.port, deliver, home });

    expect(first).toEqual({ cardId: CARD, cause: "stale-store", delivery: typed, kind: "woke", unreleased: undefined });
    expect(second).toEqual({ kind: "none" });
    expect(lines).toEqual([bootRefusalWakeLine({ cardId: CARD, cause: "stale-store" })!]);
    expect(claims.register.store.rows.get(CARD)!.document).toEqual({ claimedAtIso: CLAIMED_AT });
  });

  it("keeps the claim for a second process over the same store, as a restarted courier would be", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const first = bootRefusalClaimFake();
    const restarted = bootRefusalClaimFake({ store: first.register.store });
    const { deliver, lines } = recording({ deliveries: [typed, typed] });

    await pass({ claims: first.port, deliver, home });
    const after = await pass({ claims: restarted.port, deliver, home });

    expect(after).toEqual({ kind: "none" });
    expect(lines.length).toBe(1);
  });

  it("releases the claim when the owner's words held the composer, so the next pass types it", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    const { deliver, lines } = recording({ deliveries: [busy, typed] });

    const first = await pass({ claims: claims.port, deliver, home });
    const claimAfterBusy = claims.register.store.rows.has(CARD);
    const second = await pass({ claims: claims.port, deliver, home });

    expect(first).toEqual({ cardId: CARD, cause: "stale-store", delivery: busy, kind: "woke", unreleased: undefined });
    expect(claimAfterBusy).toBe(false);
    expect(second).toEqual({
      cardId: CARD,
      cause: "stale-store",
      delivery: typed,
      kind: "woke",
      unreleased: undefined,
    });
    expect(lines.length).toBe(2);
  });

  it("types nothing for a card another pass already claimed", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake({ seed: [{ document: { claimedAtIso: CLAIMED_AT }, key: CARD }] });
    const { deliver, lines } = recording({ deliveries: [typed] });

    expect(await pass({ claims: claims.port, deliver, home })).toEqual({ kind: "none" });
    expect(lines).toEqual([]);
  });

  it("types nothing for a card the retired claims directory held, imported before the first claim", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const directory = stateHomePaths({ home }).talkBootRefusalClaims;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, CARD), "");
    const claims = bootRefusalClaimFake();
    const { deliver, lines } = recording({ deliveries: [typed] });

    expect(await pass({ claims: claims.port, deliver, home })).toEqual({ kind: "none" });
    expect(lines).toEqual([]);
    expect(claims.register.store.marker).toEqual({ records: 1 });
  });

  it("types nothing, reads no register and claims nothing when the claims cannot be read", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    claims.register.failNext({ code: "storeUnavailable" });
    const { deliver, lines } = recording({ deliveries: [typed] });
    let reads = 0;

    const outcome = await pass({
      claims: claims.port,
      deliver,
      home,
      readRegister: () => {
        reads += 1;
        return STALE();
      },
    });

    expect(outcome.kind).toBe("unreadable");
    expect((outcome as { why: string }).why).toContain(KEYED_FAKE_OUTAGE_REASON);
    expect(reads).toBe(0);
    expect(lines).toEqual([]);
    expect(claims.register.store.rows.size).toBe(0);
  });

  it("reports a release that lost to another writer, never retries it, and leaves that writer's row", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    const { deliver } = recording({ deliveries: [busy] });

    const outcome = await pass({
      claims: claims.port,
      deliver: (request) => {
        claims.register.failNext({ code: "revisionConflict" });
        return deliver(request);
      },
      home,
    });
    const writes = claims.register.store.writes;

    expect(outcome).toEqual({
      cardId: CARD,
      cause: "stale-store",
      delivery: busy,
      kind: "woke",
      unreleased: `the claim on ${CARD} could not be released, so this card wakes nobody again: another pass changed or removed the boot-refusal claim on ${CARD} first, so this one changed nothing`,
    });
    expect(writes).toBe(2);
    expect(claims.register.store.rows.has(CARD)).toBe(true);
  });

  // Two passes reading at different moments must never both act on the card.
  it("lets a pass that starts while another is reading neither read the register nor type", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    const { deliver, lines } = recording({ deliveries: [typed, typed] });
    let innerReads = 0;
    let inner: unknown;

    const outer = await pass({
      claims: claims.port,
      deliver,
      home,
      readRegister: async () => {
        inner = await pass({
          claims: claims.port,
          deliver,
          home,
          readRegister: () => {
            innerReads += 1;
            return Promise.resolve(ok({}));
          },
        });
        return STALE();
      },
    });

    expect(inner).toEqual({ kind: "none" });
    expect(innerReads).toBe(0);
    expect(outer).toEqual({ cardId: CARD, cause: "stale-store", delivery: typed, kind: "woke", unreleased: undefined });
    expect(lines.length).toBe(1);
  });

  it("answers lost-race, with no register read and no keystroke, when another pass inserted between the read and the claim", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    const racing: BootRefusalClaimPort = {
      ...claims.port,
      claimedCardIds: async (request) => {
        const read = await claims.port.claimedCardIds(request);
        unwrap(await claims.port.claim({ cardId: CARD, claimedAtIso: CLAIMED_AT, home }));
        return read;
      },
    };
    const { deliver, lines } = recording({ deliveries: [typed] });
    let reads = 0;

    const outcome = await pass({
      claims: racing,
      deliver,
      home,
      readRegister: () => {
        reads += 1;
        return STALE();
      },
    });

    expect(outcome).toEqual({ cardId: CARD, kind: "lost-race" });
    expect(reads).toBe(0);
    expect(lines).toEqual([]);
  });

  // Released on purpose: the store card is keyed by its code alone, so a kept claim would silence a store
  // that breaks again under the same card. The release is what lets the next outage reach the chair.
  it("types nothing and keeps no claim while the register reads", async () => {
    const home = freshHome();
    await postCard({ home, id: CARD });
    const claims = bootRefusalClaimFake();
    const { deliver, lines } = recording({ deliveries: [typed] });

    const outcome = await pass({ claims: claims.port, deliver, home, readRegister: () => Promise.resolve(ok({})) });

    expect(outcome).toEqual({ cardId: CARD, kind: "residue" });
    expect(lines).toEqual([]);
    expect(claims.register.store.rows.has(CARD)).toBe(false);
  });

  it("never reads the register, nor the claims, on a pass with no register card open", async () => {
    const home = freshHome();
    await postCard({ home, id: "mon-claude-plan-two" });
    const claims: BootRefusalClaimFake = bootRefusalClaimFake();
    let reads = 0;

    const outcome = await pass({
      claims: claims.port,
      deliver: () => Promise.resolve(typed),
      home,
      readRegister: () => {
        reads += 1;
        return STALE();
      },
    });

    expect(outcome).toEqual({ kind: "none" });
    expect(reads).toBe(0);
    expect(claims.register.store.opened).toBe(0);
  });
});

describe("bootRefusalWakeReportLine", () => {
  it("says what the wake did, and nothing for a quiet pass", () => {
    expect(
      bootRefusalWakeReportLine({
        outcome: { cardId: CARD, cause: "stale-store", delivery: typed, kind: "woke", unreleased: undefined },
      }),
    ).toBe(`talk courier: boots refused on ${CARD} (stale-store) — chair wake typed: typed into the chair`);
    expect(bootRefusalWakeReportLine({ outcome: { kind: "none" } })).toBe(undefined);
    expect(bootRefusalWakeReportLine({ outcome: { cardId: CARD, kind: "lost-race" } })).toBe(undefined);
    expect(bootRefusalWakeReportLine({ outcome: { kind: "unreadable", why: "x" } })).toBe(
      "talk courier: could not tell whether boots are refused — x",
    );
  });
});
