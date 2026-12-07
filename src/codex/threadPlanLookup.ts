/**
 * Which registered Codex destination ran each thread: the one whose store holds the thread's rollout file.
 *
 * A pass record names its threads but not the destination it routed to, and Codex names every rollout after its
 * thread (`sessions/YYYY/MM/DD/rollout-<when>-<threadId>.jsonl`), so the file's NAME answers it. Read-only and
 * byte-free: it lists directories through `./rolloutWalk.ts`'s one walk, whose entry rule refuses links and
 * multi-linked files, and never opens a rollout. Each physical store is walked once (`./modelBurnScan.ts`'s
 * `realHomeOf`), under the first row naming it.
 *
 * A thread found in two stores is AMBIGUOUS and maps to neither; a thread found in none is UNRESOLVED; every place
 * the walk passed over is counted, so "found in no store" is never presented as proof that no store held it.
 * MEASURED cost: one full walk of every store's entries, no file read — `./quotaLog.ts` records 4,860 metadata stats
 * across three homes at 0.23 s. Reproduce: `time slopweaver session attribute --by plan`.
 */
import { basename } from "node:path";

import type { RegisteredPlan } from "../plans/types.js";
import { realHomeOf } from "./modelBurnScan.js";
import { walkRollouts } from "./rolloutWalk.js";

/** What the lookup found, and what it could not settle. */
export interface ThreadPlanLookup {
  /** Thread id to the destination alias whose store alone holds its rollout. */
  readonly byThread: ReadonlyMap<string, string>;
  readonly unresolved: readonly string[];
  readonly ambiguous: readonly string[];
  /** Distinct physical stores walked. */
  readonly storesWalked: number;
  /** Places the walk passed over that could hold a rollout (`./rolloutWalk.ts`'s `hiddenPlaces`). */
  readonly hiddenPlaces: number;
}

/** A rollout file name's thread id: the last 36 characters before `.jsonl`, after a `-`. */
const ROLLOUT_THREAD = /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/u;

/**
 * The thread id a rollout file's name carries, or `undefined` when it is not a rollout name.
 *
 * @param path the rollout file's path
 * @returns the thread id
 */
export function rolloutThreadId({ path }: { path: string }): string | undefined {
  return ROLLOUT_THREAD.exec(basename(path))?.[1];
}

/** Each distinct physical Codex store, under the first row naming it. */
function distinctCodexStores({ plans }: { plans: readonly RegisteredPlan[] }): readonly RegisteredPlan[] {
  const seen = new Set<string>();
  return plans.filter((plan) => {
    if (plan.provider !== "codex") {
      return false;
    }
    const real = realHomeOf({ storeDir: plan.storeDir });
    if (seen.has(real)) {
      return false;
    }
    seen.add(real);
    return true;
  });
}

/** Walk each store once, collecting which aliases hold each wanted thread and how many places were passed over. */
function holdersOf({ stores, threadIds }: { stores: readonly RegisteredPlan[]; threadIds: ReadonlySet<string> }): {
  readonly holders: ReadonlyMap<string, ReadonlySet<string>>;
  readonly hiddenPlaces: number;
} {
  const holders = new Map<string, Set<string>>();
  let hiddenPlaces = 0;
  for (const store of stores) {
    const walk = walkRollouts({ codexHome: store.storeDir });
    hiddenPlaces += walk.hiddenPlaces;
    const found = walk.candidates
      .map((candidate) => rolloutThreadId({ path: candidate.path }))
      .filter((thread): thread is string => thread !== undefined && threadIds.has(thread));
    for (const thread of found) {
      const held = holders.get(thread);
      if (held === undefined) {
        holders.set(thread, new Set([store.alias]));
      } else {
        held.add(store.alias);
      }
    }
  }
  return { hiddenPlaces, holders };
}

/**
 * Find which registered Codex destination holds each wanted thread's rollout.
 *
 * @param plans the registered plans; only Codex rows are walked
 * @param threadIds the threads to place — only these are looked for
 * @returns each placed thread's alias, and what was unresolved, ambiguous or passed over
 */
export function scanThreadPlans({
  plans,
  threadIds,
}: {
  plans: readonly RegisteredPlan[];
  threadIds: ReadonlySet<string>;
}): ThreadPlanLookup {
  const stores = threadIds.size === 0 ? [] : distinctCodexStores({ plans });
  const { holders, hiddenPlaces } = holdersOf({ stores, threadIds });
  const storesWalked = stores.length;
  const byThread = new Map<string, string>();
  const ambiguous: string[] = [];
  const unresolved: string[] = [];
  for (const thread of [...threadIds].toSorted()) {
    const held = holders.get(thread);
    if (held === undefined) {
      unresolved.push(thread);
      continue;
    }
    const [only, ...rest] = [...held];
    if (only === undefined || rest.length > 0) {
      ambiguous.push(thread);
    } else {
      byThread.set(thread, only);
    }
  }
  return { ambiguous, byThread, hiddenPlaces, storesWalked, unresolved };
}
