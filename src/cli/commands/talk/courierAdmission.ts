/**
 * Whether this process may run as the chair's courier, and how a follower started by an in-place re-exec
 * (`./courierReexec.ts`) waits for cmux rather than ending the courier the one it replaced would have kept.
 *
 * Which chair it must be comes off the strict supervisor pin record (`../../../talk/chairHost.ts`), never cmux's pinned
 * flag or title. A chair cmux hosts is proven by this process's own visible session matching the recorded one, inside
 * the record's workspace (`CMUX_WORKSPACE_ID` locates, the session id identifies). A chair the desktop app hosts is
 * proven by the app's own origin vouching (`../../../sessionHarness/appSessionOrigin.ts`): this process's app session
 * claim must name the pinned app session, and the app must vouch that the claim is this process's own. A cmux
 * workspace id proves nothing about an app chair.
 */
import {
  type AppSessionClaim,
  appSessionClaim,
  verifyAppSessionOrigin,
} from "../../../sessionHarness/appSessionOrigin.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { detectSupervisorSession } from "../../../supervisor/session.js";
import type { ChairHost } from "../../../talk/chairHost.js";

/**
 * Whether this process is the recorded chair's courier, as one lookup read it: `refused` is definite (no workspace id or
 * app session, or another session is the recorded chair), `undecided` is the app not answering, or no pin record or
 * one that will not read right now — a state a running follower simply waits through, its deliveries failing until a
 * chair is recorded again.
 */
export type CourierAdmission =
  | { readonly kind: "admitted" }
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "undecided"; readonly why: string };

/**
 * Whether this process is the courier of the chair the pin record names: an app chair through
 * {@link appChairAdmission}, any other (a cmux record, no record, or one that will not read) through the cmux lookup,
 * which matches this process's session against the record and never reads cmux's pinned flag.
 *
 * @param host where the strict pin says the chair is hosted
 * @param env this process's environment
 * @param transport the app's control plane, asked only for an app chair
 * @param cmux the cmux lookup, run only for a chair that is not the app's
 * @returns admitted, refused, or undecided
 */
export async function chairAdmission({
  host,
  env,
  transport,
  cmux,
}: {
  host: ChairHost;
  env: Readonly<Record<string, string | undefined>>;
  transport: AppTransport;
  cmux: () => Promise<CourierAdmission>;
}): Promise<CourierAdmission> {
  if (host.kind === "app") {
    return appChairAdmission({ appSessionId: host.appSessionId, env, transport });
  }
  return cmux();
}

/**
 * Whether this process runs inside the pinned app chair: its app session claim names that session, and the app vouches
 * the claim is this process's own. A claim naming another session is refused before the app is asked; the app not
 * answering is undecided, never admission.
 *
 * @param appSessionId the app session the pin names
 * @param env this process's environment
 * @param transport the app's control plane
 * @returns admitted, refused, or undecided
 */
export async function appChairAdmission({
  appSessionId,
  env,
  transport,
}: {
  appSessionId: string;
  env: Readonly<Record<string, string | undefined>>;
  transport: AppTransport;
}): Promise<CourierAdmission> {
  const chair = `the pinned supervisor chair (app:${appSessionId})`;
  const claimed = appSessionClaim({ detection: detectSupervisorSession({ env }), env });
  if (claimed.isErr()) {
    return { kind: "refused", why: `talk courier runs only inside ${chair}, and ${claimed.error.message}` };
  }
  const claim: AppSessionClaim | undefined = claimed.value;
  if (claim === undefined) {
    return {
      kind: "refused",
      why: `talk courier runs only inside ${chair}, and this process is not inside a desktop app session`,
    };
  }
  if (claim.appSessionId !== appSessionId) {
    return {
      kind: "refused",
      why: `talk courier runs only inside ${chair}, and this is app:${claim.appSessionId}`,
    };
  }
  const vouched = await verifyAppSessionOrigin({ claim, transport });
  if (vouched.isOk()) {
    return { kind: "admitted" };
  }
  if (vouched.error.code === "APP_SESSION_ORIGIN_UNAVAILABLE") {
    return {
      kind: "undecided",
      why: `talk courier could not ask the desktop app to vouch for ${chair}: ${vouched.error.message}`,
    };
  }
  return {
    kind: "refused",
    why: `talk courier runs only inside ${chair}, and the desktop app would not vouch for this process: ${vouched.error.message}`,
  };
}

/** How often a re-executed follower asks cmux again — the follow loop's own pass interval. */
const REEXEC_ADMISSION_RETRY_MS = 5_000;

/**
 * Admit this process as the courier, or say why not. A follower a re-exec started already ran as the chair's courier a
 * moment ago under this pid, so an undecided lookup there is asked again every pass for as long as it stays undecided
 * — exactly what the follower it replaced would have done with its failed batch passes — rather than ending a courier a
 * continuing one would have kept. A definite refusal still ends it at once: that is the one
 * place a re-executed follower is STRICTER than the one it replaced, which never asked again and would have typed on
 * into whichever chair was recorded next. Any other start refuses on the first undecided lookup. The stamp is an
 * environment variable anybody can set, so it buys only the wait, never admission: nothing is typed until the pin
 * record names this process's session as the chair.
 *
 * @param reexecAtIso the stamp a re-exec left in this process's environment, if one started it
 * @param admit one admission lookup against the pin record
 * @param sleep waits between lookups
 * @param error says, once, that a lookup failed and is being retried
 * @returns `undefined` once admitted, or why this process is not the courier
 */
export async function admitCourier({
  reexecAtIso,
  admit,
  sleep,
  error,
}: {
  reexecAtIso: string | undefined;
  admit: () => Promise<CourierAdmission>;
  sleep: (options: { readonly ms: number }) => Promise<void>;
  error: (options: { readonly line: string }) => void;
}): Promise<string | undefined> {
  for (let attempt = 1; ; attempt += 1) {
    const admission = await admit();
    if (admission.kind === "admitted") {
      return undefined;
    }
    if (admission.kind === "refused" || reexecAtIso === undefined) {
      return admission.why;
    }
    if (attempt === 1) {
      error({
        line: `${admission.why} — re-executed a moment ago, so asking again every 5s until the recorded supervisor is confirmed in its workspace`,
      });
    }
    await sleep({ ms: REEXEC_ADMISSION_RETRY_MS });
  }
}
