/**
 * The three small durable hand-state ports, named the way every dependency object that carries them names them: the
 * push lane's memory (`./push/ledgerStore.ts`), the owner's snoozes (`./snoozeStorePort.ts`) and the owner's Later
 * presses (`./laterPressStore.ts`), each its own `singleton_register` row.
 *
 * Library code never builds a production port: a composition root calls {@link handStatePorts} once and threads the
 * result down — `HandDeps` carries the three fields flat, a note raise takes the two that hold a note down
 * ({@link HandHoldPorts}). A test passes the in-memory ports (`../__tests__/handSingletonStoresFixture.ts`).
 */
import { type LaterPressPort, laterPressPort } from "./laterPressStore.js";
import { type PushLedgerPort, pushLedgerPort } from "./push/ledgerStore.js";
import { type SnoozeStorePort, snoozeStorePort } from "./snoozeStorePort.js";

/** The two records that hold a step's note down once it is gone: the owner's Later, and the owner's snooze. */
export interface HandHoldPorts {
  readonly laterPresses: LaterPressPort;
  readonly snoozes: SnoozeStorePort;
}

/** The holds, and the push lane's memory a snooze departs a step from. */
export interface HandStatePorts extends HandHoldPorts {
  readonly pushLedger: PushLedgerPort;
}

/**
 * The production ports over the store the home selects. Called by a composition root only.
 *
 * @returns the three ports
 */
export function handStatePorts(): HandStatePorts {
  return { laterPresses: laterPressPort(), pushLedger: pushLedgerPort(), snoozes: snoozeStorePort() };
}
