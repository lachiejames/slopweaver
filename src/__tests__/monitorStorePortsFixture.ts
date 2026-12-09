/**
 * The four store ports a monitor pass reads beyond the plan-health ones — the Slack ask ledgers, the console's
 * failed-refresh ledger, the listener's ports and the recipe registers — all over in-memory stores, so a pass in a
 * test never opens a database the environment selected. Spread it into a `MonitorInputs` or `MonitorDeps` beside
 * `memoryPlanHealthPorts()`; a case that seeds one of them builds that port itself and passes it after the spread.
 */
import type { SlackAskLedgers } from "../live/ask/ports.js";
import type { RecipeStorePorts } from "../live/automation/ports.js";
import type { ConsoleSyncFailurePort } from "../live/consoleSyncFailureStore.js";
import type { ListenerPorts } from "../live/listen/supervise/ports.js";
import { inMemoryAskLedgers } from "./askLedgersFake.js";
import { inMemoryConsoleSyncFailures } from "./consoleSyncFailureFake.js";
import { memoryListenerPorts } from "./listenerPortsFixture.js";
import { memoryRecipeStorePorts } from "./recipeStorePortsFake.js";

/** The four ports, under the field names `MonitorInputs` and `MonitorDeps` declare them by. */
export interface MonitorStorePorts {
  readonly askLedgers: SlackAskLedgers;
  readonly consoleSyncFailures: ConsoleSyncFailurePort;
  readonly listener: ListenerPorts;
  readonly recipe: RecipeStorePorts;
}

/**
 * Fresh, empty in-memory monitor store ports.
 *
 * @param now the clock the listener's stores stamp a line with
 * @returns the four ports, each holding nothing
 */
export function memoryMonitorStorePorts({ now }: { now: () => Date }): MonitorStorePorts {
  return {
    askLedgers: inMemoryAskLedgers().ledgers,
    consoleSyncFailures: inMemoryConsoleSyncFailures().port,
    listener: memoryListenerPorts({ now }).ports,
    recipe: memoryRecipeStorePorts(),
  };
}
