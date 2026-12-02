/**
 * What a `cmux spawn` continues in the desktop app, found before any Codex routing — a leaf of `./spawnTarget.ts` for
 * the reason `./spawnPins.ts` and `./spawnTemplate.ts` are: it keeps the spawn's decision half under the file-size
 * ratchet. Every app read here STOPS the spawn when it fails, and a session the app still runs is never continued
 * or doubled.
 */
import { ok, type Result } from "#lib/result.js";
import type { CmuxDriver } from "../../../cmux/pickupCommand.js";
import { logger } from "../../../lib/logger.js";
import {
  appReseatRefusal,
  continuedAppSession,
  inspectRecordedLaunch,
  lastAppSession,
} from "../../../sessionHarness/appContinuation.js";
import { readAppLifecycle } from "../../../sessionHarness/appHarness.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { HarnessName } from "../../../sessionHarness/harnessChoice.js";
import { EXIT_ERROR } from "../../exitCodes.js";

/**
 * The slug's open app session, found BEFORE any Codex routing: none for a cmux spawn or a slug with no open app row;
 * a Claude seat's id as it stands; a Codex seat's id with the `$CODEX_HOME` the app's recovery journal recorded it
 * opening on. Reading that launch is a request to the app, and any failure of it STOPS the spawn — an app refusal, a
 * torn journal or a malformed answer is never read as licence to open fresh. So does a recorded session the app still
 * runs: only one it reads `failed` or `absent` is resumed (`appReseatRefusal`).
 */
export type DiscoveredContinuation =
  | { readonly kind: "none" }
  | { readonly kind: "claude"; readonly sessionId: string }
  | { readonly kind: "codex"; readonly sessionId: string; readonly codexHome: string };

/**
 * Whether a reseat may go ahead past one recorded app session: only once the app no longer runs it, since a live one is
 * the seat itself. Says why on stderr when not.
 *
 * @param sessionId the app's own id for the session a ledger row records
 * @param slug the handover slug the spawn is for
 * @param transport the request channel to the app
 * @returns true when the app reads the session `failed` or `absent`
 */
async function reseatMayProceed({
  sessionId,
  slug,
  transport,
}: {
  sessionId: string;
  slug: string;
  transport: AppTransport;
}): Promise<boolean> {
  const lifecycle = await readAppLifecycle({ sessionId, transport });
  const refusal = appReseatRefusal({ lifecycle, sessionId, slug });
  if (refusal === undefined) {
    return true;
  }
  logger.error({ msg: `cmux spawn: refusing — ${refusal}` });
  return false;
}

/**
 * The app session an app spawn continues: the slug's open app row, or none. A cmux spawn never continues one, and a
 * ledger that does not read is a refusal rather than "none", so an unreadable ledger never opens a second seat.
 *
 * @param harness where the session opens
 * @param home the state home the ledger lives under
 * @param slug the handover slug the spawn is for
 * @returns the session id to continue, `undefined` for none, or the refusal's reasons
 */
function continuedSessionFor({
  harness,
  home,
  slug,
}: {
  harness: HarnessName;
  home: string | undefined;
  slug: string;
}): Result<string | undefined> {
  if (harness !== "app") {
    return ok(undefined);
  }
  return continuedAppSession({ home, slug });
}

/**
 * A spawn with nothing to continue: refused while the slug's newest app session still runs, else a fresh session.
 * A park closes its row before its session stops, and a cmux spawn never resumes an app session, so the slug's newest
 * app session is checked gone before a fresh one opens on either harness.
 *
 * @param home the state home the ledger lives under
 * @param slug the handover slug the spawn is for
 * @param transport the request channel to the app
 * @returns no continuation, or the exit code to stop on
 */
async function freshSpawnOrRefusal({
  home,
  slug,
  transport,
}: {
  home: string | undefined;
  slug: string;
  transport: AppTransport;
}): Promise<DiscoveredContinuation | number> {
  const last = lastAppSession({ home, slug });
  if (last.isErr()) {
    logger.error({ msg: `cmux spawn: refusing — ${last.error.join("; ")}` });
    return EXIT_ERROR;
  }
  if (last.value !== undefined && !(await reseatMayProceed({ sessionId: last.value, slug, transport }))) {
    return EXIT_ERROR;
  }
  return { kind: "none" };
}

/**
 * Find the slug's open app session and, for a Codex seat, the home it opened on. On either harness a spawn is refused
 * while the slug's newest app session still runs, so a cmux spawn cannot open a second seat beside a live app one.
 *
 * @param driver the already-resolved `--driver`
 * @param harness where the session opens
 * @param home the state home the ledger lives under
 * @param slug the handover slug the spawn is for
 * @param transport the request channel to the app
 * @returns what the spawn may continue, or the exit code to stop on
 */
export async function discoverAppContinuation({
  driver,
  harness,
  home,
  slug,
  transport,
}: {
  driver: CmuxDriver;
  harness: HarnessName;
  home: string | undefined;
  slug: string;
  transport: AppTransport;
}): Promise<DiscoveredContinuation | number> {
  const continued = continuedSessionFor({ harness, home, slug });
  if (continued.isErr()) {
    logger.error({ msg: `cmux spawn: refusing — ${continued.error.join("; ")}` });
    return EXIT_ERROR;
  }
  const sessionId = continued.value;
  if (sessionId === undefined) {
    return freshSpawnOrRefusal({ home, slug, transport });
  }
  if (!(await reseatMayProceed({ sessionId, slug, transport }))) {
    return EXIT_ERROR;
  }
  if (driver !== "codex") {
    return { kind: "claude", sessionId };
  }
  const recorded = await inspectRecordedLaunch({ sessionId, transport });
  if (recorded.isErr()) {
    logger.error({ msg: `cmux spawn: refusing — ${recorded.error.message}` });
    return EXIT_ERROR;
  }
  if (recorded.value.vendor !== "codex") {
    logger.error({
      msg:
        `cmux spawn: refusing — app session ${sessionId} was opened as a ${recorded.value.vendor} session, and a codex ` +
        `seat cannot resume it; close it (slopweaver cmux close app:${sessionId} --harness app) or spawn --driver ` +
        recorded.value.vendor,
    });
    return EXIT_ERROR;
  }
  return { codexHome: recorded.value.codexHome, kind: "codex", sessionId };
}
