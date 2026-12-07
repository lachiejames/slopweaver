/**
 * The synthetic forms the transient-references gate reserves for a test's data: one predicate per installation-state
 * id class, each answering whether a match is the repository's stand-in rather than a real id. Conventions, not
 * proofs: a random id can collide with one. `transientReferencePatterns.ts` attaches each to its class.
 */

import { isReservedRunSlug } from "../handover/reservedRunSlug.js";

/** Hex in either case, spelled out rather than through the `i` flag, which makes every class Unicode-folded. */
export const HEX = "[0-9a-fA-F]";

/** A lowercase slug of at least three hyphenated parts, the shape of a run's name, so `set-repo` is never one. */
export const RUN_SLUG = String.raw`[a-z0-9]+(?:-[a-z0-9]+){2,}`;

/** The record names a short call, talk, artifact or transcript id is written behind. */
export const CALL_RECORD = String.raw`(?:talk-call|talk|voice[- ]call|call|artifact|transcript|recording)`;

/**
 * Whether a cited handover run is one the repository reserves for fixtures and JSON: a slug opening
 * `RESERVED_RUN_SLUG_PREFIX`, the synthetic organisation every test names. `text` is the whole provenance phrase,
 * and its first three-part slug is the run, since neither `handover` nor `board row` is one. `handover register`
 * and `handover start` refuse that form for a new run, but prose, a comment or a string still counts it: a home
 * can hold a real row named that way from before the reservation.
 *
 * @returns true when the phrase cites a reserved run slug
 */
export const isSyntheticRunSlug = ({ text }: { text: string }): boolean =>
  isReservedRunSlug({ slug: new RegExp(RUN_SLUG, "u").exec(text)![0] });

/**
 * Whether a knowledge row id is one the repository reserves for fixtures: twelve zeroes and a four-digit number
 * (`l-0000000000000001`), or the format example `0123456789abcdef`. A convention, not a guess at randomness.
 *
 * @returns true when the row id is a reserved one
 */
export const isSyntheticStateRowId = ({ text }: { text: string }): boolean =>
  /^[lp]-(?:0{12}\d{4}|0123456789abcdef)$/u.test(text);

/**
 * Whether a voice turn id is one the repository reserves for fixtures: `turn_`, eighteen zeroes, three digits.
 *
 * @returns true when the voice turn id is a reserved one
 */
export const isSyntheticVoiceTurnId = ({ text }: { text: string }): boolean => /^turn_0{18}\d{3}$/u.test(text);

/**
 * The first counter the repository reserves for a synthetic supervisor chair. One installation's chairs count up
 * from one and a real chain stays far below it, so a fixture's `handoff-9008` is synthetic and `handoff-8` is not.
 */
const SYNTHETIC_CHAIR_FLOOR = 9000;

/**
 * Whether a chair name (`handoff-9367`, `fresh-supervisor-handoff-9367`) carries a counter the repository reserves.
 *
 * @returns true when the trailing counter is at or above the reserved floor
 */
export const isSyntheticChairCounter = ({ text }: { text: string }): boolean =>
  Number(/\d+$/u.exec(text)![0]) >= SYNTHETIC_CHAIR_FLOOR;

/**
 * Whether a store pointer names a UUID the repository reserves for fixtures: its second group `0000`
 * (`aaaaaaaa-0000-4000-8000-000000000001`). A real session, call or transcript id is random there.
 *
 * @returns true when the text ends in a UUID whose second group is `0000`
 */
export const isSyntheticStatePointer = ({ text }: { text: string }): boolean =>
  new RegExp(String.raw`${HEX}{8}-0000-${HEX}{4}-${HEX}{4}-${HEX}{12}$`, "u").test(text);

/**
 * Whether an owner turn or ruling id is one the repository reserves for synthetic use: turn `000`, then a two- or
 * three-digit item (`000-01`, `owner turn 000-02`, `000-011`). An installation counts its turns up from one, so turn
 * zero is never real, and the three digits still satisfy every parser that reads a bare turn id
 * (`memory/indexDrift.ts`, `autonomy/said.ts`).
 *
 * @returns true when the match ends in a turn-zero id
 */
export const isSyntheticTurnId = ({ text }: { text: string }): boolean => /(?:^|[\s-])000-\d{2,3}$/u.test(text);

/**
 * The id part of a named call record (`call:a0000001` → `a0000001`), the name and its separators removed.
 *
 * @returns the id with its record name stripped
 */
export const callIdOf = ({ text }: { text: string }): string =>
  text.replace(new RegExp(String.raw`^${CALL_RECORD}[ :#-]+`, "u"), "");

/**
 * Whether a named call record carries an id the repository reserves for synthetic use: a hex letter, zeroes, then a
 * two-digit number (`a0000001`, `A0000002`, `c0000001`), optionally followed by `0000` (`a00000120000`, the
 * twelve-character slug a relay row derives from a reserved UUID); or a whole UUID whose second group is `0000`,
 * the same reservation {@link isSyntheticStatePointer} makes. A random id can collide with it, at odds of about one
 * in sixty-five thousand for the UUID form.
 *
 * @returns true when the record's id is a reserved one
 */
export const isSyntheticCallId = ({ text }: { text: string }): boolean => {
  const id = callIdOf({ text });
  return /^[a-fA-F]0{3,}\d{2}(?:0{4})?$/u.test(id) || isSyntheticStatePointer({ text: id });
};
