/**
 * Whether a Codex pass is allowed to spend money — the effectful edge around `./duplicate.ts`'s exact key.
 *
 * ## Where this runs, and why not in `runPass.ts`
 *
 * `runBoundedPass` takes a prompt and a bound and has neither the pass's scope nor the historical record
 * set, so putting a filesystem scan there would be policy in the wrong layer. Admission belongs where the
 * scope exists and BEFORE anything is spent: the CLI shell (`cli/commands/codex/passRoute.ts`), ahead of the
 * routing read, the scratch workspace, the snapshot and the model turn. A refusal that fires after the
 * snapshot has been cut has already paid for most of what it was refusing.
 *
 * ## Three outcomes, and the third one STOPS the pass as a fact
 *
 * `allowed` and `duplicate` are the obvious pair. `unreadable` is the third: the `codex_pass` rows could not be
 * read, so nothing is established about a duplicate. It is kept apart from `allowed`, because treating "we could
 * not look" as "there is none" is the substitution this repository rejects everywhere else.
 *
 * It stops the pass, and the reason is not the duplicate check at all. The same rows are where the finished
 * pass is published (`./passPersist.ts`), so a store that cannot be read is a store that cannot keep the answer:
 * running would spend a model turn on a verdict nothing records. That is a FACT about the store, not a policy, so
 * it carries no escape hatch and is never written in the registered four-line shape. When the ledger lived in a
 * home directory a damaged one refused every first-ever pass, which is why this outcome once proceeded; a store
 * row has no such state, and a row still awaiting the legacy import names the command that fixes it.
 *
 * ## The read is awaited; the decision is not
 *
 * {@link readAdmissionLedger} awaits the store, and {@link admitFromLedger} decides synchronously from what it
 * read. The CLI shell keys the pass and decides in the same synchronous step that starts it
 * (`cli/commands/codex/passRoute.ts`), so no await separates the key's HEAD from the pass's own tree freeze.
 *
 * ## The hatch is OR-ed with the caller's flag, never read as a default
 *
 * `src/devLint/hatchRelease.ts` refuses a hatch read written as a parameter default anywhere in the tree,
 * because `spent-plan` once printed a refusal naming the very variable the operator had just set — a
 * default initialiser is skipped whenever a caller passes the argument at all. {@link duplicateHatchOpen}
 * is the named OR that shape requires.
 */
import { hatchFor } from "../hatch/lookup.js";
import { hatchRefusalLines } from "../hatch/render.js";
import { logger } from "../lib/logger.js";
import { duplicatePassDetail, type ExactPassKey, findExactDuplicate } from "./duplicate.js";
import type { CodexPassPort } from "./passPort.js";
import type { CodexArtifactRecord } from "./types.js";

/**
 * The environment variable that lets an exact duplicate pass run anyway.
 *
 * Exported because the refusal names it and a test asserts the refusal names it.
 */
export const ALLOW_DUPLICATE_CODEX_PASS_ENV = "SLOPWEAVER_ALLOW_DUPLICATE_CODEX_PASS";

/**
 * Whether the duplicate hatch is open — the caller's own flag OR the ambient variable, never one instead of
 * the other, and never as a parameter default (see this module's header).
 *
 * @param flag the caller's own escape, already parsed; `false` when the caller has no flag to type one on
 * @param env the raw value of {@link ALLOW_DUPLICATE_CODEX_PASS_ENV}, or undefined when unset
 * @returns true when a pass may run despite having an exact conclusive duplicate on file
 */
export function duplicateHatchOpen({ flag, env }: { flag: boolean; env: string | undefined }): boolean {
  return flag || env === "1";
}

/** What admission decided. */
export type PassAdmission =
  /** No conclusive duplicate, the hatch was open, or this pass could not be keyed at all. */
  | { readonly kind: "allowed"; readonly reason: string }
  /** An exact conclusive record exists. `refusal` is the four-line registered refusal, already rendered. */
  | {
      readonly kind: "duplicate";
      readonly duplicate: CodexArtifactRecord;
      readonly refusal: readonly string[];
    }
  /** The ledger could not be read, so the pass could not be kept either — it stops, as a fact (module header). */
  | { readonly kind: "unreadable"; readonly reason: string };

/** Mints {@link AdmittedPass}; declared and never exported, so no other module can spell the brand. */
declare const ADMITTED: unique symbol;

/**
 * An admission that let a pass through, as only {@link admittedPass} can produce it. `runPlanPass` and
 * `runReviewProperty` require one, so no caller can run a pass without first asking admission — and neither a
 * `duplicate` nor an `unreadable` ledger can become one at all.
 */
export type AdmittedPass = Extract<PassAdmission, { kind: "allowed" }> & { readonly [ADMITTED]: true };

/**
 * The admission as proof a pass may run, or nothing when it is a duplicate or the ledger could not be read.
 *
 * @returns the branded admission for a pass admission let through, else undefined
 */
export function admittedPass({ admission }: { admission: PassAdmission }): AdmittedPass | undefined {
  return letThrough(admission) ? admission : undefined;
}

/**
 * Whether admission let the pass through — the one place the brand is granted, kept private to this module.
 *
 * @param admission the decision admission made
 * @returns true only for `allowed`
 */
function letThrough(admission: PassAdmission): admission is AdmittedPass {
  return admission.kind === "allowed";
}

/**
 * Decide admission from records already read. Pure, so every branch is testable without a filesystem.
 *
 * @param key the pass about to run, or undefined when it cannot be keyed (a detached HEAD, no provenance)
 * @param records every pass record in THIS checkout
 * @param hatchOpen whether {@link duplicateHatchOpen} said the escape is open
 * @returns the admission decision
 */
export function admitPass({
  hatchOpen,
  key,
  records,
}: {
  hatchOpen: boolean;
  key: ExactPassKey | undefined;
  records: readonly CodexArtifactRecord[];
}): PassAdmission {
  if (key === undefined) {
    return {
      kind: "allowed",
      reason: "this pass carries no branch or HEAD to key on, so no duplicate could be established",
    };
  }
  const duplicate = findExactDuplicate({ key, records });
  if (duplicate === undefined) {
    return { kind: "allowed", reason: "no conclusive record exists for this exact pass" };
  }
  if (hatchOpen) {
    return {
      kind: "allowed",
      reason: `an exact duplicate (${duplicate.artifactId}) was overridden by the escape hatch`,
    };
  }
  return {
    duplicate,
    kind: "duplicate",
    refusal: hatchRefusalLines({
      detail: duplicatePassDetail({ duplicate, key }).join(" "),
      hatch: hatchFor({ id: "codex-duplicate-pass" }),
    }),
  };
}

/** This checkout's pass records as admission read them, or why they could not be read. */
export type AdmissionLedger =
  | { readonly kind: "read"; readonly records: readonly CodexArtifactRecord[] }
  | { readonly kind: "unreadable"; readonly reason: string };

/**
 * Read the records admission decides over: every stored pass of this checkout.
 *
 * @param home the Slopweaver home whose store is read
 * @param passPort the pass register
 * @param repoRoot the checkout whose records count — a worktree has its own root
 * @returns the records, or why the store could not answer
 */
export async function readAdmissionLedger({
  home,
  passPort,
  repoRoot,
}: {
  home: string;
  passPort: CodexPassPort;
  repoRoot: string;
}): Promise<AdmissionLedger> {
  const scan = await passPort.scan({ home });
  if (scan.isErr()) {
    return { kind: "unreadable", reason: `the pass ledger could not be read: ${scan.error.message}` };
  }
  return { kind: "read", records: scan.value.records.filter((record) => record.repoRoot === repoRoot) };
}

/**
 * Decide admission from a ledger already read. Pure, and synchronous so it can sit beside the pass's own start.
 *
 * @param hatchOpen whether the escape hatch is open (build it with {@link duplicateHatchOpen})
 * @param key the pass about to run, or undefined when it cannot be keyed
 * @param ledger what {@link readAdmissionLedger} read
 * @returns the admission decision; an unreadable ledger is `unreadable`, never `allowed`
 */
export function admitFromLedger({
  hatchOpen,
  key,
  ledger,
}: {
  hatchOpen: boolean;
  key: ExactPassKey | undefined;
  ledger: AdmissionLedger;
}): PassAdmission {
  if (ledger.kind === "unreadable") {
    return { kind: "unreadable", reason: ledger.reason };
  }
  return admitPass({ hatchOpen, key, records: ledger.records });
}

/**
 * Print why admission stopped a pass, whichever stop it was.
 *
 * @param admission what {@link admitFromLedger} decided
 * @returns true when the pass is stopped — a duplicate or an unreadable ledger
 */
export function reportAdmission({ admission }: { admission: PassAdmission }): boolean {
  if (admission.kind === "allowed") {
    return false;
  }
  if (admission.kind === "unreadable") {
    // A fact, not a policy refusal, so it carries no escape hatch and is never written in the registered four-line
    // shape, which would claim a rule caught this pass.
    logger.error({ msg: `codex: ${admission.reason}` });
    logger.error({ msg: "codex: no pass runs while its answer could not be kept — the store must answer first." });
    return true;
  }
  for (const line of admission.refusal) {
    logger.error({ msg: line });
  }
  return true;
}
