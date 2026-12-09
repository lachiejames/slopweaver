import { describe, expect, it } from "vitest";

import { mismatchTeam } from "../../../../../cli/commands/turn/dispatchFreshSession.js";
import { neverCalled } from "../../../../../cli/commands/turn/dispatchLaunch.js";

describe("neverCalled", () => {
  it("rejects naming the subagent field it stands in for", async () => {
    await expect(neverCalled({ what: "subagent" })()).rejects.toThrow(
      new Error("subagent should never be called from this dispatch path"),
    );
  });

  it("rejects naming whichever field it was given, so the diagnostic is not one fixed sentence", async () => {
    await expect(neverCalled({ what: "launchVisibleSession" })()).rejects.toThrow(
      new Error("launchVisibleSession should never be called from this dispatch path"),
    );
  });
});

describe("mismatchTeam", () => {
  it("names the team auth.test reported", () => {
    expect(mismatchTeam({ identity: { teamId: "T0SYN000001" } })).toBe("T0SYN000001");
  });

  it("says unknown when auth.test named no team, so the refusal still names which side that was", () => {
    expect(mismatchTeam({ identity: {} })).toBe("unknown");
  });
});
