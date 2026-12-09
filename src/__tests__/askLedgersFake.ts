/**
 * The three Slack ask ledgers over in-memory stores, for unit tests: the REAL ports (`src/live/ask/ports.ts`) and the
 * real orchestration over arrays standing in for `ledger_line` rows, with each ledger's own old file listed for the
 * one-time import exactly as production lists it. A plain fake, not a mock (`.claude/rules/testing.md`).
 */
import { asksImportFiles, ignoredAsksImportFiles, ignoredConversationsImportFiles } from "../live/ask/askHomeImport.js";
import type { AskLedgerError } from "../live/ask/errors.js";
import { askLedgerFactories, askLedgersOver, type SlackAskLedgers } from "../live/ask/ports.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/** The fixed clock every fake line is stamped with. */
const FAKE_NOW = new Date("2026-12-01T00:00:00.000Z");

/** The three ledgers' ports, and the fakes underneath so a test can read lines or fail the next open. */
export interface AskLedgersFake {
  readonly ledgers: SlackAskLedgers;
  readonly asks: InMemoryLedger<AskLedgerError>;
  readonly ignoredAsks: InMemoryLedger<AskLedgerError>;
  readonly ignoredConversations: InMemoryLedger<AskLedgerError>;
}

/**
 * The ask ledgers over in-memory stores.
 *
 * @param seedAsks lifecycle lines the `slack-asks` store holds before any operation (its import marker is NOT claimed)
 * @returns the ports, and the three fakes
 */
export function inMemoryAskLedgers({ seedAsks = [] }: { seedAsks?: readonly string[] } = {}): AskLedgersFake {
  const asks = inMemoryLedger({
    errors: askLedgerFactories({ ledger: "slack-asks" }),
    importFiles: asksImportFiles,
    now: () => FAKE_NOW,
    seed: seedAsks.map((line) => ({ line, stream: "" })),
  });
  const ignoredAsks = inMemoryLedger({
    errors: askLedgerFactories({ ledger: "slack-ignored-asks" }),
    importFiles: ignoredAsksImportFiles,
    now: () => FAKE_NOW,
    seed: [],
  });
  const ignoredConversations = inMemoryLedger({
    errors: askLedgerFactories({ ledger: "slack-ignored-conversations" }),
    importFiles: ignoredConversationsImportFiles,
    now: () => FAKE_NOW,
    seed: [],
  });
  return {
    asks,
    ignoredAsks,
    ignoredConversations,
    ledgers: askLedgersOver({ asks, ignoredAsks, ignoredConversations }),
  };
}
