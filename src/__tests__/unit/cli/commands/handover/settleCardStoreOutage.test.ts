/**
 * `handover settle` over a relay's open hand card when the hand-step register's store cannot be reached: the
 * effect refuses by name and writes nothing, never reading the outage as a register with nothing open.
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it } from "vitest";

import { performSettleCard, planSettleCard } from "../../../../../cli/commands/handover/settleCardRun.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { unavailableHandRegister } from "../../../../handRegisterFixture.js";
import {
  ANCHOR,
  home,
  NOW,
  postOpen,
  register,
  registerFile,
  relayOver,
  SLUG,
  useSettleCardHome,
  WITNESS,
} from "./settleCardFixture.js";

useSettleCardHome();

describe("handover settle over a relay's open hand card, its register's store down", () => {
  beforeEach(async () => {
    await postOpen({ id: "iso-drafts" });
  });

  it("refuses the effect when the register's store cannot be reached, and writes nothing", async () => {
    relayOver({ about: "hand:iso-drafts" });
    const plan = unwrap(
      await planSettleCard({
        anchor: ANCHOR,
        bySession: "s",
        disposition: { kind: "done" },
        filedFrom: [],
        home,
        nowIso: NOW,
        register,
        settlement: "answered",
        slug: SLUG,
        witness: WITNESS,
      }),
    ).card;
    const before = readFileSync(registerFile(), "utf8");
    const refused = unwrapErr(
      await performSettleCard({
        bySession: "s",
        home,
        nowIso: NOW,
        plan,
        register: unavailableHandRegister(),
        slug: SLUG,
      }),
    );
    expect(refused.code).toBe("CARD_REGISTER_FAILED");
    expect(readFileSync(registerFile(), "utf8")).toBe(before);
  });
});
