import { describe, expect, it } from "vitest";

import { readProofActors, readsNothingOnScreen } from "../../../../outbound/github/proofHoverRead.js";
import { HOVER_MAX, type ProofHoverInput, proofHover } from "../../../../outbound/github/tooltips.js";
import type { ProofSlotActor } from "../../../../outbound/github/types.js";

const ACTORS: readonly ProofSlotActor[] = ["agent", "owner", "unrecorded"];

/** Every quote shape a two-sided hover takes: screenshots, then each side quoted or not, with and without the marker. */
const BOTH_QUOTES = [
  undefined,
  ...[false, true].flatMap((problem) =>
    [false, true].flatMap((solution) =>
      [false, true].map((nothingOnScreen) => ({ nothingOnScreen, problem, solution })),
    ),
  ),
];

/** Every quote shape a one-sided hover takes: a screenshot, or quoted output with and without the marker. */
const SIDE_QUOTES = [undefined, { nothingOnScreen: false }, { nothingOnScreen: true }];

/** The shortest reason a one-sided hover can end on, so its length is the renderer's own words. */
const REASON = "x";

/** Every layout-3 proof hover input naming a shown side, with what a read of its hover must recover. */
const CASES: readonly {
  input: ProofHoverInput;
  problemBy: ProofSlotActor | undefined;
  solutionBy: ProofSlotActor | undefined;
  marker: boolean;
}[] = [
  ...ACTORS.flatMap((problemBy) =>
    ACTORS.flatMap((solutionBy) =>
      BOTH_QUOTES.map((quoted) => ({
        input: { kind: "both" as const, problemBy, quoted, solutionBy },
        marker: quoted?.nothingOnScreen === true,
        problemBy,
        solutionBy,
      })),
    ),
  ),
  ...ACTORS.flatMap((by) =>
    SIDE_QUOTES.flatMap((quoted) => [
      {
        input: { kind: "solution-only" as const, problemReason: REASON, quoted, solutionBy: by },
        marker: quoted?.nothingOnScreen === true,
        problemBy: undefined,
        solutionBy: by,
      },
      {
        input: { kind: "problem-only" as const, problemBy: by, quoted, solutionReason: REASON },
        marker: quoted?.nothingOnScreen === true,
        problemBy: by,
        solutionBy: undefined,
      },
    ]),
  ),
];

/** The only sentences a layout-3 hover naming a shown side writes before a one-sided hover's reason. */
const ONE_CLAIM_SENTENCES = new Set([
  "The problem proof is a screenshot from a real run.",
  "The problem proof is quoted output from a real run.",
  "The solution proof is a screenshot from a real run.",
  "The solution proof is quoted output from a real run.",
  "An agent ran it.",
  "The owner ran it.",
  "Who ran it isn't recorded.",
  "Nothing on screen changes.",
  "The problem wasn't captured: x.",
  "The solution isn't shown yet: x.",
]);

describe("proofHover, layout 3", () => {
  it("enumerates every combination naming a shown side", () => {
    expect(CASES.length).toBe(99);
  });

  it("writes two quoted sides an agent ran as one claim per sentence", () => {
    expect(
      proofHover({
        input: {
          kind: "both",
          problemBy: "agent",
          quoted: { nothingOnScreen: true, problem: true, solution: true },
          solutionBy: "agent",
        },
        layout: 3,
      }),
    ).toBe(
      "The problem proof is quoted output from a real run. An agent ran it. The solution proof is quoted output " +
        "from a real run. An agent ran it. Nothing on screen changes.",
    );
  });

  it("writes a quoted side nothing records the runner of as its own sentence", () => {
    expect(
      proofHover({
        input: { kind: "solution-only", problemReason: "no repro", quoted: undefined, solutionBy: "unrecorded" },
        layout: 3,
      }),
    ).toBe(
      "The solution proof is a screenshot from a real run. Who ran it isn't recorded. The problem wasn't captured: " +
        "no repro.",
    );
  });

  it("writes every combination in sentences from the one-claim set", () => {
    const strays = CASES.flatMap(({ input }) =>
      proofHover({ input, layout: 3 })
        .split(/(?<=\.) /u)
        .filter((sentence) => !ONE_CLAIM_SENTENCES.has(sentence)),
    );
    expect(strays).toStrictEqual([]);
  });

  it("keeps every combination under the hover cap", () => {
    const over = CASES.map(({ input }) => proofHover({ input, layout: 3 })).filter((text) => text.length >= HOVER_MAX);
    expect(over).toStrictEqual([]);
  });

  it("reads back who ran each side and the marker from every combination", () => {
    const read = CASES.map(({ input }) => {
      const text = proofHover({ input, layout: 3 });
      return { ...readProofActors({ text }), marker: readsNothingOnScreen({ text }) };
    });
    expect(read).toStrictEqual(CASES.map(({ problemBy, solutionBy, marker }) => ({ marker, problemBy, solutionBy })));
  });

  it("leaves a layout 2 hover in its published words", () => {
    expect(
      proofHover({
        input: { kind: "both", problemBy: "agent", quoted: undefined, solutionBy: "agent" },
        layout: 2,
      }),
    ).toBe("Screenshots of the problem before this change and the solution after it, from real runs by an agent.");
  });
});
