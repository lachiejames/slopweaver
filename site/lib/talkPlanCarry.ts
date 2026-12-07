/**
 * A running Codex turn carried across a context rollover: the exact input it was given, read off its own `userMessage`
 * items as they complete, and whether it is still safe to run again on the successor's fresh thread.
 *
 * Why it exists: a context-urgent rollover held on "work is in flight" while Codex compacted the voice's thread
 * mid-turn, so the owner sat through 91s of silence (a measured call: held at 10:43:37, usage 229,534/258,400 at
 * 10:43:39, 117,688 at 10:45:10). Rolling over stops the old call and kills its child (rule 2), so the turn's
 * answer died with it, and the hold was the only thing keeping it. A turn that has only been given its input and
 * thought about it has done nothing a second run could repeat, so the console stops it with the old call and starts
 * the same input on the successor.
 *
 * MEASURED over the owner's talk thread journals (169 calls, 2,151 Codex turns): a turn carries one to 41
 * `userMessage` items — the delegation, then each spoken record and frame steered into it — so the carry is every
 * text part, in order, never one message. Of the five turns that compacted, four compacted FIRST, before any tool
 * item, which is the case this carries. Repro: count `item/completed` notifications per `turnId` by item type over
 * `$SLOPWEAVER_HOME/talk/threads/*.jsonl`.
 *
 * Fail-closed: any item that is not the turn's input, its reasoning or a compaction — a tool call, a web search, a
 * message the voice may already have spoken — spoils the carry for that turn for good, as does any input part that is
 * not text (a look's frame). A spoiled or unread turn is held exactly as before.
 */
import { err, ok, type Result } from "neverthrow";

import { type Bag, bags, isBag, str, sub } from "./bag";

/** What a turn has been given and whether it may run again. */
export interface TurnCarry {
  /** Every text part of every input message, in the order the turn received them. */
  readonly texts: readonly string[];
  /** The input items already read, so a replayed completion is not read twice. */
  readonly itemIds: readonly string[];
  /** Why the turn may no longer run again, once anything spoils it. */
  readonly spoiled: string | undefined;
}

/** A turn safe to start again on the successor's thread, and the input to start it with. */
export interface CarriedTurn {
  readonly turnId: string;
  readonly texts: readonly string[];
}

/** The turn is not the call's only work. */
export interface CarryNotSoleError {
  readonly code: "NOT_SOLE";
  readonly message: string;
}

/** The turn did something a second run could repeat, or took input that is not text. */
export interface CarrySpoiledError {
  readonly code: "SPOILED";
  readonly message: string;
}

/** No input of the turn was read, so there is nothing exact to start again. */
export interface CarryUnreadError {
  readonly code: "UNREAD";
  readonly message: string;
}

/** The call has ended, or is not a voice call. */
export interface CarryCallGoneError {
  readonly code: "CALL_GONE";
  readonly message: string;
}

/** The turn's interrupt was not confirmed, so it may still act on the old call. */
export interface CarryNotStoppedError {
  readonly code: "NOT_STOPPED";
  readonly message: string;
}

/** Why a turn cannot be carried. */
export type PlanCarryError =
  CarryCallGoneError | CarryNotSoleError | CarryNotStoppedError | CarrySpoiledError | CarryUnreadError;

/** The factory for {@link PlanCarryError}. */
export const PlanCarryErrors = {
  callGone: ({ why }: { why: string }): CarryCallGoneError => ({ code: "CALL_GONE", message: why }),
  notSole: ({ turnId, running }: { turnId: string; running: readonly string[] }): CarryNotSoleError => ({
    code: "NOT_SOLE",
    message: `turn ${turnId} is not the call's only work: ${running.length === 0 ? "no turn runs" : `running ${running.join(", ")}`}`,
  }),
  notStopped: ({ turnId }: { turnId: string }): CarryNotStoppedError => ({
    code: "NOT_STOPPED",
    message: `turn ${turnId} did not confirm its interrupt, so it may still act on this call`,
  }),
  spoiled: ({ turnId, why }: { turnId: string; why: string }): CarrySpoiledError => ({
    code: "SPOILED",
    message: `turn ${turnId} cannot run again: ${why}`,
  }),
  unread: ({ turnId }: { turnId: string }): CarryUnreadError => ({
    code: "UNREAD",
    message: `turn ${turnId} has no input the console read`,
  }),
} as const;

/** Items a turn may hold and still run again: its input, its thinking, and its thread compacting. */
const HARMLESS_ITEMS: ReadonlySet<string> = new Set(["userMessage", "reasoning", "contextCompaction"]);

/** A turn with nothing read yet. */
const UNTOUCHED: TurnCarry = { itemIds: [], spoiled: undefined, texts: [] };

/**
 * Fold one `item/started` or `item/completed` notification of the call's own thread into its turns' carries. Another
 * thread's, or one naming no turn or no item type, changes nothing.
 *
 * @param carries each running turn's carry so far, by turn id
 * @param method the notification's method
 * @param params the notification's payload: its thread, turn and item
 * @param threadId the call's own thread
 * @returns the carries, the notified turn's updated
 */
export function foldTurnCarry({
  carries,
  method,
  params,
  threadId,
}: {
  carries: ReadonlyMap<string, TurnCarry>;
  method: string;
  params: unknown;
  threadId: string | undefined;
}): ReadonlyMap<string, TurnCarry> {
  if ((method !== "item/started" && method !== "item/completed") || !isBag(params)) {
    return carries;
  }
  const turnId = str({ bag: params, key: "turnId" });
  const item = sub({ bag: params, key: "item" });
  const type = item === undefined ? undefined : str({ bag: item, key: "type" });
  if (str({ bag: params, key: "threadId" }) !== threadId || turnId === undefined || type === undefined) {
    return carries;
  }
  const before = carries.get(turnId) ?? UNTOUCHED;
  if (before.spoiled !== undefined) {
    return carries;
  }
  const next = new Map(carries);
  if (!HARMLESS_ITEMS.has(type)) {
    next.set(turnId, { ...before, spoiled: `it began an item of type ${type}, which may not run twice` });
    return next;
  }
  if (type !== "userMessage" || method !== "item/completed") {
    next.set(turnId, before);
    return next;
  }
  next.set(turnId, withInput({ before, item: item! }));
  return next;
}

/**
 * One completed input message added to a turn's carry: its text parts, in order, or the carry spoiled by a part that
 * is not text or a message whose shape this parser has not met.
 *
 * @param before the turn's carry so far
 * @param item the completed `userMessage` item
 * @returns the carry with the message read
 */
function withInput({ before, item }: { before: TurnCarry; item: Bag }): TurnCarry {
  const itemId = str({ bag: item, key: "id" });
  const parts = bags({ bag: item, key: "content" });
  if (itemId === undefined || parts === undefined) {
    return { ...before, spoiled: "an input message the console cannot read" };
  }
  if (before.itemIds.includes(itemId)) {
    return before;
  }
  const texts: string[] = [];
  for (const part of parts) {
    const text = str({ bag: part, key: "text" });
    if (str({ bag: part, key: "type" }) !== "text" || text === undefined) {
      return { ...before, spoiled: `an input part that is not text (${String(str({ bag: part, key: "type" }))})` };
    }
    texts.push(text);
  }
  return { itemIds: [...before.itemIds, itemId], spoiled: undefined, texts: [...before.texts, ...texts] };
}

/**
 * Whether `turnId` may be carried to the successor: the call's only running turn, unspoiled, with input read.
 *
 * @param carries each running turn's carry, by turn id
 * @param running the call's running turns
 * @param turnId the turn the page asked to carry
 * @returns the turn and its exact input, or why it cannot be carried
 */
export function carriedTurnOf({
  carries,
  running,
  turnId,
}: {
  carries: ReadonlyMap<string, TurnCarry>;
  running: ReadonlySet<string>;
  turnId: string;
}): Result<CarriedTurn, PlanCarryError> {
  if (running.size !== 1 || !running.has(turnId)) {
    return err(PlanCarryErrors.notSole({ running: [...running], turnId }));
  }
  const carry = carries.get(turnId);
  if (carry?.spoiled !== undefined) {
    return err(PlanCarryErrors.spoiled({ turnId, why: carry.spoiled }));
  }
  if (carry === undefined || carry.texts.length === 0) {
    return err(PlanCarryErrors.unread({ turnId }));
  }
  return ok({ texts: carry.texts, turnId });
}

/**
 * A carried turn's input as its carry now reads, or why it spoiled.
 *
 * @param carry the turn's carry, folded since its claim
 * @param turnId the carried turn
 * @returns its current input, or the spoil
 */
function carriedSoFar({ carry, turnId }: { carry: TurnCarry; turnId: string }): Result<CarriedTurn, PlanCarryError> {
  if (carry.spoiled !== undefined) {
    return err(PlanCarryErrors.spoiled({ turnId, why: carry.spoiled }));
  }
  return ok({ texts: carry.texts, turnId });
}

/**
 * One call's carries: every running turn's, folded as its items arrive, and the turns already carried away, whose
 * answer the old call must never hand its voice — the successor runs the same input and answers once.
 */
export class TurnCarries {
  private carries: ReadonlyMap<string, TurnCarry> = new Map();
  private readonly carried = new Set<string>();
  /** Each carried turn's input as it stands, or why it spoiled after its claim; kept past the turn's end. */
  private readonly sinceClaimed = new Map<string, Result<CarriedTurn, PlanCarryError>>();

  /**
   * Fold one item notification ({@link foldTurnCarry}), keeping each carried turn's input current: a message steered
   * into it after its claim is carried too, and an item that spoils it after its claim — begun before its interrupt
   * landed — means the successor must not run it again.
   *
   * @param method the notification's method
   * @param params the notification's payload: its thread, turn and item
   * @param threadId the call's own thread
   */
  item({ method, params, threadId }: { method: string; params: unknown; threadId: string | undefined }): void {
    this.carries = foldTurnCarry({ carries: this.carries, method, params, threadId });
    for (const turnId of this.carried) {
      const carry = this.carries.get(turnId);
      if (carry !== undefined && this.sinceClaimed.get(turnId)?.isOk() === true) {
        this.sinceClaimed.set(turnId, carriedSoFar({ carry, turnId }));
      }
    }
  }

  /**
   * A carried turn's input as it stands now, every message steered into it since its claim included, or why it may
   * no longer run again on the successor.
   *
   * @returns the input to start on the successor, or why not
   */
  sinceClaim({ turnId }: { turnId: string }): Result<CarriedTurn, PlanCarryError> {
    const found = this.sinceClaimed.get(turnId);
    if (found === undefined) {
      return err(PlanCarryErrors.callGone({ why: `turn ${turnId} is not carried` }));
    }
    return found;
  }

  /**
   * Give a carry up: the turn's answer is this call's voice's again, as if it had never been claimed.
   */
  release({ turnId }: { turnId: string }): void {
    this.carried.delete(turnId);
    this.sinceClaimed.delete(turnId);
  }

  /**
   * A turn ended: its input is no longer anything to carry.
   */
  ended({ turnId }: { turnId: string }): void {
    if (!this.carries.has(turnId)) {
      return;
    }
    const next = new Map(this.carries);
    next.delete(turnId);
    this.carries = next;
  }

  /**
   * Carry `turnId` away, once it qualifies ({@link carriedTurnOf}): from here its answer is the successor's.
   *
   * @param running the call's running turns
   * @param turnId the turn the page asked to carry
   * @returns the turn and its exact input, or why it cannot be carried
   */
  claim({ running, turnId }: { running: ReadonlySet<string>; turnId: string }): Result<CarriedTurn, PlanCarryError> {
    const found = carriedTurnOf({ carries: this.carries, running, turnId });
    if (found.isOk()) {
      this.carried.add(turnId);
      this.sinceClaimed.set(turnId, found);
    }
    return found;
  }

  /**
   * Whether `turnId` was carried away, so its answer is never handed to this call's voice.
   *
   * @returns `true` once it was claimed
   */
  wasCarried({ turnId }: { turnId: string }): boolean {
    return this.carried.has(turnId);
  }
}
