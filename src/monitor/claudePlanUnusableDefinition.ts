/**
 * The `claude-plan-unusable` declaration — the card a registered Claude plan that its last probe found unusable puts in
 * front of the owner: the address the plan signs in with, what is wrong, and the owner's one step. Its own module because the
 * wording is the whole of it, and `./registry.ts` lists it in its place in `MONITORS`.
 */
import { isSignInFault } from "../claude/planProbeRecord.js";
import { isSignIn } from "../hand/decision.js";
import { fitLine } from "../hand/push/notice.js";
import { UNBLOCKS_CAP, WHAT_CAP } from "../hand/step.js";
import { dictatedPhrase } from "../hand/typedInstruction.js";

import type { MonitorDefinition } from "./registry.js";
import type { MonitorSubject } from "./types.js";

/** What a sign-in card says after the plan's address. */
const SIGN_IN_CLOSE = " — paste the copied command into your terminal";

/**
 * What a repair card's sentence opens with. The owner's step is asking for the repair on the card itself: a steer
 * spoken with the card open reaches the chair naming the card, and the owner speaks only there and on the Queue. So
 * the card never dictates words to type into a session, which the posting form refuses
 * (`../hand/typedInstruction.ts`), and never names the fleet as the actor (`../hand/step.ts`'s `fleetActorPhrase`).
 */
const REPAIR_OPENING = "Ask on this card for ";

/**
 * What the register card's sentence opens with: the repair to ask for. The chair is the one session still running to
 * make it — every new seat refuses to boot while the register does not read.
 */
const REGISTER_OPENING = `${REPAIR_OPENING}a plans register repair — `;

/** The register card's `unblocks`: what stands still until it reads, said no wider than the gate makes it. */
const REGISTER_UNBLOCKS =
  "Every new Claude session refuses to start until the plans register reads again, because the usage limit you set on each plan cannot be read";

/** What a repair card's sentence closes with, after the plan's name. */
const REPAIR_CLOSE = ", so the plan works again";

/**
 * The name the card's sentence carries when every name built from the plan's own data reads as dictated words. The
 * card still says which plan: its `unblocks` opens with the alias, and a sign-in's copied command carries the store
 * and the address.
 */
const DATA_FREE_NAME = "the Claude account this card names";

/**
 * The sign-in card's sentence when no name built from the plan's data passes — worded so it does NOT read as a
 * sign-in (`../hand/decision.ts`'s `isSignIn`). A sign-in sentence names the address it signs in with
 * (`../hand/planSignIn.ts`), which this one cannot carry, and its every word is checked as a registered alias: a plan
 * aliased `account` would refuse "Sign in to the Claude account …" for want of the very address that tripped the
 * dictated-words rule. The copied command still signs the plan in.
 */
const DATA_FREE_SIGN_IN = `Paste the copied command into your terminal, so ${DATA_FREE_NAME} works again`;

/**
 * Who the card may name, best first: the address with the alias in brackets while the cap leaves room, then the
 * address alone. A row caching no address is named by its store directory instead, never the alias alone, which
 * would make the owner guess which account it is (`../hand/planSignIn.ts`; the plans skill: where the register maps
 * no account, name the store).
 *
 * @param subject the faulted plan
 * @param room how many characters the name may take
 * @returns the candidate names, each fitted to the room
 */
function planNames({ subject, room }: { subject: MonitorSubject; room: number }): readonly string[] {
  // Fitted HERE, never by cutting the whole sentence: a register's address or store path is unbounded, and a sentence
  // cut inside the name loses the half that says what the step is for, which the register refuses — so one long row
  // would cost its plan its card and hold every other plan's settling. The copied command
  // still carries the whole address.
  if (subject.email === undefined) {
    return [fitLine({ cap: room, text: `the Claude store ${String(subject.claudeStoreDir)}` })];
  }
  const short = fitLine({ cap: room, text: `${subject.email} on Claude` });
  const named = `${subject.email} on Claude (${subject.id})`;
  if (named.length <= room) {
    return [named, short];
  }
  return [short];
}

/**
 * The first sentence naming the plan that the posting form's dictated-words rule passes, or `undefined` when every
 * name built from the plan's data trips it.
 *
 * A name is the plan's own DATA — an address, an alias, a store path — and a store such as `…/type "x"` reads as
 * words dictated for the owner to type (`../hand/typedInstruction.ts`). That rule is right about authored words,
 * and this monitor declares no `plainWhat` for `./card.ts` to fall back on, so a sentence it refuses would cost the
 * plan its card. So each candidate is judged as the FINISHED sentence, by the rule's own criterion, and the caller
 * names the plan by {@link DATA_FREE_NAME} instead of losing the card.
 *
 * @param opening the authored words before the name
 * @param close the authored words after it
 * @param subject the faulted plan
 * @returns the sentence, never longer than the cap, or `undefined` when no candidate passes
 */
function namedSentence({
  close,
  opening,
  subject,
}: {
  close: string;
  opening: string;
  subject: MonitorSubject;
}): string | undefined {
  for (const name of planNames({ room: WHAT_CAP - opening.length - close.length, subject })) {
    const sentence = fitLine({ cap: WHAT_CAP, text: `${opening}${name}${close}` });
    if (dictatedPhrase({ text: sentence }) === undefined) {
      return sentence;
    }
  }
  return undefined;
}

/**
 * The card's one sentence: the owner's sign-in when the fault is one, else the repair no seat has started yet, asked
 * for on the card.
 *
 * @param subject the faulted plan, whose `claudeFault` decides the step
 * @returns the sentence, never longer than the cap
 */
function claudeWhat({ subject }: { subject: MonitorSubject }): string {
  if (subject.claudeRegisterFault !== undefined) {
    return fitLine({ cap: WHAT_CAP, text: `${REGISTER_OPENING}${subject.label}` });
  }
  const code = subject.claudeFault;
  if (code === undefined || isSignInFault({ code })) {
    const opening = subject.email === undefined ? "Sign in to " : "Sign in as ";
    const sentence = namedSentence({ close: SIGN_IN_CLOSE, opening, subject });
    if (sentence === undefined) {
      return DATA_FREE_SIGN_IN;
    }
    return sentence;
  }
  const repair = code === "USAGE_SHAPE_CHANGED" ? "a usage reader fix for " : "a new setup token for ";
  const opening = `${REPAIR_OPENING}${repair}`;
  const sentence = namedSentence({ close: REPAIR_CLOSE, opening, subject });
  if (sentence === undefined) {
    return `${opening}${DATA_FREE_NAME}${REPAIR_CLOSE}`;
  }
  return sentence;
}

/**
 * The card's `where`. One sentence, read as a sign-in for its noun "sign-in" (`../hand/decision.ts`'s `isSignIn`), so
 * every word of it is checked as a registered plan's alias — which is why it is declared authored below.
 */
const CARD_WHERE =
  "Your own terminal for a sign-in, or this card on the Queue for a repair — the card clears when a probe reads the plan";

/** The fixed words a sign-in sentence is built from around the plan's name, each declared only where it appears. */
const SIGN_IN_FRAGMENTS: readonly string[] = [
  "Sign in as ",
  "Sign in to ",
  " on Claude",
  "the Claude store ",
  SIGN_IN_CLOSE,
];

/**
 * The fixed words this card writes into its sign-in sentences, so the hand register never reads one of them as a
 * registered plan's alias (`../hand/planSignIn.ts`): the `where` always, and the sign-in `what`'s own fixed words only
 * when that `what` is a sign-in and carries them. Never built from the plan's address, alias or store, so a sentence
 * that really names a plan by its alias is still refused.
 *
 * @param subject the faulted plan, whose `what` decides which fragments it holds
 * @returns the fixed fragments, in no particular order
 */
function claudeAuthoredSignInText({ subject }: { subject: MonitorSubject }): readonly string[] {
  const what = claudeWhat({ subject });
  if (!isSignIn({ what })) {
    return [CARD_WHERE];
  }
  return [CARD_WHERE, ...SIGN_IN_FRAGMENTS.filter((fragment) => what.includes(fragment))];
}

/** The half of the card's `unblocks` that says what doing nothing costs, kept whole. */
const UNBLOCKS_CLOSE = ". Routing skips the plan, so its paid usage goes unspent until a probe finds it working";

/**
 * What the card says is waiting on the owner: which plan, what is wrong, and since when — the failure fitted, never the
 * close.
 *
 * @param subject the faulted plan, whose `label` says what failed
 * @returns the line, fitted to the register's cap
 */
function claudeUnblocks({ subject }: { subject: MonitorSubject }): string {
  if (subject.claudeRegisterFault !== undefined) {
    return fitLine({ cap: UNBLOCKS_CAP, text: REGISTER_UNBLOCKS });
  }
  const room = UNBLOCKS_CAP - UNBLOCKS_CLOSE.length;
  const failure = `${subject.id}: ${subject.label}`.replaceAll(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  return `${fitLine({ cap: room, text: failure }).replace(/[\s;:,.]+$/, "")}${UNBLOCKS_CLOSE}`;
}

/**
 * `claude-plan-unusable`: one floating work card per unpaused Claude plan its last probe found unusable, and one for
 * the plans register when it does not read.
 */
export const CLAUDE_PLAN_UNUSABLE: MonitorDefinition = {
  blurb:
    "A registered Claude plan's last probe found it signed out, not set up on this machine, or failing — one card per plan; or the plans register itself does not read — one card for it.",
  context: "work",
  floats: true,
  id: "claude-plan-unusable",
  keepsNoteUp: true,
  perSubject: true,
  prefix: "claude",
  resolves:
    "the plan's next probe reads its usage, or the owner pauses the plan; the owner's Done holds the card until a probe re-tests it — and a register card, the next measured pass that reads the register",
  source:
    "the plan register's unpaused Claude rows (a read that fails is the register card), the store's claude-plan-probes row (what `claude gauge`, `claude watch` or the pre-spawn routing gate last probed), and the hand register",
  unblocks: ({ subject }) => claudeUnblocks({ subject }),
  what: ({ subject }) => claudeWhat({ subject }),
  where: CARD_WHERE,
  authoredSignInText: ({ subject }) => claudeAuthoredSignInText({ subject }),
};
