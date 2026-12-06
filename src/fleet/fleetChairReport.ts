/**
 * What `slopweaver fleet chair` prints: the supervisor as a Recovery press reads it before it opens anything
 * (`./recoveryChairReading.ts`'s verdict), projected onto one document a poller can parse strictly. Pure.
 *
 * **A down chair carries an OUTAGE KEY, and the key is the chair's identity, never an instant.** The pinned app
 * session, the pinned cmux workspace by its stable id (never the display ref), or `no-pin` when nothing is pinned.
 * Nothing random or timed goes in it: a poller persists its one automatic attempt against this key, and a key that
 * changed on every read would buy a fresh attempt on every read. A later outage on the SAME key is told apart by the
 * poller having read the chair live in between, not by the key.
 *
 * Live, booting and unknown carry only a reason: none of them is something the app acts on.
 */
import type { RecoveryChairVerdict } from "./recoveryChairReading.js";

/** The chair a down reading would replace, as the app keys its one automatic attempt. */
type FleetChairOutageKey = `app:${string}` | `cmux:${string}` | "no-pin";

/** One `fleet chair` reading. */
export type FleetChairReport =
  | { readonly schemaVersion: 1; readonly kind: "live"; readonly why: string }
  | { readonly schemaVersion: 1; readonly kind: "booting"; readonly why: string }
  | { readonly schemaVersion: 1; readonly kind: "down"; readonly why: string; readonly outageKey: FleetChairOutageKey }
  | { readonly schemaVersion: 1; readonly kind: "unknown"; readonly why: string };

/**
 * The outage key of a down verdict: the chair it names, or `no-pin` when none was pinned.
 *
 * @param verdict a down verdict
 * @returns the key
 */
function outageKeyOf({ verdict }: { verdict: Extract<RecoveryChairVerdict, { kind: "down" }> }): FleetChairOutageKey {
  const { target } = verdict;
  if (target === undefined) {
    return "no-pin";
  }
  if (target.kind === "app") {
    return `app:${target.appSessionId}`;
  }
  return `cmux:${target.workspaceId}`;
}

/**
 * Project a Recovery chair verdict onto the `fleet chair` document.
 *
 * @param verdict what the pin record and its hosts say of the supervisor, read before any effect
 * @returns the document, its outage key on a down reading only
 */
export function fleetChairReportOf({ verdict }: { verdict: RecoveryChairVerdict }): FleetChairReport {
  switch (verdict.kind) {
    case "live":
      return { kind: "live", schemaVersion: 1, why: `the supervisor runs on ${verdict.label}` };
    case "booting":
      return {
        kind: "booting",
        schemaVersion: 1,
        why: `a new supervisor is starting on ${verdict.label} (${verdict.slug})`,
      };
    case "down":
      return { kind: "down", outageKey: outageKeyOf({ verdict }), schemaVersion: 1, why: verdict.why };
    case "unknown":
      return { kind: "unknown", schemaVersion: 1, why: verdict.why };
    default: {
      const unreachable: never = verdict;
      return unreachable;
    }
  }
}
