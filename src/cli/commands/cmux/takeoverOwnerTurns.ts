/**
 * `cmux takeover`'s owner-turn gate (a2), shared by the successor-run takeover (`./takeover.ts`) and the directed one
 * the pinned cmux chair runs for an app successor (`./takeoverToApp.ts`). Its own module so neither imports the other.
 */
import { slopweaverHome } from "../../../config.js";
import { hatchFor } from "../../../hatch/lookup.js";
import { hatchOpen } from "../../../hatch/open.js";
import { hatchRefusalLines } from "../../../hatch/render.js";
import { logger } from "../../../lib/logger.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";
import { OWNER_TURN_WINDOW_DAYS, unreadOwnerTurns } from "../supervisor/ownerTurnsRun.js";

/**
 * Gate (a2): refuse unless the session taking the seat has READ every owner turn of the last seven days.
 *
 * A chair that fills the fleet off a five-row window, while ready rows under the owner's stated outcomes sit
 * untouched, has not read what the owner expects; reading everything the owner said over the last week is what
 * makes its judgement good. Taking the pin is the moment a chair becomes the thing that decides what the fleet does,
 * so it is the moment the read is owed. On the directed path the receipts are the SUCCESSOR's, counted by the chair
 * handing over: the seat moves to the session that read them, whoever runs the verb.
 *
 * It costs one chain walk — measured 12–17 seconds over 119 chair transcripts on the owner's real install — paid
 * once per handover rather than once per tick.
 *
 * @param home the state home, or `undefined` for the resolved one
 * @param session the visible session taking the pin, whose receipts are counted
 * @param reader the app successor's label when the chair handing over counts its receipts; `undefined` when the session
 *   taking the pin counts its own, which prints the successor-run takeover's lines unchanged
 * @returns the refusal's lines, or `undefined` when the seat may move
 */
export function ownerTurnGate({
  home,
  session,
  reader,
}: {
  home: string | undefined;
  session: VisibleSupervisorSession;
  reader: string | undefined;
}): readonly string[] | undefined {
  const nowIso = new Date().toISOString();
  if (hatchOpen({ env: process.env, id: "unread-owner-turns", nowIso })) {
    return undefined;
  }
  const report = unreadOwnerTurns({
    days: OWNER_TURN_WINDOW_DAYS,
    home: resolvedHome({ home }),
    nowIso,
    session,
  });
  if (report.unreadable !== undefined) {
    return [`cmux takeover: refusing — the owner's turns could not be read: ${report.unreadable}`];
  }
  const named = ownerTurnWording({ reader });
  if (report.unread === 0) {
    logger.out({
      line: `cmux takeover: step 1b/6 — owner turns read${named.readBy}: all ${String(report.total)} since ${report.sinceIso}`,
    });
    return undefined;
  }
  return [
    ...hatchRefusalLines({
      detail: `${String(report.unread)} of ${String(report.total)} turn(s) since ${report.sinceIso} carry no receipt for ${named.receiptFor} (${String(report.unreadBytes)} bytes)`,
      hatch: hatchFor({ id: "unread-owner-turns" }),
    }),
    `Run \`slopweaver supervisor owner-turns\`${named.runIn} until it reports nothing left, then take the pin.`,
  ];
}

/** How gate (a2)'s lines name whose receipts they count: unchanged for the session itself, by label for an app successor. */
function ownerTurnWording({ reader }: { reader: string | undefined }): {
  readonly readBy: string;
  readonly receiptFor: string;
  readonly runIn: string;
} {
  if (reader === undefined) {
    return { readBy: "", receiptFor: "this session", runIn: "" };
  }
  return { readBy: ` by ${reader}`, receiptFor: reader, runIn: ` in ${reader}` };
}

/**
 * The state home the gates read, named rather than substituted inline.
 *
 * An `if` rather than `??`: `no-silent-fallback` refuses an operator standing in for an absent value, and
 * the absent case here is real — no `--home` means the resolved one.
 *
 * @param home the flag's value, when one was typed
 * @returns the home to read
 */
export function resolvedHome({ home }: { home: string | undefined }): string {
  if (home === undefined) {
    return slopweaverHome();
  }
  return home;
}
