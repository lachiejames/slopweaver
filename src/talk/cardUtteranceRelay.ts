/**
 * The relay half of `./cardUtterance.ts` — pure: which relay lines of a call carried which of the owner's utterances.
 *
 * A relay carries every word the owner said since the relay before it (`site/lib/heardOver.ts`), and the page resets
 * that window before it writes the relay's first line (`site/components/voice/relayAttempt.ts`). So a relay is placed
 * at its first line, and the window it heard opens at the first line of the relay before it.
 *
 * ## A relay that heard two cards vouches for neither through the transcript
 *
 * The voice's judgement that the owner's words answer a card is one bit for everything the relay heard. When the
 * relay heard words the owner began over another card too, that bit cannot be laid on any one utterance: MEASURED,
 * the owner typed "yes to all three as leaned" over one ask, the voice's relay of it timed out twice, the Queue moved
 * on, and the owner typed "yeah had some heavy load for a minute there" over the next ask. The third attempt heard
 * both, named the open ask and judged it answered; its post failed, and `talk transcript` landed the passing remark as
 * the owner's ruling on an ask with three options they had not picked between. {@link relayCarriesOtherCard} is that
 * test, and only the transcript's `answered` reads it: a relay that posts still lands its own card
 * (`../cli/commands/talk/relayCardLand.ts`), which is the page's stated residue.
 */
import type { CallEntry } from "./callRecord.js";

/** One relay line of a call, as coverage reads it. */
export interface RelayMark {
  readonly about: string;
  /** Whether the voice judged the words it heard an answer to `about`, read off its first line. */
  readonly answersCard: boolean;
  /** The other cards the voice judged the words it heard answer, which `talk relay` landed itself. */
  readonly alsoAnswers: readonly string[];
  readonly atMs: number;
  /** When the relay before this one began — the window it heard opens just after — or `undefined` for the first. */
  readonly afterMs: number | undefined;
  /** What it heard, in {@link spokenForm}. */
  readonly heard: string;
  readonly turnId: string;
}

/** One stretch of the owner's speech over a card, finished or not, as a relay's window reads it. */
export interface RelayHeardGroup {
  readonly cardKey: string;
  readonly startMs: number;
  /** The stretch's normalised words. */
  readonly words: string;
}

/**
 * Words as the relay's gate log and the transcript can both spell them: case folded — compatibility forms joined,
 * upper-cased then lower-cased so a letter with two lower forms (ß, a final sigma) reads one way — no
 * apostrophe or other punctuation, single spaces, padded with one space each side so a containment test matches whole words only.
 *
 * @param text the words as one of the two wrote them
 * @returns the comparable form
 */
function spokenForm({ text }: { text: string }): string {
  return ` ${text
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase()
    .replace(/\u03c2/gu, "\u03c3")
    .replace(/['\u2019]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

/**
 * Each relay turn of a call, placed once at its FIRST line: every later state of a turn repeats what it heard when it
 * began, so placing it at a later one would let it cover speech it never heard.
 *
 * @param entries the call's lines that parsed, in file order
 * @returns one mark per relay turn, in the order the turns began, each knowing when the one before it began
 */
export function relayMarks({ entries }: { entries: readonly CallEntry[] }): readonly RelayMark[] {
  const first = new Map<string, Omit<RelayMark, "afterMs">>();
  for (const entry of entries) {
    if (entry.kind !== "relay" || entry.turnId === null) {
      continue;
    }
    const atMs = Date.parse(entry.atIso);
    // A line written before a relay named other cards names none.
    const { alsoAnswers = [] } = entry;
    const held = first.get(entry.turnId);
    if (held === undefined || atMs < held.atMs) {
      first.set(entry.turnId, {
        about: entry.about,
        alsoAnswers,
        answersCard: entry.answersCard === true,
        atMs,
        heard: spokenForm({ text: entry.heard }),
        turnId: entry.turnId,
      });
    }
  }
  const ordered = [...first.values()].toSorted((a, b) => a.atMs - b.atMs);
  return ordered.map((mark, index) => ({ ...mark, afterMs: index === 0 ? undefined : ordered[index - 1]!.atMs }));
}

/**
 * The relays that carried one utterance. A relay covers an utterance begun before it whose words it heard: a relay
 * can carry several utterances, and one about no card carried words begun over more than one.
 * Whatever card a relay is about, it covers only words it heard: one that heard other words
 * carried none of these, and pointing them at its row would leave them on no work row at all.
 *
 * @param relays the call's relay lines
 * @param cardKey the card open when the utterance began
 * @param startMs when the utterance began
 * @param words the utterance's normalised words
 * @returns the covering relays, in file order
 */
export function coveringRelays({
  relays,
  cardKey,
  startMs,
  words,
}: {
  relays: readonly RelayMark[];
  cardKey: string;
  startMs: number;
  words: string;
}): readonly RelayMark[] {
  const said = spokenForm({ text: words });
  if (said.trim() === "") {
    return [];
  }
  return relays.filter(
    (relay) =>
      relay.atMs >= startMs &&
      (relay.about === "" || relay.about === cardKey || relay.alsoAnswers.includes(cardKey)) &&
      relay.heard.includes(said),
  );
}

/**
 * Whether a relay heard, inside its own window, words the owner began over a card other than this one: a stretch
 * begun after the relay before it, no later than this relay, whose words it heard. Words begun over no card are not
 * passed here, so they never compete — as `site/lib/heardOver.ts`'s `relayAbout` reads them.
 *
 * @param relay the relay judged an answer to `cardKey`
 * @param cardKey the card the utterance under judgement began over
 * @param groups every stretch the owner began over a card, finished or not — one not yet closed may be the other card
 * @returns `true` when the relay heard another card's words, so its judgement names no one utterance
 */
export function relayCarriesOtherCard({
  relay,
  cardKey,
  groups,
}: {
  relay: RelayMark;
  cardKey: string;
  groups: readonly RelayHeardGroup[];
}): boolean {
  return groups.some((group) => {
    if (group.cardKey === cardKey || group.startMs > relay.atMs) {
      return false;
    }
    if (relay.afterMs !== undefined && group.startMs <= relay.afterMs) {
      return false;
    }
    const said = spokenForm({ text: group.words });
    return said.trim() !== "" && relay.heard.includes(said);
  });
}

/**
 * The relay turns whose latest line is still `sending` — posted, with no answer written yet.
 *
 * @param entries the call's lines that parsed, in file order
 * @returns the turn ids
 */
export function sendingTurns({ entries }: { entries: readonly CallEntry[] }): ReadonlySet<string> {
  const latest = new Map<string, { atMs: number; outcome: string }>();
  for (const entry of entries) {
    if (entry.kind !== "relay" || entry.turnId === null) {
      continue;
    }
    const atMs = Date.parse(entry.atIso);
    const held = latest.get(entry.turnId);
    if (held === undefined || atMs >= held.atMs) {
      latest.set(entry.turnId, { atMs, outcome: entry.outcome });
    }
  }
  return new Set([...latest].filter(([, line]) => line.outcome === "sending").map(([turnId]) => turnId));
}
