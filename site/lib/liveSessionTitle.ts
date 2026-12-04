/**
 * What the Machine tile calls one live process: the working card whose transcript it is, which the row opens; else
 * the title of ANY seat in the same `session watch` reading whose transcript it is, idle or needing input included,
 * drawn as plain text because no card exists to open; else `not-read`. Pure: the reading's seats and cards in.
 *
 * A row once read "title not read" for every seat that was not working at that instant, though the reading named it:
 * only working cards were looked at. A desktop-app seat joins by the transcript it bound at `handover start`
 * (`seatTranscriptIdOf`): the app's id for a session is not its transcript id and the app's wire never carries the
 * latter, so the seat writes the pair to the session ledger itself, app-confirmed. An app seat that has not bound one
 * — it never ran `handover start`, or the reading predates the binding — still reads `not-read`.
 */
import type { Seat } from "../components/live/readNow";
import { plainTitle, seatTranscriptIdOf, type WorkingSessionCard } from "./workingSessions";

/** The title the supervisor's seat carries wherever it is drawn. */
const SUPERVISOR_TITLE = "Supervisor";

/** How one live process is titled. */
export type LiveSessionTitle =
  | { readonly kind: "card"; readonly card: WorkingSessionCard }
  | { readonly kind: "seat"; readonly title: string }
  | { readonly kind: "not-read" };

/**
 * A seat's own title, as a card would take it: the supervisor is `Supervisor`, else the title the session gave itself,
 * else its workspace or app title made plain.
 *
 * @returns the title, or `undefined` when the seat carries none a reader can use
 */
function seatTitleOf({ seat }: { seat: Seat }): string | undefined {
  if (seat.manager === true) {
    return SUPERVISOR_TITLE;
  }
  const own = plainTitle({ title: seat.sessionTitle });
  if (own !== undefined) {
    return own;
  }
  return plainTitle({ title: seat.title });
}

/**
 * The title for the live process whose transcript id is `transcriptId`.
 *
 * @param transcriptId the Claude Code session id the process runs under
 * @param seats every seat in the reading, every signal
 * @param cards the working cards built off the same reading
 * @returns the card to open, a seat's plain title, or `not-read`
 */
export function liveSessionTitleOf({
  transcriptId,
  seats,
  cards,
}: {
  transcriptId: string;
  seats: readonly Seat[];
  cards: readonly WorkingSessionCard[];
}): LiveSessionTitle {
  const card = cards.find((each) => each.transcriptId === transcriptId);
  if (card !== undefined) {
    return { card, kind: "card" };
  }
  for (const seat of seats) {
    if (seatTranscriptIdOf({ seat }) !== transcriptId) {
      continue;
    }
    const title = seatTitleOf({ seat });
    if (title !== undefined) {
      return { kind: "seat", title };
    }
  }
  return { kind: "not-read" };
}
