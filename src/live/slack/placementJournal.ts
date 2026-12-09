/**
 * The placement journal: what every guarded Slack post's read-back found, and every repair it set out to make.
 *
 * Two kinds of row, the supersession journal's shape (`../turn/supersession/journal.ts`) for the same reason. A
 * REPAIR is irreversible — it deletes a message somebody may already have seen — so its INTENT is written before
 * the delete or the cross-link, and an intent with no matching result is a process that died mid-repair, visible
 * as one. Every post then ends in one RESULT row naming the message's FINAL identity: the repost when it moved,
 * the original otherwise. That second half is what makes this the register `slack followup` reads: the bot's own
 * messages, where they actually are, and which thread to re-read for a reply.
 *
 * The journal is the `slack-placements` ledger (`placementJournalPortOver` below), never a file: a row names a channel,
 * a thread and message timestamps, and the bot reads none of the ledger tables. An append that is refused returns the
 * port's typed error, which the guard answers as an outcome rather than letting it escape a send that already landed; the
 * read is tolerant line by line and reports what it skipped. A row is durable before the call returns, so an intent row
 * is stored before the irreversible act it precedes.
 */
import { z } from "zod";

import { err, ok, type Result } from "#lib/result.js";

import type { PlacedMessageRef, PlacementOutcome, SlackPlacementAddress } from "../../outbound/slack/placement.js";
import {
  forEachLedgerPage,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import { type PlacementJournalError, PlacementJournalErrors } from "./placementErrors.js";
import { placementImportFiles } from "./placementHomeImport.js";

/** The journal's schema version. Bumped when a row's SHAPE changes, never when a value is added. */
export const PLACEMENT_SCHEMA_VERSION = 1;

/** The repair a mismatch called for: move an unengaged message, or link to an engaged one from where it belonged. */
export type PlacementRepairAct = "delete-and-repost" | "cross-link";

/** The intent row: a read-back found a misplaced post and this repair is about to run. */
interface PlacementRepairIntent {
  readonly kind: "placement-repair-intended";
  readonly schemaVersion: number;
  readonly tsIso: string;
  readonly posted: PlacedMessageRef;
  readonly intended: SlackPlacementAddress;
  readonly act: PlacementRepairAct;
  /** The non-self replies the engagement read found; empty for a move. */
  readonly engagement: readonly string[];
  readonly detail: string;
}

/** The result row: the one outcome a guarded post ended in, and where its message finally is. */
export interface PlacementSettled {
  readonly kind: "placement-settled";
  readonly schemaVersion: number;
  readonly tsIso: string;
  /** Which post method the guard wrapped, e.g. `postAssistantMessage`. */
  readonly surface: string;
  readonly intended: SlackPlacementAddress;
  readonly outcome: PlacementOutcome["kind"];
  /** The message as it finally stands: the repost for a move, the original otherwise. */
  readonly final: PlacedMessageRef;
  /**
   * The root of the thread {@link PlacementSettled.final} lives in, or its own ts when it is top level — the
   * thread a later re-read for replies opens. Absent when the read-back never saw the message.
   */
  readonly threadRoot?: string | undefined;
  /** Who Slack says posted it, off the read-back; absent when the read-back failed. */
  readonly botId?: string | undefined;
  readonly userId?: string | undefined;
  readonly detail?: string | undefined;
}

/** One row in the placement journal. */
export type PlacementJournalRow = PlacementRepairIntent | PlacementSettled;

const refSchema = z.object({ channel: z.string(), ts: z.string() });
const addressSchema = z.object({ channel: z.string(), threadTs: z.string().optional() });

const rowSchema = z.discriminatedUnion("kind", [
  z.object({
    act: z.enum(["delete-and-repost", "cross-link"]),
    detail: z.string(),
    engagement: z.array(z.string()),
    intended: addressSchema,
    kind: z.literal("placement-repair-intended"),
    posted: refSchema,
    schemaVersion: z.number(),
    tsIso: z.string(),
  }),
  z.object({
    botId: z.string().optional(),
    detail: z.string().optional(),
    final: refSchema,
    intended: addressSchema,
    kind: z.literal("placement-settled"),
    outcome: z.enum(["verified", "unverified", "moved", "held", "repair-failed"]),
    schemaVersion: z.number(),
    surface: z.string(),
    threadRoot: z.string().optional(),
    tsIso: z.string(),
    userId: z.string().optional(),
  }),
]);

/**
 * Parse one journal line, or `undefined` when it is not a row this version can read.
 *
 * @param line one line of the journal
 * @returns the row, or `undefined`
 */
function parsePlacementLine({ line }: { line: string }): PlacementJournalRow | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  const parsed = rowSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The placement journal: append one row, read every row back. */
export interface PlacementJournalPort {
  readonly append: (request: {
    readonly home: string;
    readonly row: PlacementJournalRow;
  }) => Promise<Result<void, PlacementJournalError>>;
  /** Every row in order, with the 1-indexed positions of the lines that would not parse. */
  readonly read: (request: { readonly home: string }) => Promise<
    Result<
      {
        readonly rows: readonly PlacementJournalRow[];
        readonly unreadable: readonly number[];
      },
      PlacementJournalError
    >
  >;
}

/** The failure factories the store plumbing is handed. */
const PLACEMENT_LEDGER_ERRORS = {
  alreadyAppended: ({ uniqueKey }: { uniqueKey: string; seq: number }): PlacementJournalError =>
    PlacementJournalErrors.rowRefused({ detail: `key ${uniqueKey} is already taken` }),
  importUnreadable: PlacementJournalErrors.importUnreadable,
  lineInvalid: PlacementJournalErrors.rowRefused,
  storeUnavailable: PlacementJournalErrors.storeUnavailable,
};

/**
 * The journal port over whichever ledger operations it is handed.
 *
 * @param ledger the `slack-placements` ledger's operations
 * @returns the port
 */
export function placementJournalPortOver({
  ledger,
}: {
  ledger: LedgerOperations<PlacementJournalError>;
}): PlacementJournalPort {
  return {
    append: async ({ home, row }) => {
      const appended = await ledger.append({ home, line: JSON.stringify(row), stream: "", uniqueKey: undefined });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
    read: async ({ home }) => {
      const rows: PlacementJournalRow[] = [];
      const unreadable: number[] = [];
      let position = 0;
      const visited = await forEachLedgerPage({
        home,
        ledger,
        pageSize: 1000,
        stream: undefined,
        visit: (page) => {
          for (const stored of page) {
            position += 1;
            const text = ledgerLineText({ line: stored.line });
            const row = text === undefined ? undefined : parsePlacementLine({ line: text });
            if (row !== undefined) {
              rows.push(row);
            } else if (text === undefined || text.trim() !== "") {
              unreadable.push(position);
            }
          }
        },
      });
      return visited.isErr() ? err(visited.error) : ok({ rows, unreadable });
    },
  };
}

/**
 * The production placement journal: the store the home selects, the old file imported once.
 *
 * @returns the port every guarded Slack post and every reader of the journal is handed
 */
export function placementJournalPort(): PlacementJournalPort {
  return placementJournalPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: PLACEMENT_LEDGER_ERRORS,
        importFiles: placementImportFiles,
        ledger: "slack-placements",
      }),
    }),
  });
}
