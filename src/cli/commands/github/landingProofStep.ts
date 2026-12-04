/**
 * The landing proof hold as both landing verbs run it: `github merge --admin` (so `github lap --land`, whose
 * preflight is that verb's `--dry-run`) and `github enqueue`, dry run included. The decision is
 * `../../../outbound/github/landingProof.ts`'s; this file supplies the one effect it can need.
 *
 * ## The organisation is read only for a Bot nobody generic names
 *
 * A person's pull request needs no bot list at all, and the public Renovate and Dependabot Apps are recognised
 * without one. Only an author GitHub typed a `Bot` under some OTHER login — a self-hosted Renovate an organisation
 * names in its record — needs the store read, so the common landing touches nothing new. A read that fails leaves
 * that Bot unrecognised and the hold standing, with the read's own reason printed: failing open on an unreadable
 * record would turn a store outage into an exemption.
 */
import type { Result } from "../../../lib/result.js";
import type { Organisation } from "../../../organisation/core.js";
import { dependencyBotActors, dependencyBotsOf } from "../../../organisation/dependencyBots.js";
import type { OrganisationError } from "../../../organisation/errors.js";
import {
  isDependencyBotAuthor,
  type LandingAuthor,
  landingProofRefusalLines,
  landingProofVerdict,
} from "../../../outbound/github/landingProof.js";

/** The one edge the hold can need: the organisation record, for a configured bump bot's login. */
export interface LandingProofDeps {
  readonly readOrganisation: (args: { home: string }) => Promise<Result<Organisation, OrganisationError>>;
}

/** The pull request facts the hold judges, all from the landing verb's own live read. */
export interface LandingProofSubject {
  readonly number: number;
  readonly body: string;
  readonly author?: LandingAuthor | undefined;
}

/** The generic bump Apps alone, recognised with no read. */
const GENERIC_BOTS = dependencyBotActors({ dependencyBots: [] });

/**
 * Judge the hold, reading the organisation only when the author is a Bot the generic list does not name.
 *
 * @param command the landing verb as typed, named in the refusal
 * @param home the state home whose store holds the organisation record
 * @param pr the pull request as the verb's live read found it
 * @returns the refusal's lines to print and stop on, or `undefined` when the landing may go ahead
 */
export async function landingProofRefusal({
  command,
  deps,
  home,
  pr,
}: {
  command: string;
  deps: LandingProofDeps;
  home: string;
  pr: LandingProofSubject;
}): Promise<readonly string[] | undefined> {
  const author = pr.author;
  const notes: string[] = [];
  let bots = GENERIC_BOTS;
  const unknownBot = author?.type === "Bot" && !isDependencyBotAuthor({ author, bots: GENERIC_BOTS });
  if (unknownBot) {
    const resolved = dependencyBotsOf({ organisation: await deps.readOrganisation({ home }) });
    if (resolved.isErr()) {
      notes.push(
        `note: the organisation record did not read (${resolved.error.message}), so this Bot author is not ` +
          "recognised as a dependency bot",
      );
    } else {
      bots = resolved.value.bots;
    }
  }
  const verdict = landingProofVerdict({ author, body: pr.body, bots });
  if (verdict.isOk()) {
    return undefined;
  }
  return [...landingProofRefusalLines({ command, error: verdict.error, number: pr.number }), ...notes];
}
