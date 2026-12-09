/**
 * The Gmail triage-card port over an in-memory register, for unit tests: the REAL port, the REAL decoder and the REAL
 * retired-directory import, with only the database swapped (`./keyedRegisterFake.ts`).
 */
import {
  type GmailTriageCard,
  type TriageCardError,
  type TriageCardPort,
  triageCardDomainSeams,
  triageCardPortOver,
} from "../live/gmail/triageCards.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "./keyedRegisterFake.js";

/** The port and the in-memory register a test seeds, fails and reads back. */
export interface MemoryTriageCardPort {
  readonly port: TriageCardPort;
  readonly register: InMemoryKeyedRegister<GmailTriageCard, TriageCardError>;
}

/**
 * The triage-card port over an in-memory register.
 *
 * @param now the clock every written row is stamped with
 * @param seed rows the register already holds, by slug
 * @returns the port and its register
 */
export function memoryTriageCardPort({
  now,
  seed = [],
}: {
  now: () => Date;
  seed?: readonly { readonly key: string; readonly document: unknown }[];
}): MemoryTriageCardPort {
  const register = inMemoryKeyedRegister({ ...triageCardDomainSeams(), now, seed });
  return { port: triageCardPortOver({ register }), register };
}
