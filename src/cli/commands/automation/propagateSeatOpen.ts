/**
 * One attempt at opening a propagation pass: resolve the checkout, register the dispatch row (unless a crash already
 * did), adopt a session an earlier attempt left open, else record the harness and spawn. `./propagateSeat.ts` decides
 * whether an attempt is needed and saves what it stamped.
 *
 * The harness is SAVED before the spawn, never only after: a process that dies between a spawn that opened an app
 * session and the batch's save would otherwise leave the seat naming no harness, and the retry would ask cmux about a
 * session the app hosts, then spawn a second.
 */
import { workspaceRegisterArgv } from "../../../handover/workspace.js";
import { errorMessage } from "../../../lib/errorMessage.js";
import type { Result } from "../../../lib/result.js";
import type { PropagationBatch } from "../../../live/resync/propagationBatch.js";
import type { HarnessName } from "../../../sessionHarness/harnessChoice.js";
import { EXIT_DEFERRED, EXIT_OK } from "../../exitCodes.js";
import type { PassSeatEdges } from "./propagateSeat.js";

/** The model a judgement pass is seated on — named per `AGENTS.md` rule 5: investigating is Opus work. */
export const PASS_MODEL = "opus";

/** Where the seated session reads what to do. */
const PASS_PROCEDURE = "skills/automation/reference/corpus-propagation.md";

/**
 * The problem a seat attempt records when the fleet-wide spawn backoff deferred its `cmux spawn`: NOT YET, so
 * `automation propagate --seat` exits 4 on it rather than 1, and the batch stays unseated for the next attempt.
 */
export const SPAWN_DEFERRED_PROBLEM = "the spawn backoff deferred cmux spawn with exit 4 while the machine is held";

/** A seat attempt's result: the batch with its seat stages stamped, and the lines to print. */
interface SeatAttempt {
  readonly batch: PropagationBatch;
  readonly lines: readonly string[];
}

/**
 * The attempt that stopped on `problem`, stamped onto the batch as it stood when it stopped.
 *
 * @param batch the batch as far as the attempt got
 * @param problem why the pass is not seated
 * @returns the stamped batch and its line
 */
function notSeated({ batch, problem }: { readonly batch: PropagationBatch; readonly problem: string }): SeatAttempt {
  return {
    batch: { ...batch, seat: { ...batch.seat, lastProblem: problem } },
    lines: [`pass ${batch.seat.slug} · NOT seated — ${problem}; \`slopweaver automation propagate --seat\` retries`],
  };
}

/**
 * The attempt that ended with a session open, stamped seated now.
 *
 * @param batch the registered batch
 * @param nowIso the instant it is seated
 * @param line what to print
 * @returns the stamped batch and its line
 */
function seated({
  batch,
  nowIso,
  line,
}: {
  readonly batch: PropagationBatch;
  readonly nowIso: string;
  readonly line: string;
}): SeatAttempt {
  return { batch: { ...batch, seat: { ...batch.seat, lastProblem: null, seatedAtIso: nowIso } }, lines: [line] };
}

/** The batch with its seat naming the harness a session was, or may have been, opened on. */
function withHarness({
  batch,
  harness,
}: {
  readonly batch: PropagationBatch;
  readonly harness: HarnessName;
}): PropagationBatch {
  return { ...batch, seat: { ...batch.seat, harness } };
}

/**
 * Run one exit-code edge, answering why it failed or undefined when it exited clean.
 *
 * @param what the verb's name, for the problem text
 * @param run the edge
 * @param deferredProblem what an exit 4 records instead of a plain nonzero exit, when the edge can defer
 * @returns the problem, or undefined on a clean exit
 */
async function edgeProblem({
  what,
  run,
  deferredProblem,
}: {
  readonly what: string;
  readonly run: () => Promise<number>;
  readonly deferredProblem?: string;
}): Promise<string | undefined> {
  let code: number;
  try {
    code = await run();
  } catch (cause) {
    return `${what} threw: ${errorMessage({ error: cause })}`;
  }
  if (code === EXIT_DEFERRED && deferredProblem !== undefined) {
    return deferredProblem;
  }
  if (code !== EXIT_OK) {
    return `${what} exited ${String(code)}`;
  }
  return undefined;
}

/** Where registration left the attempt: stopped, or registered and whether a row stood before it. */
type Registration =
  | { readonly kind: "stopped"; readonly attempt: SeatAttempt }
  | { readonly kind: "registered"; readonly batch: PropagationBatch; readonly alreadyRegistered: boolean };

/**
 * Resolve the checkout and register the pass's board row, unless the batch or the board already holds it.
 *
 * @param batch the batch whose seat is being opened
 * @param edges the seat edges
 * @param home the state home
 * @param nowIso the instant of the attempt
 * @returns the registered batch, or the attempt stopped on why not
 */
async function register({
  batch,
  edges,
  home,
  nowIso,
}: {
  readonly batch: PropagationBatch;
  readonly edges: PassSeatEdges;
  readonly home: string;
  readonly nowIso: string;
}): Promise<Registration> {
  const slug = batch.seat.slug;
  let checkout: Result<string>;
  try {
    checkout = edges.checkoutFor({ home });
  } catch (cause) {
    const problem = `the checkout lookup threw: ${errorMessage({ error: cause })}`;
    return { attempt: notSeated({ batch, problem }), kind: "stopped" };
  }
  if (checkout.isErr()) {
    return { attempt: notSeated({ batch, problem: checkout.error.join("; ") }), kind: "stopped" };
  }
  const alreadyRegistered = batch.seat.registeredAtIso !== null || edges.rowExists({ home, slug });
  if (!alreadyRegistered) {
    const argv = passRegisterArgv({ checkout: checkout.value, home, nowIso, slug });
    const problem = await edgeProblem({ run: () => edges.register({ argv }), what: "handover register" });
    if (problem !== undefined) {
      return { attempt: notSeated({ batch, problem }), kind: "stopped" };
    }
  }
  // A row this call just wrote, or one a crash left before the batch recorded it, is registered NOW.
  let registeredAtIso = nowIso;
  if (batch.seat.registeredAtIso !== null) {
    registeredAtIso = batch.seat.registeredAtIso;
  }
  return { alreadyRegistered, batch: { ...batch, seat: { ...batch.seat, registeredAtIso } }, kind: "registered" };
}

/**
 * Adopt a session an earlier attempt left open, since a spawn's session outlives a failed spawn. The harness asked is
 * the one the batch recorded; a batch that recorded none asks this attempt's, and a session left on the other one is
 * the residue the pre-spawn save leaves only to a save that itself failed.
 *
 * @param batch the registered batch
 * @param edges the seat edges
 * @param harness where this attempt would open the session
 * @param nowIso the instant of the attempt
 * @returns the attempt ended on what the harness said, or undefined to go on and spawn
 */
async function adoptEarlier({
  batch,
  edges,
  harness,
  nowIso,
}: {
  readonly batch: PropagationBatch;
  readonly edges: PassSeatEdges;
  readonly harness: HarnessName;
  readonly nowIso: string;
}): Promise<SeatAttempt | undefined> {
  const slug = batch.seat.slug;
  let probed = harness;
  if (batch.seat.harness !== null) {
    probed = batch.seat.harness;
  }
  const session = await edges.passSession({ harness: probed, slug });
  if (session === "open") {
    const line = `pass ${slug} · an earlier attempt's session is open on ${probed}, so it is the pass — nothing spawned again`;
    return seated({ batch: withHarness({ batch, harness: probed }), line, nowIso });
  }
  if (session === "unknown") {
    return notSeated({
      batch,
      problem: `${probed} did not say whether an earlier attempt's session is open, so nothing was spawned`,
    });
  }
  return undefined;
}

/**
 * Resolve the checkout, register the dispatch row (unless a crash already did), then spawn the session.
 *
 * @param batch the batch whose seat is being opened
 * @param edges the seat edges
 * @param harness where this attempt opens the session, stamped and saved on the seat before the spawn
 * @param home the state home
 * @param nowIso the instant of the attempt
 * @param persist saves the batch, answering why it could not; the harness stamp is saved through it before the spawn
 * @returns the batch with its seat stages stamped, and the lines to print
 */
export async function openPass({
  batch,
  edges,
  harness,
  home,
  nowIso,
  persist,
}: {
  readonly batch: PropagationBatch;
  readonly edges: PassSeatEdges;
  readonly harness: HarnessName;
  readonly home: string;
  readonly nowIso: string;
  readonly persist: (args: { readonly batch: PropagationBatch }) => Promise<string | undefined>;
}): Promise<SeatAttempt> {
  const registration = await register({ batch, edges, home, nowIso });
  if (registration.kind === "stopped") {
    return registration.attempt;
  }
  const registered = registration.batch;
  if (registration.alreadyRegistered) {
    const adopted = await adoptEarlier({ batch: registered, edges, harness, nowIso });
    if (adopted !== undefined) {
      return adopted;
    }
  }
  // Stamped and SAVED before the spawn: a spawn that failed, or a process that died after it, may still have left a
  // session, and the next attempt asks this harness about it. A batch that already records this harness needs no save.
  const attempted = withHarness({ batch: registered, harness });
  const unsaved = registered.seat.harness === harness ? undefined : await persist({ batch: attempted });
  if (unsaved !== undefined) {
    return notSeated({ batch: registered, problem: `the harness could not be saved before the spawn: ${unsaved}` });
  }
  const slug = batch.seat.slug;
  const argv = [slug, "--model", PASS_MODEL, "--home", home, "--harness", harness];
  const problem = await edgeProblem({
    deferredProblem: SPAWN_DEFERRED_PROBLEM,
    run: () => edges.openSession({ argv }),
    what: "cmux spawn",
  });
  if (problem !== undefined) {
    return notSeated({ batch: attempted, problem });
  }
  const line = `pass ${slug} · seated on ${PASS_MODEL} (${harness}), a visible session on the board row of that slug`;
  return seated({ batch: attempted, line, nowIso });
}

/**
 * The argv the pass's board row is written with.
 *
 * @param slug the pass's slug
 * @param checkout the declared main checkout its worktree is cut from
 * @param home the state home
 * @param nowIso the instant it is asked
 * @returns the words past `handover register`
 */
export function passRegisterArgv({
  slug,
  checkout,
  home,
  nowIso,
}: {
  readonly slug: string;
  readonly checkout: string;
  readonly home: string;
  readonly nowIso: string;
}): readonly string[] {
  return [
    "--ask",
    "Corpus propagation pass: one or more corpus syncs just finished. Run `slopweaver automation propagate --status` " +
      "for the syncs this pass covers and what each already re-derived, then follow " +
      `${PASS_PROCEDURE}: a pass over the queue, the workstreams and the store, updating what the fresh corpus ` +
      "makes worth updating through the typed verbs, and end with `slopweaver automation propagate --done " +
      "--batch <id> --through-revision <n>` for the batch and revision you read.",
    // A pass is work the session it opens picks up and nothing the owner decides, so it is a DISPATCH row, exactly as
    // `automation seat`'s is.
    "--dispatch",
    "--slug",
    slug,
    "--priority",
    "p2",
    "--asked-iso",
    nowIso,
    ...workspaceRegisterArgv({
      stated: { because: "a pass over this installation's own corpus, queue and store", workspace: "self" },
    }),
    "--repo",
    checkout,
    "--home",
    home,
  ];
}
