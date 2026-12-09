/**
 * The effectful half of "is this group already carded": list the pins in the store's `gmail-triage-cards` register, read
 * each card row (and the row a `filed` one names) off the board, and hand `./triageCarded.ts` the decision.
 *
 * Every pin is decoded, because its key lives only inside it, but the board is read only for a pin whose key the
 * current inbox reading holds, and each slug at most once per scan. `readDerivedRowState` reads exactly one doc and
 * its journal, never the whole board (`../../handover/rowState.ts` carries the measurement).
 *
 * **It fails OPEN for carding and LOUD for the reader.** A store that will not list, or a pin that will not decode, is a
 * diagnostic and no skip: refusing would stop the firing carding anything, and a skip on unread state would hide mail.
 * No pins are no pins. This is a decision about CARDING, never a read of the retired directory — an outage never falls
 * back to it.
 */
import { readDerivedRowState } from "../../handover/rowState.js";
import { stateHomePaths } from "../../stateHome.js";
import { standingsByKey, type TriageCardStanding, type TriageRowRead, triageCardStanding } from "./triageCarded.js";
import type { GmailTriageCard, TriageCardPort } from "./triageCards.js";

/** Every key the pins say is carded or unreadable, and what the scan could not read. */
export interface TriageCardedKeysRead {
  /** One standing per key the current reading holds and some pin names. */
  readonly standingsByKey: ReadonlyMap<string, TriageCardStanding>;
  /** Lines naming unread residue — a store that would not list, a pin that would not decode, a card row missing or unreadable. */
  readonly diagnostics: readonly string[];
}

/** A board-row reader that reads each slug at most once — several cards may be filed into one ask. */
function memoisedRowReader({ home }: { home: string }): (args: { slug: string }) => TriageRowRead {
  const paths = stateHomePaths({ home });
  const rows = new Map<string, TriageRowRead>();
  return ({ slug }) => {
    const cached = rows.get(slug);
    if (cached !== undefined) {
      return cached;
    }
    const read = readDerivedRowState({ handoverDir: paths.handovers, runsDir: paths.runs, slug });
    rows.set(slug, read);
    return read;
  };
}

/** One pin's standing: its card row, and the row a `filed` one names, read once each and decided. */
function pinStanding({
  card,
  readRow,
}: {
  card: GmailTriageCard;
  readRow: (args: { slug: string }) => TriageRowRead;
}): TriageCardStanding {
  const row = readRow({ slug: card.slug });
  const filedInto = row.isOk() && row.value.settlement === "filed" ? row.value.settlementWitness : undefined;
  const witness = filedInto === undefined ? null : readRow({ slug: filedInto });
  return triageCardStanding({ card, row, witness });
}

/**
 * Read which of the current reading's keys a pinned card still stands open for.
 *
 * @param cards the store's pinned triage cards
 * @param home the state home the pins and the board live under
 * @param keys the group keys of the current inbox reading — a pin for any other key costs no board read
 * @returns one standing per pinned key, and the residue the scan could not read
 */
export async function readCardedKeys({
  cards,
  home,
  keys,
}: {
  readonly cards: TriageCardPort;
  readonly home: string;
  readonly keys: ReadonlySet<string>;
}): Promise<TriageCardedKeysRead> {
  const listed = await cards.listAll({ home });
  if (listed.isErr()) {
    const line = `the triage card pins did not list (${listed.error.message}), so no group reads as carded`;
    return { diagnostics: [line], standingsByKey: new Map() };
  }
  const diagnostics: string[] = [];
  const standings: TriageCardStanding[] = [];
  const readRow = memoisedRowReader({ home });
  for (const { slug, card } of listed.value) {
    if (card.isErr()) {
      diagnostics.push(`pin ${slug} did not read (${card.error.message}), so it cards nothing as already carded`);
    } else if (keys.has(card.value.key)) {
      standings.push(pinStanding({ card: card.value, readRow }));
    }
  }
  const byKey = standingsByKey({ standings });
  // Every unreadable pin is named, not only the one the fold kept: two damaged rows for one key are two repairs. A
  // MISSING row is named too — a pin outliving its card row is residue, and a doc path the reader cannot see (a
  // dangling link reads as absent) must not pass silently either.
  for (const standing of standings.filter((each) => each.reason === "unreadable" || each.reason === "missing")) {
    const kept = byKey.get(standing.key)!;
    const outcome = kept.carded ? `still carded by ${kept.slug}` : "carded again, never skipped on unread state";
    diagnostics.push(`${standing.key}: ${standing.line} — ${outcome}`);
  }
  return { diagnostics, standingsByKey: byKey };
}
