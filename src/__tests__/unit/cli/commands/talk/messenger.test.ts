/**
 * `talk messenger`'s fallback matrix over injected recording fakes, never the real app, home or model: the seat
 * decision runs once; only a refused or unrouted seat opens the Claude card; a routed row whose offer could not be
 * composed fails rather than falling to Claude; an unreadable register opens nothing. And the exact `--json` line
 * for each arm and for each failure code.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result, unwrap, unwrapErr } from "#lib/result.js";
import { OperationLockAcquireErrors } from "../../../../../admit/operationLockHeld.js";
import { parseOfferArgs } from "../../../../../cli/commands/talk/args.js";
import { parseMessengerArgs } from "../../../../../cli/commands/talk/messengerArgs.js";
import type { MessengerCardResult } from "../../../../../cli/commands/talk/messengerCardRun.js";
import { type TalkMessengerError, TalkMessengerErrors } from "../../../../../cli/commands/talk/messengerErrors.js";
import {
  messengerOfferArgs,
  type TalkMessengerDeps,
  talkMessengerJson,
  talkMessengerLines,
  talkMessengerOutcome,
} from "../../../../../cli/commands/talk/messengerRun.js";
import {
  composePlanOffer,
  type OfferCompositionReads,
  type OwnerMint,
  type PlanOfferComposed,
  type TalkOfferCompositionError,
  TalkOfferCompositionErrors,
} from "../../../../../cli/commands/talk/offerComposition.js";
import type { CodexSeatRoute } from "../../../../../cmux/seatRoute.js";
import { type CodexSeatRouteError, CodexSeatRouteErrors } from "../../../../../cmux/seatRouteErrors.js";
import type { CodexRouteExclusion } from "../../../../../codex/fleetTypes.js";
import { type CodexSeatError, CodexSeatErrors } from "../../../../../codex/seatDecisionErrors.js";
import { AppConversationErrors } from "../../../../../sessionHarness/appConversation.js";
import { SessionHarnessErrors } from "../../../../../sessionHarness/errors.js";
import type { TalkContinuity } from "../../../../../talk/continuity.js";
import { PlanLaunchErrors } from "../../../../../talk/planLaunchErrors.js";

const NOW = "2026-12-03T04:00:00.000Z";
const HOME = "/state/home";
const ROUTE: CodexSeatRoute = {
  destination: { alias: "codex-one", codexHome: "/stores/codex-one" },
  why: "ranked first",
};
const FACTS = { executable: "/vendored/codex", mcpServers: ["linear"], unsetEnv: ["OPENAI_API_KEY"] };

const EMPTY_CONTINUITY: TalkContinuity = {
  builtIso: NOW,
  calls: [],
  knowledge: [],
  rulings: [],
  sinceIso: NOW,
  steers: [],
  typed: [],
  unread: [],
};

const OWNER_MINT: OwnerMint = {
  builtIso: NOW,
  context: "VOICE BRIEF\n\nCONTINUITY",
  continuity: EMPTY_CONTINUITY,
  continuityBlock: "CONTINUITY",
  kind: "owner",
  opener: "Welcome back.",
  pack: { kind: "left-out", why: "no pack stored" },
  voiceBrief: { block: "VOICE BRIEF", bytes: 11, kind: "configured" },
};

/** The composition's reads over literals: the vendored CLI present, the owner's mint fixed. */
const READS: OfferCompositionReads = {
  launchFacts: () => ok(FACTS),
  nowIso: () => NOW,
  ownerMint: async () => OWNER_MINT,
};

const CARD: MessengerCardResult = {
  history: { cut: null, events: [], nextAfter: 0 },
  session: { handle: "app:new", reused: false, sessionId: "new" },
};

const EXCLUSION: CodexRouteExclusion = {
  destination: { alias: "codex-one", codexHome: "/stores/codex-one" },
  kind: "paused",
  reason: "paused by the owner",
};

/** One of every route error the router constructs, through its own factory. */
const ROUTE_ERRORS: readonly CodexSeatRouteError[] = [
  CodexSeatRouteErrors.noDestination(),
  CodexSeatRouteErrors.everyDestinationUnavailable({ exclusions: [EXCLUSION] }),
  CodexSeatRouteErrors.planNotRegistered({ alias: "codex-nine", registered: ["codex-one"] }),
  CodexSeatRouteErrors.planUnavailable({ exclusion: EXCLUSION }),
];

const ARGS = unwrap(parseMessengerArgs({ rest: ["--json"] }));

/**
 * Deps that record every call in order: the seat answers `seat`, the composition is the real one over
 * {@link READS} unless `composed` replaces it, and the card answers `card`.
 */
function recordingDeps({
  card = ok(CARD),
  composed,
  seat,
}: {
  card?: Result<MessengerCardResult, TalkMessengerError>;
  composed?: Result<PlanOfferComposed, TalkOfferCompositionError>;
  seat: Result<CodexSeatRoute, CodexSeatError>;
}): { calls: string[]; deps: TalkMessengerDeps } {
  const calls: string[] = [];
  const deps: TalkMessengerDeps = {
    composeOffer: async ({ args, home, routed }) => {
      calls.push(`compose ${home} ${routed.destination.alias}`);
      if (composed !== undefined) {
        return composed;
      }
      return composePlanOffer({ args, home, reads: READS, routed });
    },
    decideSeat: async ({ home }) => {
      calls.push(`seat ${home}`);
      return seat;
    },
    openCard: async ({ home }) => {
      calls.push(`card ${home}`);
      return card;
    },
  };
  return { calls, deps };
}

describe("talkMessengerOutcome — which provider, decided once", () => {
  it("composes the ChatGPT arm on the routed row, the exact offer `talk offer --typed --json` prints", async () => {
    const { calls, deps } = recordingDeps({ seat: ok(ROUTE) });
    const outcome = await talkMessengerOutcome({ args: ARGS, deps, home: HOME });
    const typedOffer = unwrap(parseOfferArgs({ rest: ["--typed", "--json"] }));
    expect(messengerOfferArgs({ home: undefined })).toStrictEqual(typedOffer);
    const expected = unwrap(await composePlanOffer({ args: typedOffer, home: HOME, reads: READS, routed: ROUTE }));
    expect(talkMessengerJson({ outcome })).toBe(
      `{"ok":true,"arm":"chatgpt","offer":${JSON.stringify(expected.report)}}`,
    );
    expect(calls).toStrictEqual([`seat ${HOME}`, `compose ${HOME} codex-one`]);
  });

  it("carries --home into the composed offer exactly as `talk offer --typed --home` would", async () => {
    expect(messengerOfferArgs({ home: "/a/home" })).toStrictEqual(
      unwrap(parseOfferArgs({ rest: ["--typed", "--json", "--home", "/a/home"] })),
    );
  });

  it("opens the Claude card on a refused seat, naming the refusal it fell back on", async () => {
    const refused = CodexSeatErrors.seatRefused({ refusal: "codex-one is at its usage limit" });
    const { calls, deps } = recordingDeps({ seat: err(refused) });
    const outcome = await talkMessengerOutcome({ args: ARGS, deps, home: HOME });
    expect(talkMessengerJson({ outcome })).toBe(
      '{"ok":true,"arm":"claude","selectedBecause":{"code":"SEAT_REFUSED","message":"refusing — codex-one is at its usage limit"},' +
        '"session":{"sessionId":"new","handle":"app:new","reused":false},"history":{"cut":null,"events":[],"nextAfter":0}}',
    );
    expect(calls).toStrictEqual([`seat ${HOME}`, `card ${HOME}`]);
  });

  it("opens the Claude card on every route code an unrouted seat can carry, the route itself never printed", async () => {
    expect(ROUTE_ERRORS.length).toBeGreaterThan(0);
    const selected = await Promise.all(
      ROUTE_ERRORS.map(async (route) => {
        const unrouted = CodexSeatErrors.unrouted({ route });
        const { calls, deps } = recordingDeps({ seat: err(unrouted) });
        const outcome = unwrap(await talkMessengerOutcome({ args: ARGS, deps, home: HOME }));
        return { calls, outcome };
      }),
    );
    expect(selected).toStrictEqual(
      ROUTE_ERRORS.map((route) => ({
        calls: [`seat ${HOME}`, `card ${HOME}`],
        outcome: {
          arm: "claude",
          history: CARD.history,
          selectedBecause: { code: "UNROUTED", message: CodexSeatErrors.unrouted({ route }).message },
          session: CARD.session,
        },
      })),
    );
  });

  it("fails a routed row whose offer could not be composed, never opening the Claude card", async () => {
    const cause = TalkOfferCompositionErrors.launchFactsUnavailable({
      cause: PlanLaunchErrors.cliAbsent({ path: "/vendored/codex" }),
    });
    const { calls, deps } = recordingDeps({ composed: err(cause), seat: ok(ROUTE) });
    const outcome = await talkMessengerOutcome({ args: ARGS, deps, home: HOME });
    expect(talkMessengerJson({ outcome })).toBe(
      '{"ok":false,"error":{"code":"CHATGPT_COMPOSITION_FAILED","message":"a ChatGPT plan row was routed and its offer ' +
        'could not be composed — the vendored Codex CLI is not at /vendored/codex — run yarn install"}}',
    );
    expect(calls).toStrictEqual([`seat ${HOME}`, `compose ${HOME} codex-one`]);
  });

  it("opens nothing on an unreadable register: a broken file is not a plan that cannot pay", async () => {
    const unreadable = CodexSeatErrors.registerUnreadable({ detail: "line 3 is not JSON" });
    const { calls, deps } = recordingDeps({ seat: err(unreadable) });
    const outcome = await talkMessengerOutcome({ args: ARGS, deps, home: HOME });
    expect(talkMessengerJson({ outcome })).toBe(
      '{"ok":false,"error":{"code":"REGISTER_UNREADABLE","message":"no provider was decided — the plan register could ' +
        'not be read — line 3 is not JSON"}}',
    );
    expect(calls).toStrictEqual([`seat ${HOME}`]);
  });

  it("prints the card's own failure as it came, after one seat decision and one card call", async () => {
    const failure = TalkMessengerErrors.lockUnavailable({
      cause: OperationLockAcquireErrors.contended({ message: "held by pid 42" }),
    });
    const refused = CodexSeatErrors.seatRefused({ refusal: "codex-one is paused" });
    const { calls, deps } = recordingDeps({ card: err(failure), seat: err(refused) });
    const outcome = await talkMessengerOutcome({ args: ARGS, deps, home: HOME });
    expect(talkMessengerJson({ outcome })).toBe(
      '{"ok":false,"error":{"code":"MESSENGER_LOCK_UNAVAILABLE","message":"the Messenger card\'s lock was not taken, so ' +
        'no card was listed or opened — held by pid 42"}}',
    );
    expect(calls).toStrictEqual([`seat ${HOME}`, `card ${HOME}`]);
  });
});

describe("talkMessengerJson — one line per failure code", () => {
  it("prints each Claude-card failure code exactly", () => {
    const failures: readonly TalkMessengerError[] = [
      TalkMessengerErrors.mainCheckoutUnavailable({ detail: "no declared main checkout" }),
      TalkMessengerErrors.appListFailed({
        cause: SessionHarnessErrors.operationFailed({
          causeCode: "APP_UNREACHABLE",
          message: "no app socket",
          operation: "list",
        }),
      }),
      TalkMessengerErrors.appLaunchFailed({
        cause: SessionHarnessErrors.launchFailed({
          message: "the app never answered",
          operation: "open",
          prepareUnanswered: true,
        }),
      }),
      TalkMessengerErrors.appLaunchFailed({
        cause: SessionHarnessErrors.launchFailed({ message: "no plan routed this Claude seat", operation: "open" }),
      }),
      TalkMessengerErrors.conversationHistoryFailed({
        cause: AppConversationErrors.fromTransport({
          failure: { causeCode: "ECONNREFUSED", kind: "unreachable", message: "the app socket refused" },
          kind: "conversation.history.read",
        }),
        handle: "app:new",
      }),
    ];
    expect(failures.map((error) => talkMessengerJson({ outcome: err(error) }))).toStrictEqual([
      '{"ok":false,"error":{"code":"MAIN_CHECKOUT_UNAVAILABLE","message":"no Messenger card is live and a new one has nowhere to run — no declared main checkout"}}',
      '{"ok":false,"error":{"code":"APP_LIST_FAILED","message":"the desktop app could not be asked for a live Messenger card — no app socket"}}',
      '{"ok":false,"error":{"code":"APP_LAUNCH_FAILED","message":"the Messenger card did not launch — the app never answered; a card may be open, so nothing is relaunched beside it: the next talk messenger reuses it once it is live","sessionMayBeOpen":true}}',
      '{"ok":false,"error":{"code":"APP_LAUNCH_FAILED","message":"the Messenger card did not launch — no plan routed this Claude seat; nothing was opened","sessionMayBeOpen":false}}',
      '{"ok":false,"error":{"code":"CONVERSATION_HISTORY_FAILED","message":"the Messenger card app:new is open, and its conversation could not be read — the app socket refused"}}',
    ]);
  });
});

describe("talkMessengerLines — the human lines without --json", () => {
  it("names a reused Claude card, why it was chosen, and how much history it carries", () => {
    const lines = talkMessengerLines({
      success: {
        arm: "claude",
        history: { cut: null, events: [], nextAfter: 7 },
        selectedBecause: { code: "SEAT_REFUSED", message: "refusing — codex-one is paused" },
        session: { handle: "app:old", reused: true, sessionId: "old" },
      },
    });
    expect(lines).toStrictEqual([
      "talk messenger: Claude Messenger card app:old (reused), because refusing — codex-one is paused",
      "  history: 0 event(s), next after 7",
    ]);
  });
});

describe("parseMessengerArgs", () => {
  it("parses --home and --json, and refuses a flag it does not take", () => {
    expect(unwrap(parseMessengerArgs({ rest: ["--home", "/a/home", "--json"] }))).toStrictEqual({
      home: "/a/home",
      json: true,
    });
    expect(unwrap(parseMessengerArgs({ rest: [] }))).toStrictEqual({ home: undefined, json: false });
    expect(unwrapErr(parseMessengerArgs({ rest: ["--typed"] })).join(" ")).toContain("--typed");
  });
});
