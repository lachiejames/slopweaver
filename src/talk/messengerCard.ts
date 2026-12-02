/**
 * The owner's Claude Messenger card, as a launch spec: the one visible desktop-app card `talk messenger` opens when
 * no ChatGPT plan row may take the typed conversation (`./messengerArm.ts`). Pure.
 *
 * One card per owner, found again by its ledger key: `talk messenger` reuses a live card under
 * {@link TALK_MESSENGER_LEDGER_KEY} rather than opening a second one, so the key is the card's identity. It runs in the
 * declared main checkout on its own branch, loads the supervisor template, and carries `purpose: "messenger"`, which
 * is what makes the app keep its turns as conversation events (`docs/session-harness/messenger-conversation.md`).
 * The bootstrap message is the card's first instruction, never a conversation event: the app keeps it out of the
 * history it serves. No role, credential or plan choice is set here — the app launch's own credential gate routes
 * and records the login, and a reused card keeps the model, effort and login it opened on.
 */
import type { HarnessLaunchSpec } from "../sessionHarness/launch.js";

/** The ledger key, launch key and lock name of the owner's Messenger card: one card, found again by it. */
export const TALK_MESSENGER_LEDGER_KEY = "talk-messenger:owner";

/** The title the card shows. */
const TALK_MESSENGER_TITLE = "Messenger";

/** The card's first instruction: what it is for, and that the page gives it no tools of its own. */
export const TALK_MESSENGER_BOOTSTRAP =
  "You are the owner's Claude Messenger in this visible card. Answer each owner message directly. Use the tools and " +
  "skills available inside this card when needed; the Messenger page provides no tools.";

/** The model a NEW card boots on. */
const MESSENGER_MODEL = "opus";

/** How hard a NEW card thinks. */
const MESSENGER_EFFORT = "high";

/**
 * The launch spec of a new Messenger card.
 *
 * @param branch the branch the main checkout holds, which the card runs on
 * @param checkout the declared main checkout of the repository serving the verb, the card's directory
 * @param openedAtIso when the launch was decided
 * @returns the spec, every field named
 */
export function messengerLaunchSpec({
  branch,
  checkout,
  openedAtIso,
}: {
  branch: string;
  checkout: string;
  openedAtIso: string;
}): HarnessLaunchSpec {
  return {
    baseBranch: undefined,
    branch,
    directory: checkout,
    directoryExists: true,
    effort: MESSENGER_EFFORT,
    host: "claude-code",
    initialMessage: TALK_MESSENGER_BOOTSTRAP,
    launchKey: TALK_MESSENGER_LEDGER_KEY,
    ledgerKey: TALK_MESSENGER_LEDGER_KEY,
    model: MESSENGER_MODEL,
    openedAtIso,
    purpose: "messenger",
    registeredName: undefined,
    repoRoot: checkout,
    respondingToHandle: undefined,
    template: "supervisor",
    title: TALK_MESSENGER_TITLE,
  };
}
