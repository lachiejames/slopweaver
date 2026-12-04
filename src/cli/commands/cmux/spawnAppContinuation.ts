/**
 * What a `cmux spawn` continues in the desktop app, found before any Codex routing — a leaf of `./spawnTarget.ts` for
 * the reason `./spawnPins.ts` and `./spawnTemplate.ts` are: it keeps the spawn's decision half under the file-size
 * ratchet. Every app read here STOPS the spawn when it fails, and a session the app still runs is never continued
 * or doubled.
 *
 * A recorded session the app can never resume is not a stop either. The app refuses to resume any session it still
 * hosts, a `closed` or `failed` one included, and its recovery journal refuses one stopped from its card or a close;
 * resuming such a row would refuse the same way on every retry, leaving the run unseatable. So the spawn continues
 * nothing, and the launch opens a NEW session in the kept worktree that is still sent the run's pickup line.
 */
import { ok, type Result } from "#lib/result.js";
import type { CmuxDriver } from "../../../cmux/pickupCommand.js";
import { logger } from "../../../lib/logger.js";
import {
  type AppReseatDisposition,
  appReseatDisposition,
  continuedAppSession,
  inspectRecordedLaunch,
  lastAppSession,
} from "../../../sessionHarness/appContinuation.js";
import { REQUEST_TIMEOUT_MS, readAppSessions } from "../../../sessionHarness/appHarness.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { HarnessName } from "../../../sessionHarness/harnessChoice.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { freshInsteadOfResumeLine } from "./spawnOutput.js";

/**
 * The slug's open app session, found BEFORE any Codex routing: none for a cmux spawn, a slug with no open app row, or
 * a recorded session the app can never resume; a Claude seat's id as it stands; a Codex seat's id with the
 * `$CODEX_HOME` the app's recovery journal recorded it opening on. Any failure of a read here STOPS the spawn — an
 * unreadable list, a refusal other than the journal's "no such session", a torn journal or a malformed answer is never
 * read as licence to open fresh. So does a recorded session the app still runs (`appReseatDisposition`).
 */
export type DiscoveredContinuation =
  | { readonly kind: "none" }
  | { readonly kind: "claude"; readonly sessionId: string }
  | { readonly kind: "codex"; readonly sessionId: string; readonly codexHome: string };

/**
 * How a spawn may go past one recorded app session, off the app's whole list. Says why on stderr when it may not.
 *
 * @param sessionId the app's own id for the session a ledger row records
 * @param slug the handover slug the spawn is for
 * @param transport the request channel to the app
 * @returns the disposition, or undefined when the spawn stops
 */
async function reseatDisposition({
  sessionId,
  slug,
  transport,
}: {
  sessionId: string;
  slug: string;
  transport: AppTransport;
}): Promise<Exclude<AppReseatDisposition, { kind: "refused" }> | undefined> {
  // The bound the lifecycle read always had: session watch's shorter one would refuse a slow but answering app.
  const listed = await readAppSessions({ timeoutMs: REQUEST_TIMEOUT_MS, transport });
  const disposition = appReseatDisposition({ listed, sessionId, slug });
  if (disposition.kind === "refused") {
    logger.error({ msg: `cmux spawn: refusing — ${disposition.why}` });
    return undefined;
  }
  return disposition;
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
 * app session is checked gone before a fresh one opens on either harness. Gone is the app's LIST alone: nothing here
 * resumes that session, so its recovery journal is never asked, and a fault in it cannot block a spawn it says
 * nothing about.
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
  if (last.value !== undefined && (await reseatDisposition({ sessionId: last.value, slug, transport })) === undefined) {
    return EXIT_ERROR;
  }
  return { kind: "none" };
}

/**
 * Find the slug's open app session and, for a Codex seat, the home it opened on. On either harness a spawn is refused
 * while the slug's newest app session still runs, so a cmux spawn cannot open a second seat beside a live app one. A
 * recorded session the app can never resume — listed `closed` or `failed`, or answered "no such session" by its
 * recovery journal — continues nothing, and says so: the launch then opens a fresh session in the kept worktree.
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
  const disposition = await reseatDisposition({ sessionId, slug, transport });
  if (disposition === undefined) {
    return EXIT_ERROR;
  }
  if (disposition.kind === "fresh") {
    logger.error({ msg: freshInsteadOfResumeLine({ sessionId, why: "the app lists it closed or failed" }) });
    return { kind: "none" };
  }
  const recorded = await inspectRecordedLaunch({ sessionId, transport });
  if (recorded.isErr()) {
    logger.error({ msg: `cmux spawn: refusing — ${recorded.error.message}` });
    return EXIT_ERROR;
  }
  if (recorded.value.kind === "not-found") {
    logger.error({ msg: freshInsteadOfResumeLine({ sessionId, why: recorded.value.why }) });
    return { kind: "none" };
  }
  const { spec } = recorded.value;
  if (spec.vendor !== driver) {
    logger.error({
      msg:
        `cmux spawn: refusing — app session ${sessionId} was opened as a ${spec.vendor} session, and a ${driver} ` +
        `seat cannot resume it; close it (slopweaver cmux close app:${sessionId} --harness app) or spawn --driver ` +
        spec.vendor,
    });
    return EXIT_ERROR;
  }
  if (spec.vendor === "codex") {
    return { codexHome: spec.codexHome, kind: "codex", sessionId };
  }
  return { kind: "claude", sessionId };
}
