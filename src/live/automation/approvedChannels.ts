/**
 * Every channel this install's recipe rows carry the owner's own recorded approval for — the effectful shell the
 * DOOR's half of the scheduled-post channel rule reads.
 *
 * The definitions register IS the register. There is deliberately no second store, and the reason is the one
 * `./definition.ts`'s header already gives for the definitions living outside the repository: an approval names a
 * real Slack conversation id, which `hygiene/scan.ts` refuses in any tracked file wherever `IDENTIFIER_VERDICT` reads
 * `refuse`. A store of its own would be one more thing for a reader to find stale.
 *
 * A row's approval is READ here and never judged: whether it admits a particular firing is
 * `./postTarget.ts`'s question, asked with the recipe in hand. This module answers only "has the owner
 * approved this channel for anything", which is the most the wire can support — see
 * `../../outbound/slack/scheduledPostChannel.ts`.
 *
 * An EMPTY register answers an empty list, so a scheduled post on an install with no rows is refused anywhere but
 * the owner's DM rather than admitted everywhere, and a malformed row is simply not in it — a row nobody can parse
 * has approved nothing. A register that cannot be READ is the store's refusal, never an empty list: the caller
 * refuses a scheduled post naming it rather than reporting the channel unapproved.
 */
import { err, ok, type Result } from "../../lib/result.js";
import type { RecipeDefinitionPort } from "./definitionPort.js";
import { loadRecipeDefinitions } from "./definitionStore.js";

/**
 * Every channel any parsable recipe row records the owner's approval for, deduped, in sorted order.
 *
 * Sorted rather than in roster order so a refusal that lists them reads the same on two runs.
 *
 * @param home the state home whose store holds the rows
 * @param definitions the definitions register's port
 * @returns every approved channel id, deduped and sorted, or why the register could not be read
 */
export async function approvedScheduledChannelsOf({
  home,
  definitions,
}: {
  readonly home: string;
  readonly definitions: RecipeDefinitionPort;
}): Promise<Result<readonly string[], string>> {
  const roster = await loadRecipeDefinitions({ board: null, definitions, home });
  if (roster.isErr()) {
    return err(roster.error.message);
  }
  const channels = new Set<string>();
  for (const definition of roster.value.definitions) {
    // An `if` rather than a `?? []`: `no-silent-fallback` refuses every `??` in this tree,
    // and an absent approval list is a state worth reading as one rather than as an empty one.
    if (definition.channelApprovals === undefined) {
      continue;
    }
    for (const approval of definition.channelApprovals) {
      channels.add(approval.channel);
    }
  }
  return ok([...channels].toSorted());
}
