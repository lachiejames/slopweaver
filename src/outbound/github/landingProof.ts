/**
 * Whether a pull request's description carries BOTH proofs a landing needs, read off the live body GitHub holds.
 * Pure.
 *
 * ## Why this exists
 *
 * A C3 body has two proof slots, and each is a screenshot, a quote of real output, or a `reason` that renders its
 * heading `: not shown`. Before this module nothing on a landing path read them: `github merge --admin` (and so
 * `github lap --land`, which runs it) and `github enqueue` judged the diff, the base, the private terms, the Codex
 * floor and the protection, and a body whose two slots were both reasons landed exactly like one carrying both
 * captures. MEASURED: on `main`, 218 of 239 C3 merges carried at least one slot not shown —
 * `git log origin/main --format=%h -E --grep="Proof of the (problem|solution): not shown" | wc -l` against the same
 * command with `--grep="Proof of the (problem|solution)"`. The owner's ruling: every pull request lands with a
 * filled proof of the problem and a filled proof of the solution, privacy-safe (`docs/doctrine-rationale/rule-1.md`).
 *
 * ## At landing only, and a hold with no hatch
 *
 * Opening or updating a draft with a reason slot still works: a solution proof is often the draft's own hosted run,
 * quoted after the draft is up. So this is judged by the two landing verbs alone, before any write, and the
 * refusal names the slot and the route out — a `quote` slot of the run's real output, which needs no upload and
 * crosses the outbound privacy check on the write (`skills/github/reference/quoted-proof.md`).
 *
 * ## The one exemption: a dependency bot's bump
 *
 * A bump is authored by the Renovate or Dependabot App, `github bump-drive` writes its body with two reasons
 * (`./bumpBodyForm.ts`: a version bump shows nothing, the repository's own checks judge it), and rule 1 makes its
 * auto-merge the default. The exemption is decided by the AUTHOR GitHub reports — a `Bot` whose bare login is one of
 * the recognised bump Apps — never by anything the body says, so a description cannot talk its way past it.
 */
import { err, ok, type Result } from "../../lib/result.js";
import type { DependencyBotActors } from "../../organisation/dependencyBots.js";
import type { PrBodyError } from "./errors.js";
import { parsePrBody } from "./parse.js";
import type { ProofSlot } from "./types.js";

/** The two proof slots, as their headings name them. */
export type LandingProofSlotName = "Proof of the problem" | "Proof of the solution";

/** The pull request's author as GitHub's GraphQL `author` reports it: the bare login and the account type. */
export interface LandingAuthor {
  readonly login: string;
  /** GraphQL `__typename` of the author: `User`, `Bot`, `Mannequin`, `Organization`, `EnterpriseUserAccount`. */
  readonly type: string;
}

/** One or both proof slots read `: not shown`. */
export interface ProofNotShownError {
  readonly code: "PROOF_NOT_SHOWN";
  readonly message: string;
  /** Every slot that is a reason rather than a capture, in heading order. */
  readonly slots: readonly LandingProofSlotName[];
}

/** The body is not a C3 description this build can read, so neither slot can be said to be filled. */
export interface LandingBodyUnreadableError {
  readonly code: "LANDING_BODY_UNREADABLE";
  readonly message: string;
  readonly cause: PrBodyError;
}

/** Why a landing is held on its description's proof. */
export type LandingProofError = ProofNotShownError | LandingBodyUnreadableError;

/** The factories every refusal of this module is built through. */
export const LandingProofErrors = {
  bodyUnreadable: ({ cause }: { cause: PrBodyError }): LandingBodyUnreadableError => ({
    cause,
    code: "LANDING_BODY_UNREADABLE",
    message: `the description is not a C3 body this build can read (${cause.message}), so neither proof can be read as filled`,
  }),
  proofNotShown: ({ slots }: { slots: readonly LandingProofSlotName[] }): ProofNotShownError => ({
    code: "PROOF_NOT_SHOWN",
    message: `${slots.join(" and ")} ${slots.length === 1 ? "is" : "are"} not shown`,
    slots,
  }),
} as const;

/** How a landing's proof was judged when it may go ahead. */
export type LandingProofClearance = "both-proofs-filled" | "dependency-bot-bump";

/** Whether a slot carries a capture — a screenshot or a quote of real output — rather than a reason. */
function filled({ slot }: { slot: ProofSlot }): boolean {
  return slot.kind !== "reason";
}

/**
 * Whether the author is a recognised dependency bot, as GraphQL spells one: a `Bot` whose bare login is a bump App.
 *
 * @param author the author GitHub reported, or `undefined` for a deleted account (a ghost), which is never a bot
 * @param bots the recognised dependency-bot identities
 * @returns true only for a bump App's own pull request
 */
export function isDependencyBotAuthor({
  author,
  bots,
}: {
  author: LandingAuthor | undefined;
  bots: DependencyBotActors;
}): boolean {
  if (author === undefined) {
    return false;
  }
  return author.type === "Bot" && bots.bumpGraphqlAppLogins.includes(author.login);
}

/**
 * Judge whether a pull request's live description may land: both proof slots filled, or a dependency bot's bump.
 *
 * @param body the description exactly as GitHub holds it; CRLF is read as LF, as the PR-format gate reads it
 * @param author the author GitHub reported, `undefined` for a deleted account
 * @param bots the recognised dependency-bot identities
 * @returns why it may land, or the refusal naming every slot that is not shown
 */
export function landingProofVerdict({
  body,
  author,
  bots,
}: {
  body: string;
  author: LandingAuthor | undefined;
  bots: DependencyBotActors;
}): Result<LandingProofClearance, LandingProofError> {
  if (isDependencyBotAuthor({ author, bots })) {
    return ok("dependency-bot-bump");
  }
  const parsed = parsePrBody({ body: body.replace(/\r\n/g, "\n") });
  if (parsed.isErr()) {
    return err(LandingProofErrors.bodyUnreadable({ cause: parsed.error }));
  }
  const read = parsed.value.body;
  const slots: LandingProofSlotName[] = [];
  if (!filled({ slot: read.problemProof })) {
    slots.push("Proof of the problem");
  }
  if (!filled({ slot: read.solutionProof })) {
    slots.push("Proof of the solution");
  }
  if (slots.length > 0) {
    return err(LandingProofErrors.proofNotShown({ slots }));
  }
  return ok("both-proofs-filled");
}

/**
 * The refusal a landing verb prints for a held proof: what is missing, the route out, and that there is no hatch.
 *
 * @param command the landing verb as typed, such as `github merge --admin`
 * @param number the pull request being landed
 * @param error the verdict's refusal
 * @returns the lines, in order
 */
export function landingProofRefusalLines({
  command,
  number,
  error,
}: {
  command: string;
  number: number;
  error: LandingProofError;
}): readonly string[] {
  return [
    `${command} blocked because pull request #${String(number)}'s description cannot land: ${error.message}.`,
    "A privacy limit is never a reason for an empty slot. Fill each with real evidence: a `quote` slot of a " +
      "terminal's or a journal's own output needs no upload and crosses the outbound privacy check on the write " +
      "(skills/github/reference/quoted-proof.md), and a run on a scratch home shows none of the owner's data.",
    `Then \`slopweaver github pr update ${String(number)} --file <f>\` and land again.`,
    "This is a hold with no hatch: the owner's ruling is that every pull request lands with both proofs filled " +
      "(docs/doctrine-rationale/rule-1.md); only a dependency bot's bump is exempt, by its author.",
  ];
}
