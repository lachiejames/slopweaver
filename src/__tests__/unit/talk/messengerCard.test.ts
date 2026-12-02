/**
 * The Messenger card's launch spec, and `openOrReuseMessengerCard`'s order over recording fakes: the lock first and
 * released last, a live card reused untouched, a new one launched only when none is live, history read under the
 * lock, and a launch that may have left a card open reported as such and never relaunched.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result, unwrap, unwrapErr } from "#lib/result.js";
import type { OperationLockHandle } from "../../../admit/operationLock.js";
import { OperationLockAcquireErrors } from "../../../admit/operationLockHeld.js";
import { acquireUserRuntimeLock, type RuntimeLockError } from "../../../admit/runtimeLock.js";
import {
  type MessengerCardDeps,
  openOrReuseMessengerCard,
  productionMessengerCardDeps,
} from "../../../cli/commands/talk/messengerCardRun.js";
import { type AppConversationError, AppConversationErrors } from "../../../sessionHarness/appConversation.js";
import { appLaunchSpecOf } from "../../../sessionHarness/appLaunchSpec.js";
import { planFromLaunchSpec } from "../../../sessionHarness/cmuxLaunch.js";
import type { ConversationRead } from "../../../sessionHarness/conversationWire.js";
import {
  type SessionHarnessError,
  SessionHarnessErrors,
  type SessionLaunchFailedError,
} from "../../../sessionHarness/errors.js";
import type { HarnessLaunchSpec, HarnessOpenedSession } from "../../../sessionHarness/launch.js";
import type { HarnessSession } from "../../../sessionHarness/sessionHarness.js";
import {
  messengerLaunchSpec,
  TALK_MESSENGER_BOOTSTRAP,
  TALK_MESSENGER_LEDGER_KEY,
} from "../../../talk/messengerCard.js";

const NOW = "2026-12-03T04:00:00.000Z";
const HOME = "/state/home";

const HISTORY: ConversationRead = {
  cut: null,
  events: [{ atIso: NOW, clientTurnId: "m-1", kind: "turn-started", seq: 1, text: "hello", turnId: "t-1" }],
  nextAfter: 1,
};

function card({ id, key }: { id: string; key: string | undefined }): HarnessSession {
  return {
    description: key,
    directory: "/work/main",
    groupId: "app",
    handle: `app:${id}`,
    id,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: "Messenger",
  };
}

const OPENED: HarnessOpenedSession = {
  bootEvidence: { by: "event", confirmed: true },
  delivery: { kind: "witnessed", witness: { by: "submitted-message", confirmed: true } },
  endpointHandle: "app:new",
  endpointId: "new",
  handle: "app:new",
  initialMessage: TALK_MESSENGER_BOOTSTRAP,
  sessionId: "new",
};

/** Fakes recording each effect in the order it ran; every answer overridable. */
function recordingDeps({
  lock = ok(true),
  listed = ok([]),
  checkout = ok("/work/main"),
  detached = false,
  launched = ok(OPENED),
  history = ok(HISTORY),
}: {
  lock?: Result<true, RuntimeLockError>;
  listed?: Result<readonly HarnessSession[], SessionHarnessError>;
  checkout?: Result<string>;
  detached?: boolean;
  launched?: Result<HarnessOpenedSession, SessionLaunchFailedError>;
  history?: Result<ConversationRead, AppConversationError>;
} = {}): { deps: MessengerCardDeps; calls: string[]; specs: HarnessLaunchSpec[] } {
  const calls: string[] = [];
  const specs: HarnessLaunchSpec[] = [];
  const handle: OperationLockHandle = {
    release: () => {
      calls.push("release");
    },
    stillHeld: () => true,
    stoleFromPid: undefined,
  };
  const deps: MessengerCardDeps = {
    acquireLock: ({ key }) => {
      calls.push(`lock ${key}`);
      return lock.map(() => handle);
    },
    branchAt: ({ cwd }) => {
      calls.push(`branch ${cwd}`);
      return detached ? undefined : "main";
    },
    checkout: ({ home, verb }) => {
      calls.push(`checkout ${home} ${verb}`);
      return checkout;
    },
    history: async ({ sessionId }) => {
      calls.push(`history ${sessionId}`);
      return history;
    },
    launch: async ({ spec }) => {
      calls.push("launch");
      specs.push(spec);
      return launched;
    },
    list: async () => {
      calls.push("list");
      return listed;
    },
    nowIso: () => NOW,
  };
  return { calls, deps, specs };
}

describe("messengerLaunchSpec", () => {
  it("is exactly the owner's Messenger card: opus, high, supervisor template, the main checkout, purpose messenger", () => {
    expect(messengerLaunchSpec({ branch: "main", checkout: "/work/main", openedAtIso: NOW })).toStrictEqual({
      baseBranch: undefined,
      branch: "main",
      directory: "/work/main",
      directoryExists: true,
      effort: "high",
      host: "claude-code",
      initialMessage: TALK_MESSENGER_BOOTSTRAP,
      launchKey: "talk-messenger:owner",
      ledgerKey: "talk-messenger:owner",
      model: "opus",
      openedAtIso: NOW,
      purpose: "messenger",
      registeredName: undefined,
      repoRoot: "/work/main",
      respondingToHandle: undefined,
      template: "supervisor",
      title: "Messenger",
    });
  });

  it("reaches the app's wire with its purpose, once the credential gate routes it a login", () => {
    const spec = messengerLaunchSpec({ branch: "main", checkout: "/work/main", openedAtIso: NOW });
    const gated = { ...planFromLaunchSpec({ spec }), credentialStoreDir: "/home/claude-plan-1" };
    const wire = unwrap(
      appLaunchSpecOf({
        gated,
        ledgerHome: undefined,
        operation: "open",
        pluginDir: undefined,
        spec,
        stateHome: undefined,
      }),
    );
    expect(wire).toMatchObject({
      effort: "high",
      ledgerKey: "talk-messenger:owner",
      model: "opus",
      purpose: "messenger",
      vendor: "claude",
    });
  });
});

describe("openOrReuseMessengerCard", () => {
  it("launches a new card when none is live: lock, list, checkout, branch, launch, history, release", async () => {
    const { calls, deps, specs } = recordingDeps();
    const opened = unwrap(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(opened).toStrictEqual({
      history: HISTORY,
      session: { handle: "app:new", reused: false, sessionId: "new" },
    });
    expect(calls).toStrictEqual([
      `lock ${TALK_MESSENGER_LEDGER_KEY}`,
      "list",
      `checkout ${HOME} talk messenger`,
      "branch /work/main",
      "launch",
      "history new",
      "release",
    ]);
    expect(specs).toStrictEqual([messengerLaunchSpec({ branch: "main", checkout: "/work/main", openedAtIso: NOW })]);
  });

  it("reuses the NEWEST live Messenger card untouched, launching nothing and resolving no checkout", async () => {
    const listed = ok([
      card({ id: "old", key: TALK_MESSENGER_LEDGER_KEY }),
      card({ id: "seat", key: "some-run" }),
      card({ id: "newest", key: TALK_MESSENGER_LEDGER_KEY }),
      card({ id: "keyless", key: undefined }),
    ]);
    const { calls, deps, specs } = recordingDeps({ listed });
    const reused = unwrap(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(reused.session).toStrictEqual({ handle: "app:newest", reused: true, sessionId: "newest" });
    expect(calls).toStrictEqual([`lock ${TALK_MESSENGER_LEDGER_KEY}`, "list", "history newest", "release"]);
    expect(specs).toStrictEqual([]);
  });

  it("refuses at once on a held lock, listing and launching nothing, and releases nothing it never took", async () => {
    const lock = err(OperationLockAcquireErrors.contended({ message: "held by pid 42" }));
    const { calls, deps } = recordingDeps({ lock });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused).toStrictEqual({
      code: "MESSENGER_LOCK_UNAVAILABLE",
      message: "the Messenger card's lock was not taken, so no card was listed or opened — held by pid 42",
    });
    expect(calls).toStrictEqual([`lock ${TALK_MESSENGER_LEDGER_KEY}`]);
  });

  it("excludes a run under ANOTHER home: the real lock is the user's, so it lists and launches nothing", async () => {
    const held = unwrap(acquireUserRuntimeLock({ key: TALK_MESSENGER_LEDGER_KEY, nowIso: NOW }));
    try {
      const { calls, deps } = recordingDeps();
      const refused = unwrapErr(
        await openOrReuseMessengerCard({
          deps: { ...deps, acquireLock: acquireUserRuntimeLock },
          home: "/state/another-home",
        }),
      );
      expect(refused.code).toBe("MESSENGER_LOCK_UNAVAILABLE");
      expect(calls).toStrictEqual([]);
    } finally {
      held.release();
    }
    const { calls, deps } = recordingDeps();
    unwrap(await openOrReuseMessengerCard({ deps: { ...deps, acquireLock: acquireUserRuntimeLock }, home: HOME }));
    expect(calls[0]).toBe("list");
  });

  it("takes the user's lock in production, never a home's", () => {
    expect(productionMessengerCardDeps({ explicitHome: "/state/home" }).acquireLock).toBe(acquireUserRuntimeLock);
  });

  it("refuses when the app cannot be listed, launching nothing, and still releases the lock", async () => {
    const listed = err(
      SessionHarnessErrors.operationFailed({
        causeCode: "APP_UNREACHABLE",
        message: "no app socket",
        operation: "list",
      }),
    );
    const { calls, deps } = recordingDeps({ listed });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused.code).toBe("APP_LIST_FAILED");
    expect(refused.message).toBe("the desktop app could not be asked for a live Messenger card — no app socket");
    expect(calls).toStrictEqual([`lock ${TALK_MESSENGER_LEDGER_KEY}`, "list", "release"]);
  });

  it("refuses a missing main checkout before any launch", async () => {
    const { calls, deps } = recordingDeps({ checkout: err(["talk messenger: no declared main checkout"]) });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused).toStrictEqual({
      code: "MAIN_CHECKOUT_UNAVAILABLE",
      message: "no Messenger card is live and a new one has nowhere to run — talk messenger: no declared main checkout",
    });
    expect(calls.includes("launch")).toBe(false);
    expect(calls.at(-1)).toBe("release");
  });

  it("refuses a main checkout on a detached HEAD before any launch", async () => {
    const { calls, deps } = recordingDeps({ detached: true });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused.code).toBe("MAIN_CHECKOUT_UNAVAILABLE");
    expect(refused.message).toContain("the main checkout /work/main names no branch");
    expect(calls.includes("launch")).toBe(false);
    expect(calls.at(-1)).toBe("release");
  });

  it("reports a launch whose bootstrap is unproven as possibly open, never relaunching or reading history", async () => {
    const launched = err(
      SessionHarnessErrors.launchFailed({
        initialMessageUnproven: true,
        message: "nothing saw the bootstrap submitted",
        opened: { endpointHandle: "app:new", handle: "app:new", sessionId: "new" },
        operation: "open",
      }),
    );
    const { calls, deps } = recordingDeps({ launched });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused).toStrictEqual({
      code: "APP_LAUNCH_FAILED",
      message:
        "the Messenger card did not launch — nothing saw the bootstrap submitted; a card may be open, so nothing is " +
        "relaunched beside it: the next talk messenger reuses it once it is live",
      sessionMayBeOpen: true,
    });
    expect(calls.filter((call) => call === "launch")).toStrictEqual(["launch"]);
    expect(calls.at(-1)).toBe("release");
    expect(calls.some((call) => call.startsWith("history"))).toBe(false);
  });

  it("reports an unanswered open as possibly open too: the app may still open the card", async () => {
    const launched = err(
      SessionHarnessErrors.launchFailed({
        message: "the app never answered",
        operation: "open",
        prepareUnanswered: true,
      }),
    );
    const { deps } = recordingDeps({ launched });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused.code).toBe("APP_LAUNCH_FAILED");
    expect(refused).toMatchObject({ sessionMayBeOpen: true });
  });

  it("reports a launch refused before anything opened as nothing open", async () => {
    const launched = err(
      SessionHarnessErrors.launchFailed({ message: "app harness: no plan routed this Claude seat", operation: "open" }),
    );
    const { deps } = recordingDeps({ launched });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused).toStrictEqual({
      code: "APP_LAUNCH_FAILED",
      message: "the Messenger card did not launch — app harness: no plan routed this Claude seat; nothing was opened",
      sessionMayBeOpen: false,
    });
  });

  it("reports a history read that failed on a card that is open, naming the card, and releases the lock", async () => {
    const history = err(
      AppConversationErrors.fromTransport({
        failure: { causeCode: "ECONNREFUSED", kind: "unreachable", message: "the app socket refused" },
        kind: "conversation.history.read",
      }),
    );
    const { calls, deps } = recordingDeps({ history });
    const refused = unwrapErr(await openOrReuseMessengerCard({ deps, home: HOME }));
    expect(refused).toStrictEqual({
      code: "CONVERSATION_HISTORY_FAILED",
      message: "the Messenger card app:new is open, and its conversation could not be read — the app socket refused",
    });
    expect(calls.at(-1)).toBe("release");
  });
});
