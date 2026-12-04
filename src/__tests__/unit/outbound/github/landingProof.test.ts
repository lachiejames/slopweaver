import { describe, expect, it } from "vitest";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { dependencyBotActors } from "../../../../organisation/dependencyBots.js";
import {
  isDependencyBotAuthor,
  type LandingProofError,
  LandingProofErrors,
  landingProofRefusalLines,
  landingProofVerdict,
} from "../../../../outbound/github/landingProof.js";
import { renderBody } from "../../../../outbound/github/render.js";
import { PR_242_BODY } from "../../../landingProofFixture.js";
import { FEATURE_BODY, FIX_BODY, QUOTE_BODY, TESTS_ONLY_BODY } from "./fixtures.js";

const BOTS = dependencyBotActors({ dependencyBots: ["acme-renovate"] });
const PERSON = { login: "acme-dev", type: "User" } as const;

/** A rendered body's bytes, for a fixture the renderer owns. */
function bytesOf({ body }: { body: typeof FIX_BODY }): string {
  return unwrap(renderBody({ body }));
}

describe("landingProofVerdict", () => {
  it("refuses the merged chair move's real body, naming both slots", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: PR_242_BODY, bots: BOTS });
    const error = unwrapErr(verdict);
    expect(error.code).toBe("PROOF_NOT_SHOWN");
    expect(error.message).toBe("Proof of the problem and Proof of the solution are not shown");
  });

  it("refuses the same body with CRLF line endings, as GitHub's web editor saves it", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: PR_242_BODY.replace(/\n/g, "\r\n"), bots: BOTS });
    expect(unwrapErr(verdict).code).toBe("PROOF_NOT_SHOWN");
  });

  it("lets a body with both proofs captured as screenshots land", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: bytesOf({ body: FIX_BODY }), bots: BOTS });
    expect(unwrap(verdict)).toBe("both-proofs-filled");
  });

  it("lets a body with both proofs quoted from real output land", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: bytesOf({ body: QUOTE_BODY }), bots: BOTS });
    expect(unwrap(verdict)).toBe("both-proofs-filled");
  });

  it("refuses a body whose problem alone is a reason, naming only that slot", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: bytesOf({ body: FEATURE_BODY }), bots: BOTS });
    expect(unwrapErr(verdict).message).toBe("Proof of the problem is not shown");
  });

  it("refuses a body whose solution alone is a reason, naming only that slot", () => {
    const body = bytesOf({ body: { ...QUOTE_BODY, solutionProof: TESTS_ONLY_BODY.solutionProof } });
    const verdict = landingProofVerdict({ author: PERSON, body, bots: BOTS });
    expect(unwrapErr(verdict).message).toBe("Proof of the solution is not shown");
  });

  it("refuses a nothing-on-screen body with two reasons: tests only is not a filled proof", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: bytesOf({ body: TESTS_ONLY_BODY }), bots: BOTS });
    expect(unwrapErr(verdict).message).toBe("Proof of the problem and Proof of the solution are not shown");
  });

  it("refuses a body it cannot read as C3, rather than reading it as filled", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: "Fixes the thing.", bots: BOTS });
    expect(unwrapErr(verdict).code).toBe("LANDING_BODY_UNREADABLE");
  });

  it("refuses an empty body", () => {
    const verdict = landingProofVerdict({ author: PERSON, body: "", bots: BOTS });
    expect(unwrapErr(verdict).code).toBe("LANDING_BODY_UNREADABLE");
  });

  it("exempts a dependency bot's bump by its author, whatever the body says", () => {
    const verdict = landingProofVerdict({ author: { login: "renovate", type: "Bot" }, body: "", bots: BOTS });
    expect(unwrap(verdict)).toBe("dependency-bot-bump");
  });

  it("exempts the organisation's own configured bump bot", () => {
    const verdict = landingProofVerdict({ author: { login: "acme-renovate", type: "Bot" }, body: "", bots: BOTS });
    expect(unwrap(verdict)).toBe("dependency-bot-bump");
  });
});

describe("isDependencyBotAuthor", () => {
  it("does not exempt a person whose login matches a bump App's", () => {
    expect(isDependencyBotAuthor({ author: { login: "dependabot", type: "User" }, bots: BOTS })).toBe(false);
  });

  it("does not exempt a Bot no organisation record names", () => {
    expect(isDependencyBotAuthor({ author: { login: "acme-helper", type: "Bot" }, bots: BOTS })).toBe(false);
  });

  it("does not exempt a deleted author", () => {
    expect(isDependencyBotAuthor({ author: undefined, bots: BOTS })).toBe(false);
  });

  it("exempts Dependabot as GraphQL spells it", () => {
    expect(isDependencyBotAuthor({ author: { login: "dependabot", type: "Bot" }, bots: BOTS })).toBe(true);
  });
});

describe("landingProofRefusalLines", () => {
  const error: LandingProofError = LandingProofErrors.proofNotShown({ slots: ["Proof of the solution"] });
  const lines = landingProofRefusalLines({ command: "github merge --admin", error, number: 7 });

  it("names the verb, the pull request and the slot first", () => {
    expect(lines[0]).toBe(
      "github merge --admin blocked because pull request #7's description cannot land: Proof of the solution is not shown.",
    );
  });

  it("says a privacy limit is no reason for an empty slot, and names the quote slot and a scratch home", () => {
    expect(lines[1]).toContain("A privacy limit is never a reason for an empty slot.");
    expect(lines[1]).toContain("a `quote` slot of a terminal's or a journal's own output needs no upload");
    expect(lines[1]).toContain("a run on a scratch home shows none of the owner's data");
  });

  it("names the edit that fills it", () => {
    expect(lines[2]).toBe("Then `slopweaver github pr update 7 --file <f>` and land again.");
  });

  it("says there is no hatch", () => {
    expect(lines[3]).toContain("This is a hold with no hatch");
    expect(lines).toHaveLength(4);
  });
});
