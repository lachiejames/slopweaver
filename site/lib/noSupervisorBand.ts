/**
 * The Fleet page's band for a fleet with no supervisor it can confirm, off one `session watch` reading. Pure.
 *
 * No row marked `manager` cannot by itself tell a fleet with no supervisor from one whose recorded chair simply has no
 * row in the reading, so the band reads the verb's own word for the pin record (`supervisorPin`, the strict read every
 * row's mark came from) and fires on three arms, each named on its second line:
 *
 * - **no pin record**: nobody holds the pin (`src/supervisor/authority.ts`), so the headline says exactly that;
 * - **pin record unreadable**: who holds it is not known, so the headline says it could not be confirmed;
 * - **recorded, but not seen**: the record names a session, no row is it, and every row could be told — a row the verb
 *   could not match (`manager` unread) might be the chair, so then nothing is drawn. The reading reads no process
 *   table, so it says the chair was not among the sessions it saw, never that it is not running.
 *
 * The record alone decides; cmux's pin flag and a `/slopweaver:supervisor` title never enter here. The band
 * POINTS at the desktop app's Recovery press and never presses it: the console is read-only, and Recovery is the
 * shell's (`desktop/src/fleetPage.ts`, `desktop/src/trayMenu.ts`).
 */
import type { Seats } from "../components/live/readNow";

/** Which arm fired. */
export type NoSupervisorArm = "no-pin-record" | "pin-record-unreadable" | "recorded-chair-not-seen";

/** The band's words: a headline, the arm in plain words, and where Recovery is. */
export interface NoSupervisorBand {
  readonly arm: NoSupervisorArm;
  readonly headline: string;
  readonly why: string;
  readonly pointer: string;
}

/** Where the owner presses Recovery, which opens a supervisor; the page itself never presses it. */
const RECOVERY_POINTER = "Press Recovery in the Slopweaver menu bar menu, or on its Sessions page, to open one.";

/** The headline for the two arms where a supervisor may exist but could not be confirmed. */
const UNCONFIRMED_HEADLINE = "The supervisor could not be confirmed.";

/**
 * The band for one seats reading, or `undefined` when a supervisor is confirmed, could be among the rows, or the
 * reading predates the field.
 *
 * @param seats the `session watch` reading the Fleet page's cards come off
 * @returns the band's words, or `undefined` when nothing should be drawn
 */
export function noSupervisorBandOf({
  seats,
}: {
  seats: Pick<Seats, "rows" | "supervisorPin">;
}): NoSupervisorBand | undefined {
  if (seats.supervisorPin === "absent") {
    return {
      arm: "no-pin-record",
      headline: "No supervisor holds the pin.",
      pointer: RECOVERY_POINTER,
      why: "No pin record.",
    };
  }
  if (seats.supervisorPin === "unreadable") {
    return {
      arm: "pin-record-unreadable",
      headline: UNCONFIRMED_HEADLINE,
      pointer: RECOVERY_POINTER,
      why: "Pin record unreadable.",
    };
  }
  if (seats.supervisorPin === undefined) {
    return undefined;
  }
  const seen = seats.rows.some((row) => row.manager === true);
  const undecided = seats.rows.some((row) => row.manager === undefined);
  if (seen || undecided) {
    return undefined;
  }
  return {
    arm: "recorded-chair-not-seen",
    headline: UNCONFIRMED_HEADLINE,
    pointer: RECOVERY_POINTER,
    why: "The recorded chair is not among the sessions this reading saw.",
  };
}
