/**
 * The one sentence a seat started on a console relay's row reads before anything else: open nothing under the talk
 * turns or attachments folders, and no other relay row's doc.
 *
 * A relay row's ask names the picture the voice kept for the turn, `<home>/talk/turns/<turnId>.webp`
 * (`../talk/relayAskText.ts`'s `pictureClause`), and a long quote names the turn file beside it. Those paths are for
 * the supervisor, which opens the picture as it would a screenshot the owner pasted (`../talk/relayPicture.ts`, and
 * `docs/security/voice-relays-and-retention.md`). Observed: a seat spawned on a relay row opened its turn file and its
 * picture before the supervisor's brief arrived, because the row's doc carries both paths and nothing told the seat
 * not to. The row keeps the paths, since the supervisor reads them, and every surface a seat reads first carries this
 * sentence: the pickup line, the row's own body, and the `handover start` and `handover resume` recaps.
 *
 * An instruction, not a read denial: nothing here makes a read of those folders impossible. Pure, and imports nothing,
 * so the transcript reader that recognises a fenced pickup line pulls in no relay code.
 */

/**
 * The sentence itself, one fact per sentence and no backtick, because the pickup line it prefixes is typed into a
 * live surface (`../transcripts/spawnPickupLine.ts` says why a backtick there is a hazard).
 */
export const RELAY_SEAT_FENCE =
  "This row was relayed from the console. A seat started on it opens nothing under $SLOPWEAVER_HOME/talk/turns or " +
  "$SLOPWEAVER_HOME/talk/attachments, even where its doc names a path there. It opens no other relay row's doc " +
  "either. The supervisor's brief carries what the work needs.";

/** The scheme a relay row's anchor opens with, as `../talk/relayDraft.ts` writes it. */
const RELAY_ANCHOR_PREFIX = "talk:";

/**
 * Whether a row's `anchor:` marks it a console relay's row, judged by its `talk:` prefix alone, ignoring case and edge
 * blanks. A malformed turn id still counts, so a safety sentence errs toward being printed. `talk-call:` does not
 * start with `talk:`, so a call's anchor is never read as one.
 *
 * @param anchor the row's `anchor:`, absent when it declares none
 * @returns true for a relay row's anchor
 */
export function isRelayRowAnchor({ anchor }: { anchor: string | undefined }): boolean {
  if (anchor === undefined) {
    return false;
  }
  return anchor.trim().toLowerCase().startsWith(RELAY_ANCHOR_PREFIX);
}

/**
 * A seat-facing instruction with {@link RELAY_SEAT_FENCE} in front of it when the row is a relay's, else unchanged.
 *
 * @param anchor the row's `anchor:`, which decides whether the sentence leads
 * @param text the instruction a seat is sent
 * @returns the instruction, led by the sentence on a relay row
 */
export function withRelaySeatFence({ anchor, text }: { anchor: string | undefined; text: string }): string {
  if (!isRelayRowAnchor({ anchor })) {
    return text;
  }
  return `${RELAY_SEAT_FENCE} ${text}`;
}
