/**
 * The order Fleet's Now view asks for its first readings in, within the routed page's primary line
 * (`site/lib/liveSlots.ts` `liveReadOrder`): the seats the Agents tile draws, then the readings the fleet's state and the
 * machine health line are judged from (capacity, the plans' ceiling, the listener, the board reconcile), then the rest.
 * Ceiling before listener before why is the earlier ruling on Fleet's opening order. One map, read by every reader of
 * a slug, so the two readers of the capacity reading can never rank it differently.
 */
export const FLEET_NOW_OPENING_ORDER = {
  "watch-reading": 0,
  "capacity-reading": 1,
  "ceiling-reading": 2,
  "listener-reading": 3,
  "reconcile-reading": 4,
  board: 5,
  "wake-reading": 6,
  "burn-reading": 7,
  "why-reading": 8,
  "fleet-history": 9,
  "machine-series": 10,
} as const;
