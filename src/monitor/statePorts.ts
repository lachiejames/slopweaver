/**
 * The monitor lane's three small durable registers, named the way every dependency object that carries them names
 * them: the owner's note mutes and "When it gets worse" holds (`./kindAnswerStore.ts`) and the fleet-health note's
 * memory (`./fleetHealthShownStore.ts`), each its own `singleton_register` row.
 *
 * Library code never builds a production port: a composition root calls {@link monitorStatePorts} once and threads
 * the result down. `HandDeps` carries the three fields flat, because every verb that raises or lists a monitor card's
 * note — `hand push|wake|show|mute` and `monitor check` through `MonitorDeps.hand` — is handed one. A test passes the
 * in-memory ports (`../__tests__/handSingletonStoresFixture.ts`).
 */
import type { EscalationHold } from "./escalationHolds.js";
import { type FleetHealthShownPort, fleetHealthShownPort } from "./fleetHealthShownStore.js";
import { escalationHoldStorePort, type KindAnswerStorePort, noteMuteStorePort } from "./kindAnswerStore.js";
import type { NoteMute } from "./noteMutes.js";

/** The owner's two kind answers: a mute of a monitor kind's note, and a hold on one subject until it reads worse. */
export interface KindAnswerPorts {
  readonly noteMutes: KindAnswerStorePort<NoteMute>;
  readonly escalationHolds: KindAnswerStorePort<EscalationHold>;
}

/** The kind answers, and the fleet-health note's memory. */
export interface MonitorStatePorts extends KindAnswerPorts {
  readonly fleetHealthShown: FleetHealthShownPort;
}

/**
 * The production ports over the store the home selects. Called by a composition root only.
 *
 * @returns the three ports
 */
export function monitorStatePorts(): MonitorStatePorts {
  return {
    escalationHolds: escalationHoldStorePort(),
    fleetHealthShown: fleetHealthShownPort(),
    noteMutes: noteMuteStorePort(),
  };
}
