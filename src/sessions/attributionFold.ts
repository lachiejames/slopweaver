/**
 * The accumulators `./attribution.ts` folds each row into, and what a closed row carries: Claude's four counters and
 * model-weighted units, Codex's pass counts and five counters — each provider in its own, never blended.
 *
 * Claude is priced over the turns whose model the weight card names (`./modelWeight.ts`); the rest are counted,
 * never priced. Codex is counted one pass per record whatever its attempts, and its counters are a
 * `measuredSubtotal`: a floor whenever a pass was partly or wholly unmeasured (`../codex/passUsage.ts`).
 *
 * Pure.
 */
import { measuredTokens, summarizePassUsage } from "../codex/passUsage.js";
import type { CodexArtifactRecord, CodexUsage } from "../codex/types.js";
import { modelWeightedUsage } from "./modelWeight.js";
import { sumUsage, type UsageTotals, ZERO_USAGE } from "./sessionCost.js";

/**
 * One row's Claude draw.
 *
 * @internal — reachable through {@link AttributionTotals}.
 */
export interface ClaudeAttribution {
  readonly transcripts: number;
  readonly usage: UsageTotals;
  /** Model-weighted units over the covered turns only. */
  readonly units: number;
  readonly coveredTurns: number;
  readonly totalTurns: number;
  /** Model ids the weight card does not name: their turns are counted, never priced. */
  readonly excludedModels: readonly string[];
}

/**
 * One row's Codex passes.
 *
 * @internal — reachable through {@link AttributionTotals}.
 */
export interface CodexAttribution {
  readonly passes: number;
  readonly completePasses: number;
  readonly partialPasses: number;
  readonly unmeasuredPasses: number;
  /** The five SDK counters, summed field by field over what was measured — a floor when any pass was not. */
  readonly measuredSubtotal: CodexUsage;
}

/** One provider pair of closed totals: what a row, and the window as a whole, carries. */
export interface AttributionTotals {
  readonly claude: ClaudeAttribution;
  readonly codex: CodexAttribution;
}

/** A Codex usage reading with every counter at zero. */
const ZERO_CODEX: CodexUsage = {
  cache_write_input_tokens: 0,
  cached_input_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
};

/** The running totals one row folds into. */
export interface Accumulator {
  transcripts: number;
  readonly models: Map<string, UsageTotals>;
  passes: number;
  completePasses: number;
  partialPasses: number;
  unmeasuredPasses: number;
  measured: CodexUsage;
}

/**
 * A fresh accumulator.
 *
 * @returns one with every count at zero
 */
export function emptyAccumulator(): Accumulator {
  return {
    completePasses: 0,
    measured: ZERO_CODEX,
    models: new Map(),
    partialPasses: 0,
    passes: 0,
    transcripts: 0,
    unmeasuredPasses: 0,
  };
}

/**
 * Add one transcript's in-window usage into an accumulator.
 *
 * @param into the accumulator, mutated in place
 * @param usage the transcript's usage entries inside the window, per model
 */
export function addTranscript({
  into,
  usage,
}: {
  into: Accumulator;
  usage: readonly { readonly model: string; readonly totals: UsageTotals }[];
}): void {
  into.transcripts += 1;
  for (const entry of usage) {
    const before = into.models.get(entry.model);
    into.models.set(entry.model, before === undefined ? entry.totals : sumUsage({ left: before, right: entry.totals }));
  }
}

/** Add one Codex usage reading to another, field by field. */
function addCodex({ left, right }: { left: CodexUsage; right: CodexUsage }): CodexUsage {
  return {
    cache_write_input_tokens: left.cache_write_input_tokens + right.cache_write_input_tokens,
    cached_input_tokens: left.cached_input_tokens + right.cached_input_tokens,
    input_tokens: left.input_tokens + right.input_tokens,
    output_tokens: left.output_tokens + right.output_tokens,
    reasoning_output_tokens: left.reasoning_output_tokens + right.reasoning_output_tokens,
  };
}

/**
 * Add one pass into an accumulator.
 *
 * @param into the accumulator, mutated in place
 * @param record the pass, counted once whatever its attempts
 */
export function addPass({ into, record }: { into: Accumulator; record: CodexArtifactRecord }): void {
  const summary = summarizePassUsage({ record });
  into.passes += 1;
  if (summary.kind === "complete") {
    into.completePasses += 1;
  } else if (summary.kind === "partial") {
    into.partialPasses += 1;
  } else {
    into.unmeasuredPasses += 1;
  }
  const tokens = measuredTokens({ summary });
  if (tokens !== undefined) {
    into.measured = addCodex({ left: into.measured, right: tokens });
  }
}

/** Close an accumulator's Claude half. */
function claudeOf({ acc }: { acc: Accumulator }): ClaudeAttribution {
  const usage = [...acc.models.entries()].map(([model, totals]) => ({ model, totals }));
  const summed = usage.reduce((left, entry) => sumUsage({ left, right: entry.totals }), ZERO_USAGE);
  const weighted = modelWeightedUsage({ usage });
  if (!weighted.known) {
    return {
      coveredTurns: 0,
      excludedModels: [],
      totalTurns: 0,
      transcripts: acc.transcripts,
      units: 0,
      usage: summed,
    };
  }
  return {
    coveredTurns: weighted.value.coveredTurns,
    excludedModels: weighted.value.excludedModels,
    totalTurns: weighted.value.totalTurns,
    transcripts: acc.transcripts,
    units: weighted.value.units,
    usage: summed,
  };
}

/**
 * Close an accumulator into the totals a row carries.
 *
 * @param acc the accumulator
 * @returns its Claude and Codex halves
 */
export function closeAccumulator({ acc }: { acc: Accumulator }): AttributionTotals {
  return {
    claude: claudeOf({ acc }),
    codex: {
      completePasses: acc.completePasses,
      measuredSubtotal: acc.measured,
      partialPasses: acc.partialPasses,
      passes: acc.passes,
      unmeasuredPasses: acc.unmeasuredPasses,
    },
  };
}

/**
 * Every integer counter a pair of totals carries, in a fixed order, for the reconciliation.
 *
 * @param claude the Claude half
 * @param codex the Codex half
 * @returns the counters
 */
export function countersOf({ claude, codex }: AttributionTotals): readonly number[] {
  return [
    claude.transcripts,
    claude.usage.turns,
    claude.usage.inputTokens,
    claude.usage.outputTokens,
    claude.usage.cacheReadTokens,
    claude.usage.cacheCreationTokens,
    claude.coveredTurns,
    codex.passes,
    codex.completePasses,
    codex.partialPasses,
    codex.unmeasuredPasses,
    codex.measuredSubtotal.input_tokens,
    codex.measuredSubtotal.cached_input_tokens,
    codex.measuredSubtotal.cache_write_input_tokens,
    codex.measuredSubtotal.output_tokens,
    codex.measuredSubtotal.reasoning_output_tokens,
  ];
}
