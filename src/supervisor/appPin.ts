/**
 * The handle an app-hosted supervisor is printed and addressed by.
 *
 * Whether a session the desktop app hosts may record itself as the supervisor is `./pinPlan.ts`'s decision, the same
 * one a cmux workspace's pin asks: the record alone says who the supervisor is, so an app pin reads no cmux flag and
 * writes nothing to cmux (`../cli/commands/cmux/pinApp.ts`).
 */
import { APP_SESSION_HANDLE_PREFIX } from "../sessionHarness/appProtocol.js";

/**
 * The label `cmux pin` prints for an app session it recorded.
 *
 * @returns `app:<id>`, the handle the session harness addresses it by
 */
export function appPinLabel({ appSessionId }: { appSessionId: string }): string {
  return `${APP_SESSION_HANDLE_PREFIX}${appSessionId}`;
}
