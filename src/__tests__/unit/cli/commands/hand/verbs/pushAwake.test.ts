/**
 * What one `hand push` pass decides over (`cli/commands/hand/pushAwake.ts`): the set the owner was last told about and the
 * awake steps — and the refusal, never an empty set, when either store will not answer.
 */
import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pushPassInputs } from "../../../../../../cli/commands/hand/pushAwake.js";
import type { NoteCommand } from "../../../../../../hand/note/raise.js";
import { buildHandStep, type HandStep } from "../../../../../../hand/step.js";
import { unwrap, unwrapErr } from "../../../../../../lib/result.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../../../../handSingletonStoresFixture.js";
import { NOW } from "./fixtures.js";
import { freshHand, handHarness } from "./harness.js";

/** The same in-memory stores every `deps()` this file builds is handed. */
const STORES = memoryHandStatePorts();

let home = "";
let out: string[] = [];
let diagnostics: string[] = [];
let commands: NoteCommand[] = [];
let looked: string[] = [];

const { deps } = handHarness({ state: () => ({ commands, diagnostics, home, looked, out }) });

beforeEach(() => {
  ({ commands, diagnostics, home, looked, out } = freshHand());
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * One open step waiting on the owner.
 *
 * @param id the step's id
 * @returns the step
 */
function waiting({ id }: { id: string }): HandStep {
  return unwrap(
    buildHandStep({
      draft: {
        id,
        postedBy: "workspace:1",
        postedIso: NOW,
        unblocks: `the run parked on ${id}`,
        url: "https://console.cloud.google.com/",
        what: `Answer ${id}, so its run can go on`,
        witness: `slopweaver hand done ${id}`,
      },
    }),
  );
}

describe("pushPassInputs", () => {
  it("answers the set last told and every step not snoozed", async () => {
    unwrap(await STORES.pushLedger.record({ home, row: { atIso: NOW, outstanding: ["hand:step-a"], sent: true } }));
    unwrap(
      await STORES.snoozes.record({
        home,
        record: { choice: "1h", id: "step-b", pressedIso: NOW, untilIso: "2099-01-01T00:00:00.000Z" },
      }),
    );
    const steps = [waiting({ id: "step-a" }), waiting({ id: "step-b" })];
    const inputs = unwrap(await pushPassInputs({ deps: deps(), home, nowIso: NOW, steps }));
    expect(inputs.before.ids).toEqual(["hand:step-a"]);
    expect(inputs.steps.map((step) => step.id)).toEqual(["step-a"]);
    expect(inputs.pressFaulted).toBe(false);
  });

  it("refuses, never answering an empty set, while the push lane's memory will not answer", async () => {
    const down = deps({ ports: { pushLedger: unavailableHandSingletonPorts().pushLedger } });
    const error = unwrapErr(
      await pushPassInputs({ deps: down, home, nowIso: NOW, steps: [waiting({ id: "step-a" })] }),
    );
    expect(error.code).toBe("HAND_STATE_STORE_UNAVAILABLE");
    expect(error.message).toContain("hand-push-state");
  });

  it("refuses, never reading a step as awake, while the snooze store will not answer", async () => {
    const down = deps({ ports: { snoozes: unavailableHandSingletonPorts().snoozes } });
    const error = unwrapErr(
      await pushPassInputs({ deps: down, home, nowIso: NOW, steps: [waiting({ id: "step-a" })] }),
    );
    expect(error.code).toBe("HAND_STATE_STORE_UNAVAILABLE");
    expect(error.message).toContain("hand-snoozes");
  });
});
