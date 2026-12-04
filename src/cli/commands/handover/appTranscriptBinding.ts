/**
 * `handover start`'s one write for a seat the desktop app hosts: the seat's app-confirmed binding of its app session id
 * to the vendor transcript it runs, appended to the session ledger once so the Fleet page can title and open it. The
 * decision is `../../../sessions/appTranscriptBinding.ts`'s; this file only reads, asks the app and appends.
 *
 * DISPLAY-ONLY and never fatal: it runs after the run's `started` has landed, prints one line when it cannot write, and
 * never changes `start`'s exit code. A seat with no app session id — a cmux or terminal seat — reads nothing, asks
 * nothing and prints nothing.
 *
 * The transcript id written is the one the seat's own host set and the app just confirmed through `session.origin`,
 * which answers only whether a claim matches and never discloses the id it holds: the app's wire is not widened.
 */
import { logger } from "../../../lib/logger.js";
import type { Result } from "../../../lib/result.js";
import { appSessionClaim, appVendorOf, verifyAppSessionOrigin } from "../../../sessionHarness/appSessionOrigin.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { type AppTranscriptBindingPlan, appTranscriptBindingPlan } from "../../../sessions/appTranscriptBinding.js";
import { foldSessions, parseSessionLog, type SessionEvent } from "../../../sessions/session.js";
import { appendSessionEvent, readSessionLogTextChecked } from "../../../sessions/sessionStore.js";
import { detectSupervisorSession, type SupervisorSessionDetection } from "../../../supervisor/session.js";

/** Every line this write prints opens with this, so a reader knows the run itself still opened. */
const NOT_RECORDED = "handover start: app transcript binding not recorded:";

/** What the binding reads and writes through: the real environment, socket and ledger, or a test's plain fakes. */
export interface AppTranscriptBindingDeps {
  readonly detect: (options: { env: Readonly<Record<string, string | undefined>> }) => SupervisorSessionDetection;
  readonly transport: AppTransport;
  readonly readLedger: () => Result<string>;
  readonly append: (options: { event: SessionEvent }) => void;
  readonly nowIso: () => string;
  readonly report: (options: { line: string }) => void;
}

/** Said for a thrown value whose own conversion to text throws, so the catch that prints it cannot throw too. */
const UNPRINTABLE_THROW = "a value that will not print was thrown";

/** A thrown value as a line; any JavaScript value can be thrown, including one whose `toString` or `message` throws. */
function thrownWords({ thrown }: { thrown: unknown }): string {
  try {
    return thrown instanceof Error ? thrown.message : String(thrown);
  } catch {
    return UNPRINTABLE_THROW;
  }
}

/**
 * Bind this seat's transcript over the given environment and deps. Resolves on every path; a failure is one printed
 * line, never a throw.
 *
 * @param env the process environment, read for the app session id and the vendor's own session id
 * @param deps the detection, transport, ledger read, append, clock and printer to use
 */
export async function bindAppTranscriptOver({
  env,
  deps,
}: {
  env: Readonly<Record<string, string | undefined>>;
  deps: AppTranscriptBindingDeps;
}): Promise<void> {
  try {
    await bindOrSay({ deps, env });
  } catch (thrown: unknown) {
    try {
      deps.report({ line: `${NOT_RECORDED} ${thrownWords({ thrown })}` });
    } catch {
      // The printer itself failed, so there is nowhere left to say it; `start` still returns its own code.
    }
  }
}

/** The binding's straight line: claim, vouch, read, decide, append — each refusal one printed line. */
async function bindOrSay({
  env,
  deps,
}: {
  env: Readonly<Record<string, string | undefined>>;
  deps: AppTranscriptBindingDeps;
}): Promise<void> {
  const claimed = appSessionClaim({ detection: deps.detect({ env }), env });
  if (claimed.isErr()) {
    deps.report({ line: `${NOT_RECORDED} ${claimed.error.message}` });
    return;
  }
  const claim = claimed.value;
  if (claim === undefined) {
    return;
  }
  const vouched = await verifyAppSessionOrigin({ claim, transport: deps.transport });
  if (vouched.isErr()) {
    deps.report({ line: `${NOT_RECORDED} ${vouched.error.message}` });
    return;
  }
  const text = deps.readLedger();
  if (text.isErr()) {
    deps.report({ line: `${NOT_RECORDED} ${text.error.join("; ")}` });
    return;
  }
  const parsed = parseSessionLog({ text: text.value });
  const lines = text.value.split("\n");
  // Only a line that will not read AND names this app session could be its row or its binding; any other is a
  // different session's, often a newer checkout's, and refusing on it would leave every app seat unbound.
  const ours = parsed.unreadable.filter((lineNumber) => lines[lineNumber - 1]!.includes(claim.appSessionId));
  if (ours.length > 0) {
    deps.report({
      line: `${NOT_RECORDED} session ledger line ${ours.join(", ")} will not read and names app session ${claim.appSessionId}, so whether this seat is already bound is unknown`,
    });
    return;
  }
  const plan = appTranscriptBindingPlan({
    appSessionId: claim.appSessionId,
    items: foldSessions({ events: parsed.events }),
    transcriptId: claim.session.id,
    tsIso: deps.nowIso(),
    vendor: appVendorOf({ session: claim.session }),
  });
  actOnPlan({ appSessionId: claim.appSessionId, deps, plan, transcriptId: claim.session.id });
}

/**
 * Carry out one decided binding: append its line, say nothing for a row already bound to this transcript, or print
 * why nothing was written.
 *
 * @param appSessionId the app's id for the seat, named in a printed line
 * @param transcriptId the transcript the seat claimed, named beside a conflicting one
 */
function actOnPlan({
  deps,
  plan,
  appSessionId,
  transcriptId,
}: {
  deps: AppTranscriptBindingDeps;
  plan: AppTranscriptBindingPlan;
  appSessionId: string;
  transcriptId: string;
}): void {
  switch (plan.kind) {
    case "append": {
      deps.append({ event: plan.event });
      return;
    }
    case "already-bound": {
      return;
    }
    case "conflict": {
      deps.report({
        line: `${NOT_RECORDED} app session ${appSessionId} is already bound to ${plan.recordedVendor} transcript ${plan.recordedTranscriptId}, not ${transcriptId}; the first binding stands`,
      });
      return;
    }
    case "no-open-row": {
      deps.report({ line: `${NOT_RECORDED} the session ledger holds no open app row for app:${appSessionId}` });
      return;
    }
    default: {
      const never: never = plan;
      return never;
    }
  }
}

/**
 * Bind this seat's transcript for real: the process environment, the installed app's socket, and `home`'s ledger.
 *
 * @param home the state home whose session ledger holds the seat's row
 */
export async function bindAppTranscriptAfterStart({ home }: { home: string }): Promise<void> {
  await bindAppTranscriptOver({
    deps: {
      append: ({ event }) => {
        appendSessionEvent({ event, home });
      },
      detect: detectSupervisorSession,
      nowIso: () => new Date().toISOString(),
      readLedger: () => readSessionLogTextChecked({ home }),
      report: ({ line }) => {
        logger.error({ msg: line });
      },
      transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
    },
    env: process.env,
  });
}
