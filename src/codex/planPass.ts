/**
 * Assembling a planning pass (p1/p2/p3): scratch → frozen tree → one bounded turn → record → artifact. The review
 * half, which fans one pass out per property, is `./orchestrate.ts`; the freeze both read is there too.
 */

import { randomUUID } from "node:crypto";
import type { IngestError } from "../lib/ingestError.js";
import type { Result } from "../lib/result.js";
import { passEvidenceRoots } from "../stateHome.js";
import type { LockedCodexClient } from "./client.js";
import { scratchUnavailable } from "./fatalOutcome.js";
import { freezeWithProvenance } from "./orchestrate.js";
import { PLAN_OUTPUT_SCHEMA, parsePlanAnswer } from "./output.js";
import type { AdmittedPass } from "./passAdmission.js";
import { type CompletedPass, type PassPublication, persistPass } from "./passPersist.js";
import { planScope } from "./passRecord.js";
import { mintPassScratch } from "./passScratchStore.js";
import type { PassProfile } from "./profiles.js";
import { buildPlanPrompt } from "./prompt.js";
import { type BoundedPassResult, type DeadlineRuntime, runBoundedPass } from "./runPass.js";
import type { TreeSnapshot } from "./snapshot.js";
import type { CodexEventSink, PassBound } from "./types.js";

/** Run the bounded pass itself, releasing the frozen snapshot however it exits — answer, timeout, or throw. */
async function runPlanTurn({
  bound,
  client,
  evidenceRoots,
  frozen,
  onEvent,
  prompt,
  readRoot,
  runtime,
  scratch,
}: {
  bound: PassBound;
  client: LockedCodexClient;
  evidenceRoots: readonly string[];
  frozen: TreeSnapshot | undefined;
  onEvent: CodexEventSink | undefined;
  prompt: string;
  readRoot: string;
  runtime: DeadlineRuntime;
  scratch: Result<string, IngestError>;
}): Promise<BoundedPassResult> {
  try {
    return scratch.isErr()
      ? scratchUnavailable({ error: scratch.error })
      : await runBoundedPass({
          bound,
          client,
          evidenceRoots,
          onEvent,
          outputSchema: PLAN_OUTPUT_SCHEMA,
          prompt,
          repoRoot: readRoot,
          runtime,
          validate: parsePlanAnswer,
          workingDirectory: scratch.value,
        });
  } finally {
    frozen?.release();
  }
}

/**
 * Run one planning pass (p1/p2/p3) and persist its artifact.
 *
 * Takes ALREADY ADMITTED, ALREADY ROUTED work: the client is the routed destination's, built after the
 * duplicate gate let this pass through, so no route can be taken for a pass admission would refuse. The
 * `admitted` field enforces it — only `admittedPass` mints one, and never for a duplicate.
 *
 * @param admitted admission's proof this pass may run, never bound: its presence is the guarantee
 * @param client the locked Codex client for the destination this pass was routed to
 * @param profile the plan pass profile
 * @param task the task description being planned
 * @param bound the explicit bound
 * @param repoRoot the repository the pass reads
 * @param runtime the clock/timer seam
 * @param publication the store the record is published to and the cache its artifact is written into — where,
 *   with the legacy tree, the tripwire treats a read as the pass prying into other passes' verdicts
 * @param scratchRoot `<runtime>/cp`, where the pass's own scratch is made and, once its record is published, removed
 * @param newId an id generator (injected so tests are deterministic)
 * @param onEvent receives each step of the pass as it happens; omit to run blind
 * @returns the completed pass
 */
export async function runPlanPass({
  client,
  profile,
  task,
  bound,
  repoRoot,
  runtime,
  publication,
  scratchRoot,
  onEvent,
  newId = () => randomUUID(),
}: {
  admitted: AdmittedPass;
  client: LockedCodexClient;
  profile: PassProfile & { readonly mode: "plan" };
  task: string;
  bound: PassBound;
  repoRoot: string;
  runtime: DeadlineRuntime;
  publication: PassPublication;
  scratchRoot: string;
  /** Receives each step of the pass as it happens. Omit to run blind. */
  onEvent?: CodexEventSink | undefined;
  newId?: () => string;
}): Promise<CompletedPass> {
  const artifactId = newId();
  // The workspace is a scratch directory, NOT the repository: that is the entire write boundary. A failure here is
  // fatal rather than degraded — the repo as its workspace would silently hand Codex write access to it.
  const scratch = mintPassScratch({ artifactId, scratchRoot });
  const { frozen, readRoot, tree } = freezeWithProvenance({ repoRoot });
  const prompt = buildPlanPrompt({ profile, repoRoot: readRoot, task });
  const evidenceRoots = passEvidenceRoots({ artifactRoot: publication.artifactRoot, home: publication.home });
  const turn = { bound, client, evidenceRoots, frozen, onEvent, prompt, readRoot, runtime, scratch };
  const passResult = await runPlanTurn(turn);
  const scope = planScope({ profile, prompt });
  return persistPass({
    fields: {
      artifactId,
      bound,
      passResult,
      repoRoot,
      requestedModel: client.model,
      runtime,
      scope,
      tree,
      workspace: scratch.isErr() ? null : scratch.value,
    },
    publication,
    scratchRoot,
  });
}
