/**
 * The second lifetime tripwire, applied: a decorator holding every `message` whose arrow `./messageArrows.ts` does
 * not send along, before anything is typed. Composed into `./openPullRequestGuard.ts`'s `guardedSessionHarness`, so
 * every verb that messages through the guarded harness meets it, whichever harness hosts the target.
 *
 * Who is sending is read from this process's own environment: an app session claim verified by the app's control
 * plane (`./appSessionOrigin.ts`), else cmux's workspace id, else no session at all, each carrying the vendor session
 * the environment names, which is what a pin is matched by. A claim that does not verify is never read as no session.
 */
import { err } from "#lib/result.js";
import { readSupervisorPinDisposition, type SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { detectSupervisorSession } from "../supervisor/session.js";
import { appSessionClaim, verifyAppSessionOrigin } from "./appSessionOrigin.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "./appSocketTransport.js";
import { SessionHarnessErrors } from "./errors.js";
import { type MessageCaller, messageArrowVerdict } from "./messageArrows.js";
import type { SessionHarness } from "./sessionHarness.js";

/** The variable cmux sets inside each of its workspaces. */
const CMUX_WORKSPACE_ID_ENV = "CMUX_WORKSPACE_ID";

/** The reads the guard makes, injectable so a test drives every arrow with no pin file, app or environment. */
export interface MessageArrowGuardDeps {
  /** Who this process sends as. */
  readonly caller: () => Promise<MessageCaller>;
  /** The supervisor pin, read strictly. */
  readonly pin: () => SupervisorPinDisposition;
}

/**
 * Who this process sends as: its verified app session, else its cmux workspace, else no session.
 *
 * @param env the process environment
 * @param transport the app's control plane, asked only when the environment claims an app session
 * @returns the caller
 */
export async function resolveMessageCaller({
  env,
  transport,
}: {
  env: Readonly<Record<string, string | undefined>>;
  transport: AppTransport;
}): Promise<MessageCaller> {
  const detection = detectSupervisorSession({ env });
  const vendor = detection.kind === "active" ? detection.session : undefined;
  const claim = appSessionClaim({ detection, env });
  if (claim.isErr()) {
    return { kind: "unproven", why: claim.error.message };
  }
  if (claim.value !== undefined) {
    const vouched = await verifyAppSessionOrigin({ claim: claim.value, transport });
    if (vouched.isErr()) {
      return { kind: "unproven", why: vouched.error.message };
    }
    return { host: "app", id: claim.value.appSessionId, kind: "session", vendor };
  }
  const workspace = env[CMUX_WORKSPACE_ID_ENV]?.trim();
  if (workspace === undefined || workspace === "") {
    return { kind: "none" };
  }
  return { host: "cmux", id: workspace, kind: "session", vendor };
}

/**
 * Wrap a harness so every message first asks {@link messageArrowVerdict}, and a hold answers in place of the send.
 *
 * @param harness the harness to guard
 * @param deps the reads the verdict needs
 * @returns the guarded harness
 */
export function messageArrowGuardedHarness({
  harness,
  deps,
}: {
  harness: SessionHarness;
  deps: MessageArrowGuardDeps;
}): SessionHarness {
  return {
    ...harness,
    message: async ({ delivery, target, text }) => {
      const verdict = messageArrowVerdict({
        caller: await deps.caller(),
        pin: deps.pin(),
        target: {
          handle: target.session.handle,
          id: target.session.id,
          pinned: target.session.pinned,
          title: target.session.title,
        },
      });
      if (verdict.kind === "held") {
        return err(SessionHarnessErrors.messageArrowHeld({ detail: verdict.detail }));
      }
      return harness.message({ delivery, target, text });
    },
  };
}

/**
 * The production reads under one state home: this process's environment, the installed app's socket, and the pin.
 *
 * @param home the state home whose supervisor pin is read
 * @returns the reads
 */
export function productionMessageArrowGuardDeps({ home }: { home: string }): MessageArrowGuardDeps {
  return {
    caller: async () =>
      resolveMessageCaller({ env: process.env, transport: socketAppTransport({ root: APP_SOCKET_ROOT }) }),
    pin: () => readSupervisorPinDisposition({ home }),
  };
}
