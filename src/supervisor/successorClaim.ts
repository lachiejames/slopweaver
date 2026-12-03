/**
 * The successor claim: which desktop-app session last ran `cmux takeover` with the app vouching for it, and the
 * visible session inside it. The pure half; the file is `./successorClaimStore.ts`.
 *
 * ## Why a claim exists at all
 *
 * The first move of the chair from a cmux workspace to an app session cannot run from the app side. Every cmux read,
 * pin, unpin and close goes over the cmux socket, and cmux refuses any process it did not start, so an app-hosted
 * successor's `cmux takeover` stops at `CMUX_UNREADABLE` (`./takeoverSeat.ts`). The pinned cmux chair can read cmux,
 * so it runs the move instead (`cmux takeover --to app:<id>`, `../cli/commands/cmux/takeoverToApp.ts`). What that
 * chair cannot learn on its own is the vendor session inside the app session: the ledger row and the app's session
 * snapshot carry only the app's id. That vendor session is what the owner-turn receipts and the transcript are keyed
 * on, so the successor writes it down here, from its own detection, after the app has vouched that the process runs
 * the app session it claims (`../sessionHarness/appSessionOrigin.ts`).
 *
 * ## What a claim is not
 *
 * It is not the seat. Only the pin record and cmux's own pin are the seat; a claim names a candidate, and the verb that
 * reads it still resolves the app session live, binds it to one open ledger row whose doc is `role: supervisor`, reads
 * the sweep off the app's picture and counts the owner-turn receipts itself. The residue is the same as the pin
 * record's: another process under this home could write the file. It could name only a session that passes all of
 * those checks.
 */
import { isRecord } from "../lib/parsers.js";
import { isBareSessionId } from "../sessions/liveSessionStore.js";
import { parseVisibleSession, type VisibleSupervisorSession } from "./session.js";

/** One app session's claim to be the next chair. */
export interface AppSuccessorClaim {
  /** The desktop control plane's id for the claiming session, as the app vouched for it. */
  readonly appSessionId: string;
  /** The Claude Code session or Codex thread running inside it, as its own process detected it. */
  readonly session: VisibleSupervisorSession;
  /** When the claim was recorded. */
  readonly claimedAtIso: string;
}

/**
 * Parse a claim file's text: one object with exactly the three fields, each well formed, or nothing.
 *
 * @param text the file's contents
 * @returns the claim, or `undefined` for anything else
 */
export function parseAppSuccessorClaim({ text }: { text: string }): AppSuccessorClaim | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const { appSessionId, claimedAtIso } = parsed;
  const session = parseVisibleSession({ value: parsed["session"] });
  if (
    typeof appSessionId !== "string" ||
    !isBareSessionId({ sessionId: appSessionId }) ||
    typeof claimedAtIso !== "string" ||
    Number.isNaN(Date.parse(claimedAtIso)) ||
    session === undefined
  ) {
    return undefined;
  }
  return { appSessionId, claimedAtIso, session };
}
