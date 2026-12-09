/**
 * The Gmail board-draft port over in-memory registers, for unit tests: the REAL port, the REAL decoders and the REAL
 * retired-directory import, with only the database swapped (`./keyedRegisterFake.ts`).
 */

import type { GmailBoardDraftError } from "../cli/commands/gmail/boardDraft.js";
import {
  type BoardDraftClaimRecord,
  type BoardDraftPort,
  type BoardDraftReceipt,
  boardDraftClaimDomainSeams,
  boardDraftPortOver,
  boardDraftReceiptDomainSeams,
} from "../cli/commands/gmail/boardDraftStore.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "./keyedRegisterFake.js";

/** The port, and the in-memory registers a test seeds, fails and reads back. */
export interface MemoryBoardDraftPort {
  readonly port: BoardDraftPort;
  readonly receipts: InMemoryKeyedRegister<BoardDraftReceipt, GmailBoardDraftError>;
  readonly claims: InMemoryKeyedRegister<BoardDraftClaimRecord, GmailBoardDraftError>;
}

/**
 * The board-draft port over in-memory registers.
 *
 * @param now the clock every written row is stamped with
 * @param receiptSeed receipts the register already holds, by key
 * @param claimSeed claims the register already holds, by key
 * @returns the port and its registers
 */
export function memoryBoardDraftPort({
  now,
  receiptSeed = [],
  claimSeed = [],
}: {
  now: () => Date;
  receiptSeed?: readonly { readonly key: string; readonly document: unknown }[];
  claimSeed?: readonly { readonly key: string; readonly document: unknown }[];
}): MemoryBoardDraftPort {
  const receipts = inMemoryKeyedRegister({ ...boardDraftReceiptDomainSeams(), now, seed: receiptSeed });
  const claims = inMemoryKeyedRegister({ ...boardDraftClaimDomainSeams(), now, seed: claimSeed });
  return { claims, port: boardDraftPortOver({ claims, receipts }), receipts };
}
