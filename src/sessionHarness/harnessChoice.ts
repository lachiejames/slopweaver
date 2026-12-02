/**
 * Which session harness a verb runs against: `--harness app` (the desktop app's control plane) or `--harness cmux`.
 * Unnamed, a verb opening a new session takes the app and a verb addressing existing ones asks cmux
 * (`./harnessName.ts`). Chosen by the caller, never inferred — an app that is not
 * serving is a refusal naming the app, never a quiet fall back to cmux, because the two put a session in different
 * places on the owner's screen.
 */
import { err, ok, type Result } from "#lib/result.js";
import { withAppSessionHarness } from "./appHarness.js";
import { withSessionHarness } from "./cmuxHarness.js";
import { ADDRESSED_HARNESS, DEFAULT_HARNESS, HARNESS_NAMES, type HarnessName } from "./harnessName.js";
import type { SessionHarness } from "./sessionHarness.js";

export type { HarnessName } from "./harnessName.js";

/**
 * Read `--harness` on a verb that opens a NEW session (spawn, seat, propagate, dispatch).
 *
 * @param value the flag's value, `undefined` when it was not given
 * @returns the harness, {@link DEFAULT_HARNESS} when none was named, or the refusal of an unknown name
 */
export function parseHarnessFlag({ value }: { value: string | undefined }): Result<HarnessName, string> {
  return harnessNamed({ fallback: DEFAULT_HARNESS, value });
}

/**
 * Read `--harness` on a verb that addresses EXISTING sessions (list, send, stop, close, usage, picture).
 *
 * @param value the flag's value, `undefined` when it was not given
 * @returns the harness, {@link ADDRESSED_HARNESS} when none was named, or the refusal of an unknown name
 */
export function parseAddressedHarnessFlag({ value }: { value: string | undefined }): Result<HarnessName, string> {
  return harnessNamed({ fallback: ADDRESSED_HARNESS, value });
}

/** The harness `value` names, `fallback` when it names none, or the refusal of an unknown name. */
function harnessNamed({
  fallback,
  value,
}: {
  fallback: HarnessName;
  value: string | undefined;
}): Result<HarnessName, string> {
  if (value === undefined) {
    return ok(fallback);
  }
  const named = HARNESS_NAMES.find((name) => name === value);
  if (named === undefined) {
    return err(`--harness must be one of ${HARNESS_NAMES.join(", ")}, not "${value}"`);
  }
  return ok(named);
}

/**
 * Whether a handle names an app-hosted session, so a verb given one without `--harness app` can say so.
 *
 * @param handle the handle a caller passed
 * @returns true for an `app:` handle
 */
export function isAppHandle({ handle }: { handle: string }): boolean {
  return handle.startsWith("app:");
}

/**
 * Run one body against the named harness.
 *
 * @param name which harness
 * @param body what to do with it
 * @returns whatever `body` returned
 */
export async function withNamedSessionHarness<T>({
  name,
  body,
}: {
  name: HarnessName;
  body: (options: { harness: SessionHarness }) => Promise<T>;
}): Promise<T> {
  if (name === "app") {
    return withAppSessionHarness({ body });
  }
  return withSessionHarness({ body });
}
