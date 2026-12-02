/**
 * Why `talk messenger` opened no Messenger: each failure the verb's `--json` names by code, so the console page
 * branches on the code and shows the message. Its own union, because each is a different fact the page acts on — a
 * register that would not read decides no provider at all, a ChatGPT composition that failed after routing never
 * falls to Claude, and a Claude launch that may have left a card open must not be retried beside it.
 */
import type { RuntimeLockError } from "../../../admit/runtimeLock.js";
import type { CodexSeatRegisterUnreadableError } from "../../../codex/seatDecisionErrors.js";
import type { AppConversationError } from "../../../sessionHarness/appConversation.js";
import type { SessionHarnessError, SessionLaunchFailedError } from "../../../sessionHarness/errors.js";
import { launchLeftSessionOpen } from "../../../sessionHarness/launch.js";
import type { TalkOfferCompositionError } from "./offerComposition.js";

/** The plan register would not read, so no provider was decided. */
export interface MessengerRegisterUnreadableError {
  readonly code: "REGISTER_UNREADABLE";
  readonly message: string;
}

/** A ChatGPT row was routed, and its offer could not be composed. Never a reason to open the Claude card. */
export interface MessengerChatGptCompositionFailedError {
  readonly code: "CHATGPT_COMPOSITION_FAILED";
  readonly message: string;
}

/** Another `talk messenger` holds the Messenger card's lock, or the lock could not be taken. */
export interface MessengerLockUnavailableError {
  readonly code: "MESSENGER_LOCK_UNAVAILABLE";
  readonly message: string;
}

/** No declared main checkout serves this repository on a branch, so a new card has nowhere to run. */
export interface MessengerMainCheckoutUnavailableError {
  readonly code: "MAIN_CHECKOUT_UNAVAILABLE";
  readonly message: string;
}

/** The desktop app could not be asked which cards are live. */
export interface MessengerAppListFailedError {
  readonly code: "APP_LIST_FAILED";
  readonly message: string;
}

/** The app launch failed; `sessionMayBeOpen` says a card may be standing anyway, so nothing is relaunched beside it. */
export interface MessengerAppLaunchFailedError {
  readonly code: "APP_LAUNCH_FAILED";
  readonly message: string;
  readonly sessionMayBeOpen: boolean;
}

/** The card is open, and its conversation history could not be read. */
export interface MessengerConversationHistoryFailedError {
  readonly code: "CONVERSATION_HISTORY_FAILED";
  readonly message: string;
}

/** Why `talk messenger` opened no Messenger. */
export type TalkMessengerError =
  | MessengerRegisterUnreadableError
  | MessengerChatGptCompositionFailedError
  | MessengerLockUnavailableError
  | MessengerMainCheckoutUnavailableError
  | MessengerAppListFailedError
  | MessengerAppLaunchFailedError
  | MessengerConversationHistoryFailedError;

/**
 * Whether a failed launch may have left a card standing: something was opened, the bootstrap went into a live card,
 * or the app never answered the open and may still open one.
 *
 * @param failure the launch's failure
 * @returns true when a card may be open
 */
function launchMayHaveOpened({ failure }: { failure: SessionLaunchFailedError }): boolean {
  return failure.opened !== undefined || launchLeftSessionOpen({ failure }) || failure.prepareUnanswered === true;
}

/** Factories for {@link TalkMessengerError}, each message the line the verb prints after `talk messenger: `. */
export const TalkMessengerErrors = {
  appLaunchFailed: ({ cause }: { cause: SessionLaunchFailedError }): MessengerAppLaunchFailedError => {
    const sessionMayBeOpen = launchMayHaveOpened({ failure: cause });
    let after = "nothing was opened";
    if (sessionMayBeOpen) {
      after =
        "a card may be open, so nothing is relaunched beside it: the next talk messenger reuses it once it is live";
    }
    return {
      code: "APP_LAUNCH_FAILED",
      message: `the Messenger card did not launch — ${cause.message}; ${after}`,
      sessionMayBeOpen,
    };
  },
  appListFailed: ({ cause }: { cause: SessionHarnessError }): MessengerAppListFailedError => ({
    code: "APP_LIST_FAILED",
    message: `the desktop app could not be asked for a live Messenger card — ${cause.message}`,
  }),
  chatgptCompositionFailed: ({
    cause,
  }: {
    cause: TalkOfferCompositionError;
  }): MessengerChatGptCompositionFailedError => ({
    code: "CHATGPT_COMPOSITION_FAILED",
    message: `a ChatGPT plan row was routed and its offer could not be composed — ${cause.message}`,
  }),
  conversationHistoryFailed: ({
    cause,
    handle,
  }: {
    cause: AppConversationError;
    handle: string;
  }): MessengerConversationHistoryFailedError => ({
    code: "CONVERSATION_HISTORY_FAILED",
    message: `the Messenger card ${handle} is open, and its conversation could not be read — ${cause.message}`,
  }),
  lockUnavailable: ({ cause }: { cause: RuntimeLockError }): MessengerLockUnavailableError => ({
    code: "MESSENGER_LOCK_UNAVAILABLE",
    message: `the Messenger card's lock was not taken, so no card was listed or opened — ${cause.message}`,
  }),
  mainCheckoutUnavailable: ({ detail }: { detail: string }): MessengerMainCheckoutUnavailableError => ({
    code: "MAIN_CHECKOUT_UNAVAILABLE",
    message: `no Messenger card is live and a new one has nowhere to run — ${detail}`,
  }),
  registerUnreadable: ({ cause }: { cause: CodexSeatRegisterUnreadableError }): MessengerRegisterUnreadableError => ({
    code: "REGISTER_UNREADABLE",
    message: `no provider was decided — ${cause.message}`,
  }),
} as const;
