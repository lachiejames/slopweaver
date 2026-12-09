/**
 * `slopweaver turn resume` — runs INSIDE a fresh visible session `turn dispatch` opened.
 *
 * Three calls, all from the SAME session — the worker's — never from the original loop:
 *
 * - `--dispatch <id>` alone: load the brief and decision this session was dispatched for, and print them
 *   with the numbered steps the worker owns from here to the ask's terminal outcome.
 * - `--dispatch <id> --answer <file>`: locally validate the answer against that decision and brief. A PASS
 *   prints the one stable `SLOPWEAVER_TURN_READY {...}` marker line — the worker's validation report, not the
 *   end of its work: the review and the send are still its own. A validate REFUSAL (malformed JSON, a
 *   grounding mismatch, an answer over a count/aggregate cap, …) is "not yet", never "not at all" — it writes
 *   no durable marker and prints none, so the loop's sweep keeps reading this ask as still-working while the
 *   SAME session fixes the SAME answer file and re-runs this exact command.
 * - `--dispatch <id> --failed <reason>`: the worker's own statement that no answer is coming, in its words —
 *   the ONLY thing that writes the durable FAILED marker. Records it so the loop's sweep finalises the
 *   thread's indicators from it — a worker that cannot answer and merely stops leaves a card that says
 *   "working" over nothing. Conflating this with a validate refusal above is the exact defect a validate
 *   refusal once caused: a fixable answer finalised the thread and told the owner to re-tag while the worker
 *   was still alive and about to fix it.
 *
 * The FINISH mode lives in `./resumeFinish.ts`, and the three reads every mode opens on in `./resumeReads.ts`.
 *
 * Every record this verb reads or writes is a store row (`../../../live/turn/ports.ts`), built once by
 * {@link runTurnResume} and handed to {@link runTurnResumeWith}; a store that cannot be reached refuses.
 *
 * This verb never posts to Slack. The worker itself runs `turn answer --dispatch <id> --verdict <file>` once
 * a reviewer it did not brief (`turn review`) has returned a verdict — see `../../../live/turn/dispatch.js`'s
 * header for why the marker is read live rather than trusted from any state this process could claim.
 */
import { logger } from "../../../lib/logger.js";
import type { Result } from "../../../lib/result.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { readBrief } from "../../../live/turn/briefStore.js";
import { checkpointResumeLines } from "../../../live/turn/checkpoint.js";
import { materialiseCheckpointSet } from "../../../live/turn/checkpointStore.js";
import { askIdentityFromDispatchId, TURN_FAILED_MARKER } from "../../../live/turn/dispatch.js";
import { type TurnStores, turnStores } from "../../../live/turn/ports.js";
import { writeTurnMarker } from "../../../live/turn/turnMarkerStore.js";
import { announceThisSession } from "../../../live/turn/workerSessionStore.js";
import { ownerUserIdFromProfile } from "../../../profileStore.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { type ParsedFlags, parseFlags } from "../../parseFlags.js";
import { refuse, str, TURN_RESUME_FLAG_SPEC, TURN_RESUME_USAGE } from "./core.js";
import { workerBudgetLines } from "./dispatchBudget.js";
import { cardForWorker } from "./liveCardWiring.js";
import { runFinish } from "./resumeFinish.js";
import { cardlessResumeRefusal, freshResumeLines, ignoredResumeRefusal } from "./resumeLines.js";
import { currentRecordOrReason, firstAnswerOf, ignoredNow, type ResumeContext } from "./resumeReads.js";

/** Where this verb's own arguments start in `process.argv`: `[node, cli, turn, resume, …]`, so FOUR. */
const VERB_ARG_OFFSET = 4;

/**
 * Parse the verb's argv tail. Pure — no filesystem, no network, so a bad flag is refused before any effect.
 *
 * @param rest the argv tail after `turn resume`
 * @returns the parsed flags, or the rejections
 */
export function parseTurnResumeArgs({ rest }: { rest: readonly string[] }): Result<ParsedFlags> {
  return parseFlags({
    args: rest,
    spec: { boolean: [...TURN_RESUME_FLAG_SPEC.boolean], string: [...TURN_RESUME_FLAG_SPEC.string] },
  });
}

/**
 * The owner `profile.json` names for this install, as the asker-tag preflight reads it: `undefined` when the
 * profile declares none, which that preflight treats as no owner to compare the asker with.
 *
 * @param home the resolved state home
 * @returns the owner's Slack user id, or `undefined` when none is configured
 */
function configuredOwner({ home }: { home: string }): string | undefined {
  const owner = ownerUserIdFromProfile({ home });
  if (owner === null) {
    return undefined;
  }
  return owner;
}

/** The `--dispatch <id>` LOAD mode: print the brief and decision this session was dispatched for. */
async function runLoad({ context }: { context: ResumeContext }): Promise<number> {
  const { dispatchId, home, stores } = context;
  const askIdentity = askIdentityFromDispatchId({ dispatchId });
  if (askIdentity === undefined) {
    return refuse({ code: EXIT_ERROR, errors: [`--dispatch "${dispatchId}" is not a token this build minted`] });
  }
  const ignored = await ignoredNow({ askIdentity, home, stores });
  if (ignored.isErr() || ignored.value !== undefined) {
    const line = ignored.isErr() ? ignored.error : ignoredResumeRefusal({ dispatchId, kind: ignored.value!.kind });
    return refuse({ code: EXIT_ERROR, errors: [line] });
  }
  const record = await currentRecordOrReason({ askIdentity, context });
  if (record.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [`${record.error} for --dispatch "${dispatchId}"`] });
  }
  const briefResult = readBrief({ path: record.value.briefPath });
  if (briefResult.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [briefResult.error.message] });
  }
  const card = await cardForWorker({ askIdentity, asks: stores.askLedgers.asks, brief: briefResult.value, home });
  if (card.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [card.error.message] });
  }
  if (card.value === undefined) {
    const line = cardlessResumeRefusal({ briefPath: record.value.briefPath, dispatchId });
    return refuse({ code: EXIT_ERROR, errors: [line] });
  }
  // The worker announces itself HERE because this is the one command it cannot avoid running, so the sweep
  // can render its card from its own transcript whether or not it starts the ticker below.
  await announceThisSession({ askIdentity, home, stores });
  const firstAnswer = await firstAnswerOf({ askIdentity, context });
  if (firstAnswer.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [firstAnswer.error] });
  }
  for (const line of freshResumeLines({
    askedBy: briefResult.value.userId,
    briefPath: record.value.briefPath,
    card: card.value,
    dispatchId,
    firstAnswer: firstAnswer.value,
    home,
    ownerDirectives: briefResult.value.routingInput.ownerDirectives,
    ownerUserId: configuredOwner({ home }),
    profile: briefResult.value.routingInput.profile,
    question: briefResult.value.question,
    record: record.value,
    stoodDown: briefResult.value.stoodDown === true,
    surface: briefResult.value.surface,
    unprompted: briefResult.value.unprompted === true,
  })) {
    logger.out({ line });
  }
  return printTrailingSections({ askIdentity, context });
}

/**
 * The two blocks that print AFTER the numbered steps: the budget warn this worker plans against, and what a
 * previous session on this ask already paid for.
 *
 * Both sit after the steps rather than before them because each changes how a worker executes those steps,
 * not which steps it owns. The checkpoint block is ABSENT rather than empty when there is nothing to resume
 * from, so an ordinary first dispatch reads an identical brief. Its draft and verdicts are materialised into the
 * ask's drop first, so every path it names is a file the worker can open.
 *
 * @param askIdentity the exact ask
 * @param context the home and stores
 * @returns the exit code: OK, or the refusal when a store read failed
 */
async function printTrailingSections({
  askIdentity,
  context,
}: {
  askIdentity: AskIdentity;
  context: ResumeContext;
}): Promise<number> {
  const { home, stores } = context;
  const budget = await workerBudgetLines({ askIdentity, home, nowIso: new Date().toISOString(), stores });
  if (budget.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [budget.error.message] });
  }
  for (const line of budget.value) {
    logger.out({ line });
  }
  const checkpoint = await materialiseCheckpointSet({ askIdentity, home, turnRecords: stores.turnRecords });
  if (checkpoint.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [checkpoint.error.message] });
  }
  let dir = "";
  if (checkpoint.value.dir !== undefined) {
    dir = checkpoint.value.dir;
  }
  for (const line of checkpointResumeLines({ checkpointDir: dir, reviewDir: dir, set: checkpoint.value.set })) {
    logger.out({ line });
  }
  return EXIT_OK;
}

/**
 * The `--dispatch <id> --failed <reason>` mode: the worker's own statement that no answer is coming. Records
 * the FAILED marker (durably, then printed) so the loop's sweep finalises every indicator the ask raised —
 * the reaction, the card, the thinking state — with this reason on it. Exits OK: reporting a failure is the
 * verb doing exactly what it was asked, and a non-zero exit here would train a worker to read its own honest
 * report as the tool breaking. A marker the store refused is not recorded, so that exits non-zero.
 */
async function runFailed({ context, reason }: { context: ResumeContext; reason: string }): Promise<number> {
  const { dispatchId, home, stores } = context;
  const askIdentity = askIdentityFromDispatchId({ dispatchId });
  if (askIdentity === undefined) {
    return refuse({ code: EXIT_ERROR, errors: [`--dispatch "${dispatchId}" is not a token this build minted`] });
  }
  const record = await currentRecordOrReason({ askIdentity, context });
  if (record.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [`${record.error} for --dispatch "${dispatchId}"`] });
  }
  const trimmed = reason.trim();
  if (trimmed.length === 0) {
    return refuse({
      code: EXIT_USAGE,
      errors: ["--failed needs a reason — say why no answer is coming", TURN_RESUME_USAGE],
    });
  }
  const written = await writeTurnMarker({
    askIdentity,
    home,
    marker: { dispatchId, kind: "failed", leaseExpiresAt: record.value.leaseExpiresAt, reason: trimmed },
    turnRecords: stores.turnRecords,
  });
  if (written.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [written.error.message] });
  }
  logger.out({ line: `${TURN_FAILED_MARKER} ${JSON.stringify({ dispatchId, reason: trimmed })}` });
  logger.out({ line: "recorded — the loop's next sweep finalises this ask's indicators with that reason" });
  return EXIT_OK;
}

/**
 * Run the resume verb over the stores it is handed — the body {@link runTurnResume} composes, and the seam a unit
 * test drives over the in-memory stores.
 *
 * @param argv the FULL process argv — the tail starts at {@link VERB_ARG_OFFSET}
 * @param stores the turn stores
 * @returns the process exit code
 */
export async function runTurnResumeWith({
  argv,
  stores,
}: {
  argv: readonly string[];
  stores: TurnStores;
}): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: TURN_RESUME_USAGE });
    return EXIT_OK;
  }
  const parsed = parseTurnResumeArgs({ rest });
  if (parsed.isErr()) {
    return refuse({ code: EXIT_USAGE, errors: [...parsed.error, TURN_RESUME_USAGE] });
  }
  const values = parsed.value.values;
  const home = resolveHome({ named: str({ key: "home", values }) });
  const dispatchId = str({ key: "dispatch", values });
  if (dispatchId === undefined) {
    return refuse({ code: EXIT_USAGE, errors: ["--dispatch is required", TURN_RESUME_USAGE] });
  }
  const answerPath = str({ key: "answer", values });
  const failedReason = str({ key: "failed", values });
  if (answerPath !== undefined && failedReason !== undefined) {
    return refuse({
      code: EXIT_USAGE,
      errors: ["--answer and --failed are two different endings — pass one", TURN_RESUME_USAGE],
    });
  }
  const context: ResumeContext = { dispatchId, home, stores };
  if (failedReason !== undefined) {
    return runFailed({ context, reason: failedReason });
  }
  return answerPath === undefined
    ? runLoad({ context })
    : runFinish({ answerPath, context, editReason: str({ key: "edit-reason", values }) });
}

/**
 * Run the resume verb: the composition root, which builds the turn stores once.
 *
 * @param argv the FULL process argv — the router passes it whole, and the tail starts at {@link VERB_ARG_OFFSET}
 * @returns the process exit code
 */
export async function runTurnResume(argv: readonly string[]): Promise<number> {
  return runTurnResumeWith({ argv, stores: turnStores() });
}

export const turnResumeCommand = defineCommand({ run: runTurnResume });
