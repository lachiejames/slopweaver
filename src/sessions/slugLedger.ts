/**
 * The session ledger's events for a decision about ONE slug, where a line that will not read could be that slug's.
 *
 * `parseSessionLog` skips a malformed line so one torn append cannot make the whole ledger unreadable, and most
 * readers want exactly that. A decision that opens a session cannot: a skipped line that was the slug's newest
 * `spawned` row reads as "this slug has no session", and a spawn or a wake would open a second one beside it.
 *
 * So a line that will not read refuses the decision unless it provably cannot touch the slug's rows. That proof is
 * its `sessionKey`, and only its `sessionKey`: the fold files every event under its own key (`./session.ts`'s
 * `pushRow`, and `rowIndexesByKey.get(event.sessionKey)` for `noted`, `resumed` and `closed`), and every slug decision
 * reads only a row keyed by the slug itself (`./sessionRow.ts`: `row.sessionKey === slug`). A line carrying a whole
 * `sessionKey` that is not the slug is therefore skipped; one torn before its key, through it, or naming the slug
 * refuses. A whole `slug` field proves nothing — `noted`, `resumed` and `closed` carry none, and the key decides.
 *
 * The cost, stated: such a line stays in the append-only ledger, so every spawn and wake refuses until it is repaired.
 * The refusal names the file and the line so the repair is one edit, and a run with no torn line is never touched.
 */
import { err, ok, type Result } from "#lib/result.js";

import { parseSessionLog, type SessionEvent } from "./session.js";

/** A `"sessionKey"` field with its whole JSON string value, as `JSON.stringify` writes it. */
const SESSION_KEY_FIELD = /"sessionKey":("(?:[^"\\]|\\.)*")/gu;

/**
 * Every session key a ledger line carries whole, read off its text so a torn line still answers when its key survived.
 * A value that will not parse — an invalid escape in a corrupted line — names no key.
 *
 * @param line one raw ledger line
 * @returns the whole `sessionKey` values the line carries, empty when it carries none
 */
function wholeSessionKeys({ line }: { line: string }): readonly string[] {
  const keys: string[] = [];
  for (const match of line.matchAll(SESSION_KEY_FIELD)) {
    let value: unknown;
    try {
      value = JSON.parse(match[1]!);
    } catch {
      continue;
    }
    if (typeof value === "string") {
      keys.push(value);
    }
  }
  return keys;
}

/**
 * Whether an unreadable line provably belongs to another session: it carries a whole key, and none is the slug.
 *
 * @param line one raw ledger line that did not read
 * @param slug the handover slug the decision is about
 * @returns true only when the line cannot touch a row keyed by the slug
 */
function provablyAnotherSession({ line, slug }: { line: string; slug: string }): boolean {
  const keys = wholeSessionKeys({ line });
  return keys.length > 0 && !keys.includes(slug);
}

/**
 * The ledger's readable events, or a refusal naming every unreadable line that is, or may be, the slug's.
 *
 * @param text the ledger's raw text, `""` for a ledger not yet written
 * @param slug the handover slug the decision is about
 * @param question what the decision needs the ledger for, named in the refusal
 * @returns every readable event in file order, or why the slug's own rows cannot be trusted
 */
export function slugLedgerEvents({
  text,
  slug,
  question,
}: {
  text: string;
  slug: string;
  question: string;
}): Result<readonly SessionEvent[]> {
  const parsed = parseSessionLog({ text });
  const lines = text.split("\n");
  const unsafe = parsed.unreadable.filter(
    (lineNumber) => !provablyAnotherSession({ line: lines[lineNumber - 1]!, slug }),
  );
  if (unsafe.length > 0) {
    const which = unsafe.map((lineNumber) => String(lineNumber)).join(", ");
    return err([
      `session ledger line ${which} will not read and may be ${slug}'s, so ${question} is unknown — ` +
        `repair or remove that line of sessions/sessions.jsonl under the state home`,
    ]);
  }
  return ok(parsed.events);
}
