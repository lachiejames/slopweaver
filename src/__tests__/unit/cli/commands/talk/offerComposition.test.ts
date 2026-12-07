/**
 * `composePlanOffer`, the report `talk offer --json` prints and `talk messenger`'s ChatGPT arm carries, pinned over
 * injected reads: the routed row's home and alias, the launch facts, which mint, and the exact bytes in their order.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "#lib/result.js";
import {
  composePlanOffer,
  type OfferCompositionReads,
  type OwnerMint,
} from "../../../../../cli/commands/talk/offerComposition.js";
import type { CodexSeatRoute } from "../../../../../cmux/seatRoute.js";
import type { TalkContinuity } from "../../../../../talk/continuity.js";
import { TEST_INSTANCE_LEFT_OUT, testInstanceMint } from "../../../../../talk/mintContext.js";
import { PlanLaunchErrors } from "../../../../../talk/planLaunchErrors.js";
import { planOfferComposition } from "../../../../../talk/planSession.js";
import { DEFAULT_TALK_PLAN_VOICE } from "../../../../../talk/planVoices.js";

const ROUTE: CodexSeatRoute = {
  destination: { alias: "codex-two", codexHome: "/stores/codex-two" },
  why: "ranked first",
};
const NOW = "2026-12-03T04:00:00.000Z";
const FACTS = { executable: "/vendored/codex", mcpServers: ["linear", "notion"], unsetEnv: ["OPENAI_API_KEY"] };

const TYPED_E2E = {
  carried: false,
  home: undefined,
  json: true,
  mode: "fresh",
  planHome: undefined,
  testInstance: "e2e",
  typed: true,
  voice: DEFAULT_TALK_PLAN_VOICE,
} as const;

const EMPTY_CONTINUITY: TalkContinuity = {
  builtIso: NOW,
  calls: [],
  knowledge: [],
  rulings: [],
  sinceIso: NOW,
  steers: [],
  typed: [],
  unread: [{ section: "rulings", why: "the register would not open" }],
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

/** Reads over literals, recording which homes the owner's mint was asked for. */
function readsOver({ ownerHomes }: { ownerHomes: string[] }): OfferCompositionReads {
  return {
    launchFacts: () => ok(FACTS),
    nowIso: () => NOW,
    ownerMint: async ({ home }) => {
      ownerHomes.push(home);
      return OWNER_MINT;
    },
  };
}

describe("composePlanOffer", () => {
  it("composes a test instance's typed offer exactly, on the routed row, reading none of the owner's state", async () => {
    const ownerHomes: string[] = [];
    const composed = unwrap(
      await composePlanOffer({ args: TYPED_E2E, home: "/h", reads: readsOver({ ownerHomes }), routed: ROUTE }),
    );
    const mint = testInstanceMint({ builtIso: NOW, mode: "fresh" });
    const expected = {
      ...planOfferComposition({
        codexHome: "/stores/codex-two",
        context: undefined,
        executable: "/vendored/codex",
        mcpServers: ["linear", "notion"],
        opener: mint.opener,
        planAlias: "codex-two",
        surface: "typed",
        unsetEnv: ["OPENAI_API_KEY"],
        voice: DEFAULT_TALK_PLAN_VOICE,
      }),
      continuity: undefined,
      pack: { leftOut: TEST_INSTANCE_LEFT_OUT },
      reopenReminder: null,
      voiceBrief: { bytes: 0, kind: "left-out", why: TEST_INSTANCE_LEFT_OUT },
    };
    expect(JSON.stringify(composed.report)).toBe(JSON.stringify(expected));
    expect(composed.report.surface).toBe("typed");
    expect(composed.report.appServer.codexHome).toBe("/stores/codex-two");
    expect(composed.report.appServer.planAlias).toBe("codex-two");
    expect(composed.stubbedMcpServers).toBe(2);
    expect(ownerHomes).toStrictEqual([]);
  });

  it("composes the owner's typed offer from the owner's mint, reporting its continuity, pack and brief", async () => {
    const ownerHomes: string[] = [];
    const args = { ...TYPED_E2E, testInstance: undefined };
    const composed = unwrap(
      await composePlanOffer({ args, home: "/h", reads: readsOver({ ownerHomes }), routed: ROUTE }),
    );
    expect(ownerHomes).toStrictEqual(["/h"]);
    expect(composed.report.thread.developerInstructions).toBe(
      planOfferComposition({
        codexHome: "/stores/codex-two",
        context: "VOICE BRIEF\n\nCONTINUITY",
        executable: "/vendored/codex",
        mcpServers: ["linear", "notion"],
        opener: "Welcome back.",
        planAlias: "codex-two",
        surface: "typed",
        unsetEnv: ["OPENAI_API_KEY"],
        voice: DEFAULT_TALK_PLAN_VOICE,
      }).thread.developerInstructions,
    );
    expect({
      continuity: composed.report.continuity,
      pack: composed.report.pack,
      reopenReminder: composed.report.reopenReminder,
      voiceBrief: composed.report.voiceBrief,
    }).toStrictEqual({
      continuity: { bytes: 10, steers: 0, typed: 0, unread: ["rulings"] },
      pack: { leftOut: "no pack stored" },
      reopenReminder: null,
      voiceBrief: { bytes: 11, kind: "configured" },
    });
  });

  it("refuses with the launch facts' own message when the vendored CLI will not resolve, minting nothing", async () => {
    const ownerHomes: string[] = [];
    const reads: OfferCompositionReads = {
      ...readsOver({ ownerHomes }),
      launchFacts: () => err(PlanLaunchErrors.cliAbsent({ path: "/vendored/codex" })),
    };
    const refused = unwrapErr(
      await composePlanOffer({ args: { ...TYPED_E2E, testInstance: undefined }, home: "/h", reads, routed: ROUTE }),
    );
    expect(refused).toStrictEqual({
      code: "LAUNCH_FACTS_UNAVAILABLE",
      message: "the vendored Codex CLI is not at /vendored/codex — run yarn install",
    });
    expect(ownerHomes).toStrictEqual([]);
  });
});
