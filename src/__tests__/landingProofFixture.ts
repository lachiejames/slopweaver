/**
 * What a landing-verb test hands the landing proof hold (`src/cli/commands/github/landingProofStep.ts`): a live body
 * with both proof slots filled, and an organisation edge that is never needed for a person's pull request.
 */
import type { LandingProofDeps } from "../cli/commands/github/landingProofStep.js";
import { err, ok, unwrap } from "../lib/result.js";
import { OrganisationErrors } from "../organisation/errors.js";
import type { LandingAuthor } from "../outbound/github/landingProof.js";
import { renderBody } from "../outbound/github/render.js";
import { ACME_ORGANISATION } from "./organisationFixture.js";
import { QUOTE_BODY } from "./unit/outbound/github/fixtures.js";

/**
 * A merged chair move's description exactly as GitHub held it when it landed: both proof slots reasons, both headings
 * `: not shown`. It names no organisation or person, so it is kept verbatim as the regression fixture.
 */
export const PR_242_BODY =
  '<a href="#proof-of-the-solution" title="Worst case a plain cmux takeover between two cmux chats stops working. Not checked: no live run of a plain takeover was made on this change."><img src="https://img.shields.io/badge/risk-medium%2C%20unchecked-dbab09?style=flat" alt="risk: medium, unchecked"></a> <a href="#proof-of-the-problem" title="no run of the refusal was recorded."><img src="https://img.shields.io/badge/problem-not%20seen%20yet-6e7781?style=flat" alt="problem: not seen yet"></a> <a href="#proof-of-the-solution" title="Not run for real yet: The move has not been run live yet."><img src="https://img.shields.io/badge/proof-not%20run%20yet-dbab09?style=flat" alt="proof: not run yet"></a>\n\n<p>A supervisor chat running in the desktop app had <strong>0</strong> ways to take over from the pinned cmux chat. The pinned cmux chat can now hand the supervisor over with <code>cmux takeover --to app:&lt;id&gt;</code>.</p>\n\n## <a name="proof-of-the-problem"></a>Proof of the problem: not shown\n\n<p>No run of the refusal was recorded.</p>\n\n## <a name="proof-of-the-solution"></a>Proof of the solution: not shown\n\n<p>The move has not been run live yet.</p>\n\n## <a name="not-checked-and-why"></a>Not checked, and why\n\n<ul>\n<li>The successor\'s sweep and owner-turn gates are not re-run under the lock. No unit case changes them during a move.</li>\n<li>A plain takeover from the app that refuses keeps any claim it wrote. No unit case covers that path.</li>\n<li>The unread-turns override on the <code>--to</code> path also covers the successor\'s unread turns. No run with that override set was made.</li>\n<li>A refused lock release may leave the lock standing. No unit case reads the lock after a refused release.</li>\n<li>A predecessor whose run is already closed stops the move after the unpin. No run of that case was made.</li>\n</ul>\n';

/** A C3 body whose problem and solution are both quoted output, so the hold lets it land. */
export const FILLED_PROOF_BODY: string = unwrap(renderBody({ body: QUOTE_BODY }));

/** An organisation edge answering "nothing configured", which leaves only the generic bump Apps recognised. */
export const NO_ORGANISATION: LandingProofDeps = {
  readOrganisation: () => Promise.resolve(err(OrganisationErrors.notConfigured({ missing: "organisation" }))),
};

/** The configured bump bot {@link ACME_ORGANISATION} names, as GitHub's GraphQL spells its author. */
export const ACME_BUMP_BOT: LandingAuthor = { login: "acme-bot", type: "Bot" };

/**
 * An organisation edge that records each home it was asked to read, so a case can prove the read did or did not
 * happen.
 *
 * @param reads where each requested home is pushed
 * @param broken answer an invalid record instead of {@link ACME_ORGANISATION}, as a corrupt store would
 * @returns the edge
 */
export function recordingOrganisation({
  broken = false,
  reads,
}: {
  broken?: boolean;
  reads: string[];
}): LandingProofDeps {
  return {
    readOrganisation: ({ home }) => {
      reads.push(home);
      if (broken) {
        return Promise.resolve(err(OrganisationErrors.invalid({ issues: ["dependencyBots: expected an array"] })));
      }
      return Promise.resolve(ok(ACME_ORGANISATION));
    },
  };
}
