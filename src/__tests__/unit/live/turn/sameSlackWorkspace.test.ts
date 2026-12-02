/**
 * `sameSlackWorkspace` — whether the bot's identity and the identity a read ran as name one Slack workspace. Could
 * not tell never reads as a match. Pure: literal identities in, a boolean out.
 */
import { describe, expect, it } from "vitest";

import { sameSlackWorkspace } from "../../../../live/turn/dispatch.js";

describe("sameSlackWorkspace", () => {
  it("is true when both identities carry the same team id", () => {
    expect(sameSlackWorkspace({ botIdentity: { teamId: "T1" }, readIdentity: { teamId: "T1" } })).toBe(true);
  });

  it("is false when the team ids disagree", () => {
    expect(sameSlackWorkspace({ botIdentity: { teamId: "T1" }, readIdentity: { teamId: "T2" } })).toBe(false);
  });

  it("is false when the bot identity carries no team id — could not tell never reads as a match", () => {
    expect(sameSlackWorkspace({ botIdentity: {}, readIdentity: { teamId: "T1" } })).toBe(false);
  });

  it("is false when the read identity carries no team id", () => {
    expect(sameSlackWorkspace({ botIdentity: { teamId: "T1" }, readIdentity: {} })).toBe(false);
  });
});
