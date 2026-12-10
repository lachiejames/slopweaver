/**
 * The boot-refusal claim register over the in-memory keyed register (`./keyedRegisterFake.ts`): the domain's REAL
 * seams and port, a `Map` for the store. A plain fake, never a mock (`.claude/rules/testing.md`).
 */
import type { BootRefusalClaimError } from "../talk/bootRefusalClaimErrors.js";
import {
  type BootRefusalClaimDocument,
  type BootRefusalClaimPort,
  bootRefusalClaimDomainSeams,
  bootRefusalClaimPortOver,
} from "../talk/bootRefusalClaimStore.js";

import { type InMemoryKeyedRegister, inMemoryKeyedRegister, type MemoryKeyedStore } from "./keyedRegisterFake.js";

/** The fixed clock every fake row is stamped with. */
const FAKE_NOW = new Date("2026-11-07T02:46:00.000Z");

/** The fake register and the port over it. */
export interface BootRefusalClaimFake {
  readonly register: InMemoryKeyedRegister<BootRefusalClaimDocument, BootRefusalClaimError>;
  readonly port: BootRefusalClaimPort;
}

/**
 * A fresh claim register.
 *
 * @param seed rows the store holds before any operation, at revision 1, the import marker unclaimed
 * @param store a store to share, when two ports stand for two processes over one database
 * @returns the register and its port
 */
export function bootRefusalClaimFake({
  seed = [],
  store,
}: {
  seed?: readonly { readonly key: string; readonly document: unknown }[];
  store?: MemoryKeyedStore;
} = {}): BootRefusalClaimFake {
  const seams = bootRefusalClaimDomainSeams();
  const register = inMemoryKeyedRegister<BootRefusalClaimDocument, BootRefusalClaimError>({
    decodeStored: seams.decodeStored,
    errors: seams.errors,
    now: () => FAKE_NOW,
    readImport: seams.readImport,
    seed,
    ...(store === undefined ? {} : { store }),
  });
  return { port: bootRefusalClaimPortOver({ claims: register }), register };
}
