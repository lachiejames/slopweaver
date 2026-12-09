/**
 * The sweep's entrance gate — the effectful shell over `../../../live/turn/sweepIgnored.ts`'s pure partition.
 *
 * Its own module for the same reason `./abandoned.ts`, `./sweepCard.ts` and `./reviewSurface.ts` are:
 * `./dispatchSweep.ts` sits at the file-size ratchet, and this is a real seam — everything here happens
 * BEFORE either of the sweep's two passes, and nothing after it reads the registries again.
 *
 * All this layer does is read both ignore registries from the store once and report what they answered for. The
 * decision, the line and the whole measurement that made this necessary live in the pure module.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskLedgerError } from "../../../live/ask/errors.js";
import { currentlyIgnoredConversations } from "../../../live/ask/ignoredConversationStore.js";
import { currentlyIgnoredAsks } from "../../../live/ask/ignoreStore.js";
import type { AskLifecycle } from "../../../live/ask/lifecycle.js";
import type { SlackAskLedgers } from "../../../live/ask/ports.js";
import { ignoredSweepLine, partitionIgnoredSweepAsks } from "../../../live/turn/sweepIgnored.js";
import type { SweepCounts } from "../../../live/turn/sweepSummary.js";

/**
 * Drop every ask a permanent ignore registry has already answered for, naming each one it dropped.
 *
 * Runs over the sweep's whole selection — `--ask`'s own filter included, so an operator naming a real ask
 * that is really ignored is told exactly that rather than "no ask in this home".
 *
 * @param askLedgers the ask ledgers both registries are read from
 * @param counts the sweep's counters, whose `ignored` is incremented in place
 * @param entries the asks this sweep selected, in log order
 * @param home the resolved state home
 * @param writeLine where each suppressed ask's line is reported
 * @returns the asks the sweep may go on to judge, in the same order, or the registry that could not be read — a
 *   sweep that cannot tell whether an ask is ignored must not judge it
 */
export async function admittedSweepAsks({
  askLedgers,
  counts,
  entries,
  home,
  writeLine,
}: {
  askLedgers: SlackAskLedgers;
  counts: SweepCounts;
  entries: readonly AskLifecycle[];
  home: string;
  writeLine: (input: { line: string }) => void;
}): Promise<Result<readonly AskLifecycle[], AskLedgerError>> {
  const ignoredAsks = await currentlyIgnoredAsks({ home, ignoredAsks: askLedgers.ignoredAsks });
  if (ignoredAsks.isErr()) {
    return err(ignoredAsks.error);
  }
  const ignoredConversations = await currentlyIgnoredConversations({
    home,
    ignoredConversations: askLedgers.ignoredConversations,
  });
  if (ignoredConversations.isErr()) {
    return err(ignoredConversations.error);
  }
  const partition = partitionIgnoredSweepAsks({
    entries,
    ignoredAsks: ignoredAsks.value,
    ignoredConversations: ignoredConversations.value,
  });
  for (const ask of partition.ignored) {
    writeLine({ line: ignoredSweepLine({ ask }) });
    counts.ignored++;
  }
  return ok(partition.sweep);
}
