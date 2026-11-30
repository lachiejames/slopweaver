/**
 * The reading `slopweaver profile steers` prints and the Alignment page's Slack chart draws, assembled from the kind
 * registry and the folded verdict journal in `./steerKinds.ts`: one trail per kind, the read and unread counts over the
 * same turns, and every source that did not read whole (a gap) kept apart from one never recorded (an absence). Pure.
 */
import type { OwnerUtterance } from "./ownerWords.js";
import {
  foldSteerVerdicts,
  quoteIsVerbatim,
  SLACK_STEER_KINDS,
  STEER_RESIDUE,
  type StandingVerdict,
  type SteerKind,
  type SteerSays,
  type SteerVerdict,
  unreadSteerCandidates,
} from "./steerKinds.js";
import { withoutRelayTwins } from "./steerRelayTwins.js";

/** One point on a kind's chart: a turn of the owner's, and the words about that kind. */
export interface SteerPoint {
  readonly anchor: string;
  readonly atIso: string;
  readonly says: SteerSays;
  readonly quote: string;
  /** The turn whole; absent when its record did not read this time (a gap names why), where the anchor may. */
  readonly text?: string | undefined;
}

/** One kind's chart. */
interface SteerKindTrail {
  readonly kind: string;
  readonly title: string;
  /** Oldest first. */
  readonly points: readonly SteerPoint[];
  /** The last turn that corrected it, or absent when none has. */
  readonly lastCorrectedIso?: string | undefined;
  /** The last turn of the owner's saying it stopped AFTER the last correction, or absent — open until one does. */
  readonly stoppedIso?: string | undefined;
}

/** What `profile steers` reports. */
export interface SteerKindsReading {
  readonly observedAtIso: string;
  readonly surface: "slack";
  readonly sinceIso: string;
  readonly kinds: readonly SteerKindTrail[];
  /** Turns inside the window read, cued or not. */
  readonly read: number;
  /** Cued turns inside the window nobody has read yet — what a zero on a chart may be hiding. */
  readonly unread: number;
  readonly unparsed: readonly number[];
  /** Every source that would not read whole — what a reader should warn on. */
  readonly gaps: readonly string[];
  /**
   * Every source never recorded at all (no supervisor chain, no bot handles declared): what the reading could not
   * include, said so the reading is not taken as complete, but no failure — a fresh home holds these by design.
   */
  readonly absences: readonly string[];
  readonly residue: readonly string[];
}

/**
 * One kind's trail: every drawn verdict on it as a point in time order, relay twins folded, the last correction, and
 * the owner's word that it stopped when that came after it.
 *
 * @param drawn the standing verdicts inside the window whose quote the turn still holds
 * @param kind the kind and its title
 * @param textOf each turn's whole text by anchor
 * @returns the trail
 */
function kindTrail({
  drawn,
  kind,
  textOf,
}: {
  drawn: readonly StandingVerdict[];
  kind: SteerKind;
  textOf: ReadonlyMap<string, string>;
}): SteerKindTrail {
  const judged = drawn
    .filter((verdict) => verdict.kind === kind.id)
    .map((verdict): SteerPoint => ({
      anchor: verdict.anchor,
      atIso: verdict.turnAtIso,
      quote: verdict.quote,
      says: verdict.says,
      text: textOf.get(verdict.anchor),
    }));
  const points = withoutRelayTwins({ points: judged }).toSorted((left, right) => left.atIso.localeCompare(right.atIso));
  const lastCorrectedIso = points.findLast((point) => point.says === "corrects")?.atIso;
  const stopped = points.filter(
    (point) => point.says === "stopped" && (lastCorrectedIso === undefined || point.atIso > lastCorrectedIso),
  );
  return { kind: kind.id, lastCorrectedIso, points, stoppedIso: stopped.at(-1)?.atIso, title: kind.title };
}

/**
 * The reading the page draws: one trail per kind, every standing verdict on a turn inside the window a point on it,
 * and the read and unread counts over the same turns. A verdict whose quote the turn no longer holds verbatim — the
 * journal is a file another process could write — is named under the gaps and never drawn.
 *
 * @param utterances the owner's turns inside the window
 * @param verdicts the journal in order
 * @param unparsed journal lines that would not read
 * @param gaps every source that did not read whole
 * @param absences every source never recorded, carried through unjudged
 * @param sinceIso the window's floor
 * @param nowIso the instant read at
 * @param botHandles the bot's own Slack handles, as the install's profile records them
 * @returns the reading
 */
export function steerKindsReading({
  utterances,
  verdicts,
  unparsed,
  gaps,
  absences,
  sinceIso,
  nowIso,
  botHandles,
}: {
  utterances: readonly OwnerUtterance[];
  verdicts: readonly SteerVerdict[];
  unparsed: readonly number[];
  gaps: readonly string[];
  absences: readonly string[];
  sinceIso: string;
  nowIso: string;
  botHandles: readonly string[];
}): SteerKindsReading {
  const { read, standing } = foldSteerVerdicts({ verdicts });
  const textOf = new Map(utterances.map((one) => [one.anchor, one.text]));
  const inWindow = standing.filter((verdict) => verdict.turnAtIso >= sinceIso && verdict.turnAtIso <= nowIso);
  const unheld = inWindow.filter((verdict) => {
    const text = textOf.get(verdict.anchor);
    return text !== undefined && !quoteIsVerbatim({ quote: verdict.quote, text });
  });
  const drawn = inWindow.filter((verdict) => !unheld.includes(verdict));
  const kinds = SLACK_STEER_KINDS.map((kind) => kindTrail({ drawn, kind, textOf }));
  const unheldGaps = unheld.map(
    (verdict) => `journal: ${verdict.anchor} no longer holds the ${verdict.kind} quote verbatim, so it is not drawn`,
  );
  return {
    absences,
    gaps: [...gaps, ...unheldGaps],
    kinds,
    observedAtIso: nowIso,
    read: utterances.filter((one) => read.has(one.anchor)).length,
    residue: STEER_RESIDUE,
    sinceIso,
    surface: "slack",
    unparsed,
    unread: unreadSteerCandidates({ botHandles, read, utterances }).length,
  };
}
