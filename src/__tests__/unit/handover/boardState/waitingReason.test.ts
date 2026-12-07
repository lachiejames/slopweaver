/*
 * `waitingReason` on the published board row — the waiting sentence of a run parked on the owner, with the closed
 * seat's address that opens the board's own `reason` left off. MEASURED: a park on an app seat put `app:<uuid>`
 * into the reason, the Queue card drew it, and the console's machine-id form withheld the owner's question.
 */
import { describe, expect, it } from "vitest";

import { publishedWaitingReasonOf } from "../../../../cli/commands/handover/listJsonWait.js";
import type { RunEvent } from "../../../../handover/ledger.js";
import { compose, doc, journal, NOW } from "./harness.js";

/** A synthetic app seat's reference — the shape the app harness journals, never a real seat. */
const APP_SEAT = "app:a0000000-0000-4000-8000-000000000001";

/** The seat closing on an app seat, after the question. */
const PARK = {
  atIso: "2026-08-20T01:00:00.000Z",
  branch: "a",
  kind: "parked",
  screenTail: "❯ ",
  sessionId: "s-1",
  workspaceRef: APP_SEAT,
  worktree: "/wt/a",
} as const satisfies RunEvent;

/** A run that asked the owner one question and then parked its seat on an app seat. */
const PARKED_ON_OWNER: readonly RunEvent[] = [
  { atIso: NOW, branch: "a", docHash: "h", kind: "started" },
  { atIso: NOW, kind: "launched", pid: 7, sessionId: "s-1", worktree: "/wt/a" },
  { atIso: NOW, kind: "question", question: "which repo?" },
  { ...PARK, question: "which repo?" },
];

describe("publishedWaitingReasonOf", () => {
  it("publishes the waiting sentence without the seat the board's reason opens on", () => {
    const [model] = compose({
      journals: new Map([["a", journal({ events: PARKED_ON_OWNER })]]),
      roots: [doc({ slug: "a" })],
    });
    expect([model!.section, model!.reason]).toEqual([
      "WAITING ON OWNER",
      `parked, seat closed (${APP_SEAT}; /wt/a on a) — waiting on the owner: which repo?`,
    ]);
    expect(publishedWaitingReasonOf({ model: model! })).toBe("waiting on the owner: which repo?");
  });

  it("publishes the same sentence the reason is on a run waiting with no seat parked", () => {
    const [model] = compose({
      journals: new Map([["a", journal({ events: PARKED_ON_OWNER.slice(0, 3) })]]),
      roots: [doc({ slug: "a" })],
    });
    expect([model!.reason, publishedWaitingReasonOf({ model: model! })]).toEqual([
      "waiting on the owner: which repo?",
      "waiting on the owner: which repo?",
    ]);
  });

  it("keeps the pre-approved stop line, which is the waiting sentence's own and not the seat's", () => {
    const question = "Ok to record the integration cassette? It posts for real.";
    const [model] = compose({
      journals: new Map([
        [
          "a",
          journal({
            events: [...PARKED_ON_OWNER.slice(0, 2), { atIso: NOW, kind: "question", question }, { ...PARK, question }],
          }),
        ],
      ]),
      roots: [doc({ slug: "a" })],
    });
    const published = publishedWaitingReasonOf({ model: model! })!;
    expect(published.endsWith(`The recorded question: ${question}`)).toBe(true);
    expect(published).not.toContain(APP_SEAT);
    expect(model!.reason).toBe(`parked, seat closed (${APP_SEAT}; /wt/a on a) — ${published}`);
  });

  it("publishes nothing on a row with no run waiting on the owner", () => {
    const [model] = compose({ roots: [doc({ slug: "a" })] });
    expect([model!.section, publishedWaitingReasonOf({ model: model! })]).toEqual(["RUN NOW", undefined]);
  });
});
