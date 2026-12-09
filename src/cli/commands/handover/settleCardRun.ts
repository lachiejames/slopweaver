/**
 * The effectful half of `../../../handover/settleCard.ts`: find the relay behind a row, read its hand card's fate,
 * and — once every gate has passed — perform the disposition in one commit of the hand register.
 *
 * ## Finding the relay
 *
 * Only by the row's exact `talk:<turnId>` anchor, read straight off that turn's file. A relay's slug can collide,
 * so no scan by slug, and a `talk:` anchor whose turn is unreadable or contradicts the row FAILS: treating damaged
 * provenance as "no card" would be the bypass. A `talk:` anchor over a CALL id is not one — it names no relay, and
 * settles as the call anchor it is (`./settleCallAnchor.ts`). A turn file that was never written, and a turn whose
 * `about` is empty (one from before `about` existed decodes so), name no card, so the hand register is asked by the
 * row itself and refuses only while an open card names it (`./settleRowCard.ts`). A row of any other anchor settles
 * as it always did. A doc filed FROM the relay carries its anchor too, and
 * the turn names the relay row rather than it, so the relay row settled `filed` into the doc is what vouches for it,
 * and the card's fate still decides what the doc owes.
 *
 * ## Order, and why a retry converges
 *
 * The card effect lands BEFORE the row settlement (`./settleRowRun.ts`): written the other way round, a failed
 * card write would leave a settled row whose retry is refused as already settled, and the open card stranded.
 * The effect decides inside one commit of the hand register (`../../../hand/registerPort.ts`), against the register as
 * the write lock holds it, so a card closed by anything else since the plan is refused rather than relabelled, and a
 * `done` this same settle already wrote is recognised by its exact account.
 */
import { type HandCardFate, handCardFate } from "../../../hand/cardFate.js";
import { dismissHandNote } from "../../../hand/note/markers.js";
import type { HandRegisterPort, HandRegisterWrite } from "../../../hand/registerPort.js";
import { buildSettledRow } from "../../../hand/row.js";
import { readBackOf, serialised } from "../../../hand/store.js";
import type { StoredHandRegister } from "../../../hand/storedRegister.js";
import type { HandoverDoc } from "../../../handover/doc.js";
import {
  type CardDisposition,
  type CardPlan,
  cardPlanOf,
  handCardIdOf,
  lockedCardVerdict,
  settleCardDid,
} from "../../../handover/settleCard.js";
import { type SettleCardError, SettleCardErrors } from "../../../handover/settleCardErrors.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { keepCardForRelay } from "../../../talk/cardKeep.js";
import { parseRelayAnchor } from "../../../talk/relayDraft.js";
import { readTurn, type TurnRecord } from "../../../talk/relayStore.js";
import { unreadTurnReceipt } from "./settleCallAnchor.js";
import { readWholeHandRows, rowCardReceiptOrRefusal, wholeHandRowsOf } from "./settleRowCard.js";

/** An ask row settled `filed` into the row being settled: the relay a doc was cut from, by slug AND anchor. */
export interface FiledRow {
  readonly slug: string;
  readonly anchor: string | undefined;
}

/**
 * The ask rows settled `filed` into this one: a relay its doc was cut from. Each carries its own anchor, because a
 * slug alone can collide and the relay must be the row the turn's anchor names.
 *
 * @param docs the whole board
 * @param slug the row being settled, which a filed row names as its witness
 * @returns their slugs and anchors
 */
export function filedInto({ docs, slug }: { docs: readonly HandoverDoc[]; slug: string }): readonly FiledRow[] {
  return docs
    .filter((doc) => doc.kind === "ask" && doc.settlement === "filed" && doc.settlementWitness === slug)
    .map((doc) => ({ anchor: doc.anchor, slug: doc.slug }));
}

/** What the effect came to: written now, found already written by a retry, or verified with nothing to write. */
export type CardEffect = "none" | "applied" | "already-applied" | "verified";

/** What the relay behind a row comes to: the card it was spoken over, and how the row's anchor was read. */
interface RelayAbout {
  readonly about: string;
  readonly fate: HandCardFate | undefined;
  readonly relayAnchor: string;
  /** Lines saying the anchor was read as a call, or by the row with no turn naming a card; empty otherwise. */
  readonly receiptLines: readonly string[];
}

/** A relay that names no card: nothing to answer for, with the lines saying how the anchor was read. */
const noRelayCard = ({ receiptLines }: { receiptLines: readonly string[] }): RelayAbout => ({
  about: "",
  fate: undefined,
  receiptLines,
  relayAnchor: "",
});

/** A settle's card plan, and the receipt lines that say how the row's anchor was read — never part of the plan. */
export interface PlannedSettleCard {
  readonly card: CardPlan;
  readonly receiptLines: readonly string[];
}

/**
 * The card a row's relay was spoken over: its `about`, or empty when the row is no relay's.
 *
 * A doc cut FROM a relay carries the relay's anchor while the turn names the relay row, so a turn naming a row
 * settled `filed` into this one — that slug AND this anchor, since a slug alone can collide — is this row's
 * lineage. The card's fate NOW decides what it owes, exactly as for the relay row: a card the relay settled `done`
 * owes nothing, while one it `kept` is still open and this row must say what becomes of it.
 *
 * @param anchor the row's `anchor:`
 * @param slug the row's slug, which the turn must name
 * @param filedFrom ask rows settled `filed` with this slug as their witness, whose turns this row may carry
 * @param register the hand register's door, for every read of it
 * @returns `about` and the relay anchor (both empty for no relay), or why the relay cannot be trusted
 */
async function relayAboutOf({
  home,
  anchor,
  slug,
  filedFrom,
  register,
}: {
  home: string;
  anchor: string | undefined;
  slug: string;
  filedFrom: readonly FiledRow[];
  register: HandRegisterPort;
}): Promise<Result<RelayAbout, SettleCardError>> {
  const parsed = anchor === undefined ? undefined : parseRelayAnchor({ text: anchor });
  if (anchor === undefined || parsed === undefined) {
    return ok(noRelayCard({ receiptLines: [] }));
  }
  const turn = readTurn({ home, turnId: parsed.slice("talk:".length) });
  if (turn.isErr()) {
    return (await unreadTurnReceipt({ anchor, home, register, slug, turnError: turn.error })).map((receiptLines) =>
      noRelayCard({ receiptLines }),
    );
  }
  // A turn's `about` is fixed when it is claimed, so an empty one names no card in any state: the row checks below
  // tie a CARD to this row, and with none named only an open card naming the row itself can refuse.
  if (turn.value.about === "") {
    return (await rowCardReceiptOrRefusal({ anchor, home, reason: "about-empty", register, slug })).map(
      (receiptLines) => noRelayCard({ receiptLines }),
    );
  }
  const fate = await handCardFateOf({ about: turn.value.about, home, register });
  if (fate.isErr()) {
    return err(fate.error);
  }
  // A turn naming a card that is not a hand card names no HAND card either, so it is decided by the row alone exactly
  // as an empty `about` is, whatever the turn's state: the checks below tie a hand card to this row, and there is
  // none to tie.
  if (fate.value === undefined) {
    const read = await rowCardReceiptOrRefusal({ anchor, home, reason: "about-not-hand", register, slug });
    return read.map((receiptLines) => ({
      about: turn.value.about,
      fate: undefined,
      receiptLines,
      relayAnchor: anchor,
    }));
  }
  // The parsed anchor, not the row's raw text: register files a relay into a row by the normalised anchor, so a
  // row written `TALK:<UUID>` must not then be refused on a spelling the cut detection already ignored (r2 review).
  const field = relayRowMismatchOf({
    anchor: parsed,
    cardOwed: cardOwedOf({ fate: fate.value }),
    filedFrom,
    slug,
    turn: turn.value,
  });
  if (field !== undefined) {
    return err(SettleCardErrors.relayRowMismatch({ anchor, field }));
  }
  return ok({ about: turn.value.about, fate: fate.value, receiptLines: [], relayAnchor: anchor });
}

/**
 * The fate of the hand card a relay's `about` names, read whole off the hand register, or undefined for no hand card.
 *
 * A plan-time read: one snapshot of the store, so no lock is taken — the effect judges the fate again inside its commit.
 *
 * @param about the relay turn's `about`
 * @param register the hand register's door
 * @returns the card's fate, or why the register cannot be trusted
 */
async function handCardFateOf({
  home,
  about,
  register,
}: {
  home: string;
  about: string;
  register: HandRegisterPort;
}): Promise<Result<HandCardFate | undefined, SettleCardError>> {
  const id = handCardIdOf({ about });
  if (id === undefined) {
    return ok(undefined);
  }
  const rows = await readWholeHandRows({ home, register });
  if (rows.isErr()) {
    return err(rows.error);
  }
  return ok(handCardFate({ id, rows: rows.value }));
}

/**
 * Whether the relay's card is still on the owner's queue, so only the row that owes it may say what becomes of it.
 *
 * A re-cut card is NOT owed here: the hand register is append-only, so it stays superseded after a row named the
 * re-cut, and a `recut` disposition only verifies the re-cut's own edge and writes nothing — counting it owed
 * stranded a row cut after its relay was settled `--card recut` (r2 review).
 *
 * @param fate the card's fate, undefined when the relay named no hand card
 * @returns true while the card is open
 */
export function cardOwedOf({ fate }: { fate: HandCardFate | undefined }): boolean {
  return fate?.kind === "open";
}

/**
 * Which field of a relay turn disagrees with the row being settled, or undefined when the turn is this row's.
 *
 * The slug check exists to tie a card to the row that owes it, so it is waived while NO card is owed — the relay
 * named no hand card, or its card is already settled, re-cut or was never posted: a row cut from such a relay owes no card
 * whatever became of the relay's own row. Without the waiver a cut row was stranded for good whenever its relay was
 * settled `answered` rather than `filed` — settlement is write-once and the refusal has no hatch (finding
 * `a-row-anchored-to-a-cardless-voice-relay-settled-answered-cannot-be-settled`), and an intake mark answers a relay
 * before any row is cut from it. The anchor and the state are still checked.
 *
 * @param turn the relay turn the row's anchor names
 * @param anchor the row's own anchor
 * @param slug the row being settled
 * @param filedFrom ask rows settled `filed` with this slug as their witness
 * @param cardOwed whether the relay's card still needs a row's disposition ({@link cardOwedOf})
 * @returns the disagreeing field, or undefined
 */
export function relayRowMismatchOf({
  turn,
  anchor,
  slug,
  filedFrom,
  cardOwed,
}: {
  turn: Pick<TurnRecord, "anchor" | "slug" | "state">;
  anchor: string;
  slug: string;
  filedFrom: readonly FiledRow[];
  cardOwed: boolean;
}): "anchor" | "slug" | "state" | undefined {
  const lineage = turn.slug !== slug && filedFrom.some((row) => row.slug === turn.slug && row.anchor === anchor);
  const mismatch = [
    { field: "anchor" as const, same: turn.anchor === anchor },
    { field: "slug" as const, same: turn.slug === slug || lineage || !cardOwed },
    { field: "state" as const, same: turn.state === "registered" },
  ].find((check) => !check.same);
  return mismatch?.field;
}

/**
 * Plan what the settle does about the row's card, reading only: the relay, then the hand register.
 *
 * @param anchor the row's `anchor:`
 * @param slug the row being settled
 * @param settlement how the row ends
 * @param witness what `--witness` carried
 * @param disposition what `--card` said
 * @param bySession who the card's settling names
 * @param nowIso the clock a `done` would be written at, checked now so it cannot fail later
 * @param filedFrom ask rows settled `filed` with this slug as their witness, whose relay turns this row may carry
 * @param register the hand register's door, read here and never written
 * @returns the plan with the receipt lines saying how the anchor was read, or the first reason the settle cannot go
 *   ahead
 */
export async function planSettleCard({
  home,
  anchor,
  slug,
  filedFrom,
  settlement,
  witness,
  disposition,
  bySession,
  nowIso,
  register,
}: {
  home: string;
  anchor: string | undefined;
  slug: string;
  filedFrom: readonly FiledRow[];
  settlement: string;
  witness: string;
  disposition: CardDisposition | undefined;
  bySession: string;
  nowIso: string;
  register: HandRegisterPort;
}): Promise<Result<PlannedSettleCard, SettleCardError>> {
  const relay = await relayAboutOf({ anchor, filedFrom, home, register, slug });
  if (relay.isErr()) {
    return err(relay.error);
  }
  const { fate } = relay.value;
  const did = settleCardDid({ settlement, slug, witness });
  const plan = cardPlanOf({ about: relay.value.about, did, disposition, fate, relayAnchor: relay.value.relayAnchor });
  // Only a done that still owes its did is checked against one: a retry over this row's own settling writes none.
  if (plan.isOk() && plan.value.kind === "done" && fate?.kind === "open") {
    const built = buildSettledRow({ draft: { bySession, did, id: plan.value.id, settledIso: nowIso } });
    if (built.isErr()) {
      return err(
        SettleCardErrors.registerFailed({ why: `the card's account cannot be written: ${built.error.message}` }),
      );
    }
  }
  return plan.map((card) => ({ card, receiptLines: relay.value.receiptLines }));
}

/**
 * Perform the plan: ONE commit of the hand register decides against the card's fate as the write lock holds it, and
 * writes the `done` settling when that is what the plan owes.
 *
 * A kept card's landing is a write to the talk landing store, not to this register, so the commit only decides it is
 * owed and the landing lands after the commit returns. Residue, stated: a card settled by something else between that
 * commit and the landing still gets the relay's keep recorded; the landing is idempotent and lifts only this relay's
 * words, and the row's own write still re-checks the row under its lock.
 *
 * @param plan what {@link planSettleCard} decided
 * @param slug the row being settled, which a kept card's landing is scoped to
 * @param bySession who the card's settling names
 * @param nowIso the write clock
 * @param register the hand register's door
 * @returns what the effect came to, or why it did not land
 */
export async function performSettleCard({
  home,
  plan,
  slug,
  bySession,
  nowIso,
  register,
}: {
  home: string;
  plan: CardPlan;
  slug: string;
  bySession: string;
  nowIso: string;
  register: HandRegisterPort;
}): Promise<Result<CardEffect, SettleCardError>> {
  if (plan.kind === "none") {
    return ok("none");
  }
  const committed = await register.commit({
    decide: (stored) => decideCardEffect({ bySession, nowIso, plan, stored }),
    home,
  });
  if (committed.isErr()) {
    return err(SettleCardErrors.registerFailed({ why: committed.error.message }));
  }
  const decided = committed.value;
  if (decided.isErr()) {
    return err(decided.error);
  }
  // `keep` is decided only for a kept plan; the plan's kind is tested again so TypeScript can narrow it.
  if (decided.value === "keep" && plan.kind === "kept") {
    const kept = keepCardForRelay({
      cardKey: plan.cardKey,
      home,
      nowIso,
      relayAnchor: plan.relayAnchor,
      why: plan.why,
      workSlug: slug,
    });
    if (kept.isErr()) {
      return err(SettleCardErrors.registerFailed({ why: kept.error.message }));
    }
    return ok(kept.value === "kept" ? "applied" : "already-applied");
  }
  if (decided.value === "keep") {
    return ok("verified");
  }
  if (decided.value === "applied" && plan.kind === "done") {
    // Best effort and unreported, as `hand done` does: the register is already right.
    dismissHandNote({ home, id: plan.id, nowIso });
  }
  return ok(decided.value);
}

/** What the commit decided: the card effect itself, or `keep` for a kept card's landing still to land after it. */
type CardDecision = Exclude<CardEffect, "none"> | "keep";

/**
 * {@link performSettleCard}'s decision, against the register as the write lock holds it: the fate re-read, then the
 * one write the plan allows. Pure. A refusal rides the ANSWER with nothing written, so the commit's own failure is only
 * ever the store's.
 *
 * @param plan what the settle planned, before the commit
 * @param bySession who the card's settling names
 * @param nowIso the write clock
 * @param stored the register as the write lock holds it
 * @returns the decision and the settling line to append, or the refusal with nothing to append
 */
function decideCardEffect({
  plan,
  bySession,
  nowIso,
  stored,
}: {
  plan: Exclude<CardPlan, { kind: "none" }>;
  bySession: string;
  nowIso: string;
  stored: StoredHandRegister;
}): Result<HandRegisterWrite<Result<CardDecision, SettleCardError>>, never> {
  const rows = wholeHandRowsOf({ stored });
  if (rows.isErr()) {
    return ok(writingNothing({ answer: err(rows.error) }));
  }
  const verdict = lockedCardVerdict({ fate: handCardFate({ id: plan.id, rows: rows.value }), plan });
  if (verdict.isErr()) {
    return ok(writingNothing({ answer: err(verdict.error) }));
  }
  // A re-cut never owes a write, so `write` does not arise for one: the second test only narrows `plan`. A `done`
  // a retry finds already written needs no flush: what the store committed is durable.
  if (verdict.value === "already-applied") {
    return ok(writingNothing({ answer: ok("already-applied") }));
  }
  if (verdict.value !== "write" || plan.kind === "recut") {
    return ok(writingNothing({ answer: ok("verified") }));
  }
  if (plan.kind === "kept") {
    return ok(writingNothing({ answer: ok("keep") }));
  }
  const line = doneLine({ bySession, did: plan.did, id: plan.id, nowIso });
  if (line.isErr()) {
    return ok(writingNothing({ answer: err(line.error) }));
  }
  return ok({ answer: ok("applied"), lines: [line.value], retirements: [], shots: [] });
}

/** A decision that appends nothing. */
function writingNothing({
  answer,
}: {
  answer: Result<CardDecision, SettleCardError>;
}): HandRegisterWrite<Result<CardDecision, SettleCardError>> {
  return { answer, lines: [], retirements: [], shots: [] };
}

/** The `done` settling's line, read back exactly as the register will read it. */
function doneLine({
  id,
  did,
  bySession,
  nowIso,
}: {
  id: string;
  did: string;
  bySession: string;
  nowIso: string;
}): Result<string, SettleCardError> {
  const built = buildSettledRow({ draft: { bySession, did, id, settledIso: nowIso } });
  if (built.isErr()) {
    return err(SettleCardErrors.registerFailed({ why: built.error.message }));
  }
  const line = serialised({ row: built.value });
  const readBack = readBackOf({ line });
  if (readBack.isErr()) {
    return err(SettleCardErrors.registerFailed({ why: readBack.error.message }));
  }
  return ok(line);
}
