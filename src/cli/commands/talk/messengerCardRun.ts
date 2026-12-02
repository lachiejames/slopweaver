/**
 * Open or reuse the owner's Claude Messenger card, and read its conversation so far — `talk messenger`'s Claude arm.
 *
 * Everything happens under ONE runtime lock named for the card (`../../../talk/messengerCard.ts`), so two pages
 * opening at once list, launch and read one after the other and the second reuses what the first opened. The lock is
 * the USER's, not a home's (`../../../admit/runtimeLock.ts` `acquireUserRuntimeLock`): the desktop app is one per user
 * and every home lists and launches into the same one, so a per-home lock would let two runs under two homes both see
 * no card and both open one. In order:
 *
 * 1. take the lock, or refuse at once (never waits);
 * 2. list the app's live cards and reuse the newest whose ledger key is the Messenger's, untouched — its model,
 *    effort and login stay its own;
 * 3. with none live, resolve the declared main checkout of the repository serving this verb and its branch, and
 *    launch a new card through the recording app launcher: a visible card the owner can watch and stop, and a session
 *    ledger row — never `cmux spawn`, never a board row;
 * 4. read the card's bounded history while the lock is still held;
 * 5. release the lock, whatever happened.
 *
 * Nothing waits for the bootstrap turn to settle: the app answers a launch once the bootstrap is delivered, the
 * bootstrap is never a conversation event, and an owner turn sent while it runs is queued behind it
 * (`docs/session-harness/messenger-conversation.md`). A launch that failed with a card possibly open is reported as
 * such and never relaunched in the same run: the next run lists it under the same lock and reuses it.
 *
 * Every effect is a dependency, so the order is proved over fakes; {@link productionMessengerCardDeps} is the one
 * production composition.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { OperationLockHandle } from "../../../admit/operationLock.js";
import { acquireUserRuntimeLock, type RuntimeLockError } from "../../../admit/runtimeLock.js";
import { runningCheckoutBranch } from "../../../lib/gitRepo.js";
import { checkoutForRunningRepo } from "../../../live/checkout/checkoutForRepo.js";
import { type AppConversationError, readAppConversationHistory } from "../../../sessionHarness/appConversation.js";
import { appSessionHarnessOver } from "../../../sessionHarness/appHarness.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { ConversationRead } from "../../../sessionHarness/conversationWire.js";
import type { SessionHarnessError, SessionLaunchFailedError } from "../../../sessionHarness/errors.js";
import { recordingLauncherForHarness } from "../../../sessionHarness/harnessLauncher.js";
import type { HarnessLaunchSpec, HarnessOpenedSession } from "../../../sessionHarness/launch.js";
import { closeHarnessSpawnDeps, productionHarnessSpawnDeps } from "../../../sessionHarness/recordedSpawn.js";
import type { HarnessSession } from "../../../sessionHarness/sessionHarness.js";
import { messengerLaunchSpec, TALK_MESSENGER_LEDGER_KEY } from "../../../talk/messengerCard.js";
import { type TalkMessengerError, TalkMessengerErrors } from "./messengerErrors.js";

/** The verb a refusal names. */
const MESSENGER_VERB = "talk messenger";

/** Every effect the Claude arm has on the world. */
export interface MessengerCardDeps {
  /** Take the card's process-lifetime lock, one per user across every home, never waiting. */
  readonly acquireLock: (options: { key: string; nowIso: string }) => Result<OperationLockHandle, RuntimeLockError>;
  /** The declared main checkout of the repository serving this verb. */
  readonly checkout: (options: { home: string; verb: string }) => Result<string>;
  /** The branch a checkout holds, `undefined` on a detached HEAD or an unreadable one. */
  readonly branchAt: (options: { cwd: string }) => string | undefined;
  /** The app's live cards. */
  readonly list: () => Promise<Result<readonly HarnessSession[], SessionHarnessError>>;
  /** Open one new visible card, its ledger row written by the recorder. */
  readonly launch: (options: {
    spec: HarnessLaunchSpec;
  }) => Promise<Result<HarnessOpenedSession, SessionLaunchFailedError>>;
  /** A card's bounded conversation history, at once. */
  readonly history: (options: { sessionId: string }) => Promise<Result<ConversationRead, AppConversationError>>;
  /** The instant now. */
  readonly nowIso: () => string;
}

/** The card the Claude arm serves, and its conversation so far. */
export interface MessengerCardResult {
  readonly session: { readonly sessionId: string; readonly handle: string; readonly reused: boolean };
  readonly history: ConversationRead;
}

/** The card the arm settled on, before its history is read. */
interface MessengerCardSession {
  readonly sessionId: string;
  readonly handle: string;
  readonly reused: boolean;
}

/**
 * The production effects: the home's runtime lock, the declared main checkout, the app socket, and the recording app
 * launcher on fresh spawn deps that are closed once the launch returns.
 *
 * @param explicitHome the state home `--home` named, `undefined` for the environment's own: only an explicit one
 *   confines the new card's own verbs, exactly as `cmux spawn --home` does
 * @returns the deps
 */
export function productionMessengerCardDeps({ explicitHome }: { explicitHome: string | undefined }): MessengerCardDeps {
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  return {
    acquireLock: acquireUserRuntimeLock,
    branchAt: ({ cwd }) => runningCheckoutBranch({ cwd }),
    checkout: ({ home, verb }) => checkoutForRunningRepo({ home, verb }),
    history: async ({ sessionId }) => readAppConversationHistory({ sessionId, transport }),
    launch: async ({ spec }) => {
      const harnessDeps = productionHarnessSpawnDeps({ harness: "app", options: {} });
      try {
        const launcher = recordingLauncherForHarness({
          continuing: undefined,
          harnessDeps,
          home: explicitHome,
          launchVerb: MESSENGER_VERB,
        });
        return await launcher.open({ spec });
      } finally {
        closeHarnessSpawnDeps({ harnessDeps });
      }
    },
    list: async () => appSessionHarnessOver({ transport }).list(),
    nowIso: () => new Date().toISOString(),
  };
}

/**
 * Open or reuse the Messenger card under its lock, and read its history before the lock is released.
 *
 * @param deps every effect the arm has
 * @param home the resolved state home whose profile declares the checkouts; the lock is the user's, never this home's
 * @returns the card and its history, or the one failure that stopped the arm
 */
export async function openOrReuseMessengerCard({
  deps,
  home,
}: {
  deps: MessengerCardDeps;
  home: string;
}): Promise<Result<MessengerCardResult, TalkMessengerError>> {
  const lock = deps.acquireLock({ key: TALK_MESSENGER_LEDGER_KEY, nowIso: deps.nowIso() });
  if (lock.isErr()) {
    return err(TalkMessengerErrors.lockUnavailable({ cause: lock.error }));
  }
  try {
    const card = await liveOrLaunchedCard({ deps, home });
    if (card.isErr()) {
      return err(card.error);
    }
    const history = await deps.history({ sessionId: card.value.sessionId });
    if (history.isErr()) {
      return err(TalkMessengerErrors.conversationHistoryFailed({ cause: history.error, handle: card.value.handle }));
    }
    return ok({ history: history.value, session: card.value });
  } finally {
    lock.value.release();
  }
}

/**
 * The newest live Messenger card, or a new one launched when none is live. Called with the lock held.
 *
 * @returns the card, or the failure that left none
 */
async function liveOrLaunchedCard({
  deps,
  home,
}: {
  deps: MessengerCardDeps;
  home: string;
}): Promise<Result<MessengerCardSession, TalkMessengerError>> {
  const listed = await deps.list();
  if (listed.isErr()) {
    return err(TalkMessengerErrors.appListFailed({ cause: listed.error }));
  }
  const live = listed.value.findLast((session) => session.description === TALK_MESSENGER_LEDGER_KEY);
  if (live !== undefined) {
    return ok({ handle: live.handle, reused: true, sessionId: live.id });
  }
  const checkout = deps.checkout({ home, verb: MESSENGER_VERB });
  if (checkout.isErr()) {
    return err(TalkMessengerErrors.mainCheckoutUnavailable({ detail: checkout.error.join("; ") }));
  }
  const branch = deps.branchAt({ cwd: checkout.value });
  if (branch === undefined) {
    const detail = `the main checkout ${checkout.value} names no branch (a detached HEAD, or no readable repository)`;
    return err(TalkMessengerErrors.mainCheckoutUnavailable({ detail }));
  }
  const spec = messengerLaunchSpec({ branch, checkout: checkout.value, openedAtIso: deps.nowIso() });
  const launched = await deps.launch({ spec });
  if (launched.isErr()) {
    return err(TalkMessengerErrors.appLaunchFailed({ cause: launched.error }));
  }
  return ok({ handle: launched.value.handle, reused: false, sessionId: launched.value.sessionId });
}
