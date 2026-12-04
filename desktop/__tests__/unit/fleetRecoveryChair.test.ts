/**
 * The supervisor's half of a Recovery result as the app reads and draws it: read strictly, the chair's line first,
 * then why each plan or vendor that fell back did.
 */
import { describe, expect, it } from "vitest";

import { recoveryChairResultOf } from "../../../src/fleet/recoveryChair.js";
import { APP_CODEX_CHAIR_REASON } from "../../../src/supervisor/pinnableChairHost.js";
import { parseRecoveryChair, recoveryChairLines } from "../../src/fleetRecoveryChair";

const CHAIR = {
  outcome: "restarted",
  reason: "the supervisor restarted on Codex plan codex-1",
  restarts: [
    { alias: "claude-1", outcome: "spawn-refused", reason: "the spawn refused claude-1", vendor: "claude" },
    {
      alias: "codex-1",
      outcome: "restarted",
      reason: "it took the supervisor pin",
      sessionId: "chair-2",
      slug: "fresh-supervisor-handoff-9042",
      vendor: "codex",
    },
  ],
};

describe("parseRecoveryChair", () => {
  it("reads the chair the verb prints", () => {
    expect(parseRecoveryChair({ value: CHAIR })).toEqual(CHAIR);
  });

  it("reads a chair that took the pin and then ended as lost", () => {
    const lost = {
      outcome: "not-restarted",
      reason:
        "no supervisor is pinned; the last chair tried, on Claude plan claude-1, the new chair took the pin, then was failed",
      restarts: [
        { alias: "claude-1", outcome: "lost", reason: "the new chair took the pin, then was failed", vendor: "claude" },
      ],
    };
    expect(parseRecoveryChair({ value: lost })).toEqual(lost);
  });

  it("refuses a chair or any restart that is malformed", () => {
    const restart = CHAIR.restarts[1]!;
    const malformed: readonly unknown[] = [
      undefined,
      { ...CHAIR, outcome: "fine" },
      { ...CHAIR, reason: 3 },
      { ...CHAIR, restarts: "none" },
      { ...CHAIR, restarts: [{ ...restart, vendor: "other" }] },
      { ...CHAIR, restarts: [{ ...restart, outcome: "maybe" }] },
      { ...CHAIR, restarts: [{ ...restart, slug: 7 }] },
      { ...CHAIR, restarts: [{ ...restart, alias: undefined }] },
    ];
    expect(malformed.map((value) => parseRecoveryChair({ value }))).toEqual(malformed.map(() => undefined));
  });
});

describe("recoveryChairLines", () => {
  it("opens on the chair's outcome, then says why each plan before the last fell back", () => {
    expect(recoveryChairLines({ chair: parseRecoveryChair({ value: CHAIR })! })).toEqual([
      "Supervisor: restarted. The supervisor restarted on Codex plan codex-1",
      "Tried Claude plan claude-1 first: the spawn refused claude-1",
    ]);
  });

  it("reads and draws the verb's own 'no supervisor is running' result with the parser it already ships", () => {
    // The verb's real builder, not a hand-written copy: an exhausted press is reason text over values this parser
    // already accepts, so an app installed before the change reads it (the parser is untouched by it).
    const chair = recoveryChairResultOf({
      reading: { kind: "down", why: "the desktop app no longer runs the supervisor on app:old-chair" },
      restarts: [
        {
          alias: "claude-1",
          outcome: "ended",
          reason: "the new chair asked the owner a question before it took the pin, which a Recovery chair never does",
          sessionId: "chair-1",
          slug: "fresh-supervisor-handoff-9041",
          vendor: "claude",
        },
        {
          alias: "codex-1",
          outcome: "spawn-refused",
          reason: `not opened: ${APP_CODEX_CHAIR_REASON}`,
          vendor: "codex",
        },
      ],
    });
    const parsed = parseRecoveryChair({ value: chair });
    expect(parsed).toEqual(chair);
    expect(recoveryChairLines({ chair: parsed! })).toEqual([
      "Supervisor: not restarted. No supervisor is running: the desktop app no longer runs the supervisor on app:old-chair; the last chair tried, on Codex plan codex-1, not opened: an app-hosted Codex chair can never take the pin (no witness for its wake-up)",
      "Tried Claude plan claude-1 first: the new chair asked the owner a question before it took the pin, which a Recovery chair never does",
    ]);
  });

  it("draws a running supervisor as one line", () => {
    const chair = {
      outcome: "live",
      reason: "the supervisor is running on app:c, so nothing was restarted",
      restarts: [],
    };
    expect(recoveryChairLines({ chair: parseRecoveryChair({ value: chair })! })).toEqual([
      "Supervisor: running. The supervisor is running on app:c, so nothing was restarted",
    ]);
  });
});
