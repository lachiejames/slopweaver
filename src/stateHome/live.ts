/**
 * The `live` area of the state-home contract: the RETIRED `$home/live` files every durable record used to be, each now
 * a row of the local store. Nothing writes under `$home/live` any more. These paths survive only as IMPORT SOURCES:
 * each is read once, by the `*HomeImport.ts` module of the register that replaced it, on that register's first store
 * operation, and is inert after that (`src/__tests__/unit/stateHome/retiredLiveReaders.test.ts` holds every other
 * module off them). Each leaf below names the register it was imported into.
 *
 * Process-lifetime state lives in the home's runtime directory (`../stateRuntime.ts`'s `liveRuntimePaths`), and
 * rebuildable readings and downloads in its cache directory (`../homeCache.ts`'s `homeCachePaths`).
 *
 * Part of the one `$SLOPWEAVER_HOME` contract tree, composed by `../stateHome.ts`, which is the only module that
 * imports it.
 */

import { join } from "node:path";

/** The live area's fields of {@link ../stateHome.StateHomePaths}. */
export interface LiveStateHomePaths {
  /** The retired `$home/live` files, each read once by its register's one-time import. */
  readonly live: {
    /** `$home/live/sync-runs` — one directory per corpus source; imported into ledger `sync-runs`. */
    readonly syncRunsDir: string;
    /** `$home/live/console-sync-failures.jsonl` — imported into ledger `console-sync-failures`. */
    readonly consoleSyncFailuresJsonl: string;
    /** `$home/live/events` — the supervisor stream and its readers' byte-offset cursors. */
    readonly events: {
      /** `$home/live/events/stream.jsonl` — imported into ledger `supervisor-events`. */
      readonly streamJsonl: string;
      /** `$home/live/events/cursors` — imported, inside the stream's import, into keyed `supervisor-event-cursors`. */
      readonly cursorsDir: string;
    };
    /** `$home/live/machine` — what the machine gauge found, and the owner's disk limits. */
    readonly machine: {
      /** `$home/live/machine/dispatches.jsonl` — imported into ledger `machine-dispatches`. */
      readonly dispatchesJsonl: string;
      /** `$home/live/machine/disk-limits.json` — imported into singleton `machine-disk-limits`. */
      readonly diskLimitsJson: string;
    };
    /** `$home/live/github` — the merge lane's hold and its journal. */
    readonly github: {
      /** `$home/live/github/merge-hold.json` — imported into singleton `github-merge-holds`. */
      readonly mergeHoldJson: string;
      /** `$home/live/github/hold-ledger.jsonl` — imported into ledger `github-hold-ledger`. */
      readonly holdLedgerJsonl: string;
    };
    /** `$home/live/gmail` — what a Gmail verb recorded about the owner's own drafts and cards. */
    readonly gmail: {
      /**
       * `$home/live/gmail/board-drafts` — receipts and claims; imported into keyed `gmail-board-draft-receipts` and
       * `gmail-board-draft-claims`.
       */
      readonly boardDrafts: string;
      /** `$home/live/gmail/triage-cards` — imported into keyed `gmail-triage-cards`. */
      readonly triageCards: string;
    };
    /** `$home/live/listener` — the standing Slack listener's durable record. */
    readonly listener: {
      /** `$home/live/listener/arms.jsonl` — imported into ledger `listener-arms`. */
      readonly armsJsonl: string;
      /** `$home/live/listener/connections.json` — imported into singleton `listener-connections`. */
      readonly connectionsJson: string;
      /** `$home/live/listener/queue.jsonl` — imported into ledger `listener-captures`. */
      readonly queueJsonl: string;
    };
    /** `$home/live/slack` — the Slack ask ledgers, the witness and recovery state, and the per-ask turn records. */
    readonly slack: {
      /** `$home/live/slack/asks.jsonl` — imported into ledger `slack-asks`. */
      readonly asksJsonl: string;
      /** `$home/live/slack/supersessions.jsonl` — imported into ledger `slack-supersessions`. */
      readonly supersessionsJsonl: string;
      /** `$home/live/slack/placements.jsonl` — imported into ledger `slack-placements`. */
      readonly placementsJsonl: string;
      /** `$home/live/slack/witness-state.json` — imported into singleton `slack-witness-state`. */
      readonly witnessStateJson: string;
      /** `$home/live/slack/witness-outcomes.jsonl` — imported into ledger `slack-witness-outcomes`. */
      readonly witnessOutcomesJsonl: string;
      /** `$home/live/slack/ignored-asks.jsonl` — imported into ledger `slack-ignored-asks`. */
      readonly ignoredAsksJsonl: string;
      /** `$home/live/slack/ignored-conversations.jsonl` — imported into ledger `slack-ignored-conversations`. */
      readonly ignoredConversationsJsonl: string;
      /** `$home/live/slack/dispatches` — imported into keyed `slack-dispatches`. */
      readonly dispatches: string;
      /**
       * `$home/live/slack/checkpoints` — imported into keyed `slack-checkpoint-drafts` and ledger
       * `slack-checkpoint-log`.
       */
      readonly checkpoints: string;
      /**
       * `$home/live/slack/detectives` — each wave's record imported into keyed `slack-detective-waves`; a wave's
       * working briefs and reports live in the runtime directory.
       */
      readonly detectives: string;
      /** `$home/live/slack/turn-markers` — imported into keyed `slack-turn-markers`. */
      readonly turnMarkers: string;
      /** `$home/live/slack/worker-sessions` — imported into keyed `slack-worker-sessions`. */
      readonly workerSessions: string;
      /**
       * `$home/live/slack/reviews` — imported into keyed `slack-review-records`, `slack-review-packets`,
       * `slack-review-verdicts` and `slack-reviewed-answers`.
       */
      readonly reviews: string;
      /** `$home/live/slack/progress` — imported into ledger `slack-progress`. */
      readonly progress: string;
      /** `$home/live/slack/turn-journal` — imported into ledger `slack-turn-journal`. */
      readonly turnJournal: string;
      /** `$home/live/slack/recovery-sweep.json` — imported into singleton `slack-recovery-sweep`. */
      readonly recoverySweepJson: string;
    };
    /** `$home/live/vuln` — the vulnerability-fix flywheel's per-install rulings. */
    readonly vuln: {
      /** `$home/live/vuln/reviewers.json` — imported into singleton `vuln-reviewers`. */
      readonly reviewersJson: string;
      /** `$home/live/vuln/not-a-bump.json` — imported into singleton `vuln-not-a-bump`. */
      readonly notABumpJson: string;
    };
    /** `$home/live/recipe` — the automation state. */
    readonly recipe: {
      /** `$home/live/recipe/definitions` — imported into keyed `recipe-definitions`. */
      readonly definitionsDir: string;
      /** `$home/live/recipe/definition-runs.json` — imported into singleton `recipe-definition-runs`. */
      readonly definitionRunsJson: string;
      /** `$home/live/recipe/metrics-push` — imported into keyed `recipe-metrics-push`. */
      readonly metricsPushDir: string;
      /** `$home/live/recipe/postings` — imported into keyed `recipe-postings`. */
      readonly postingsDir: string;
      /** `$home/live/recipe/slot-attempts` — imported into keyed `recipe-slot-attempts`. */
      readonly slotAttemptsDir: string;
      /** `$home/live/recipe/repairs.jsonl` — imported into ledger `recipe-repairs`. */
      readonly repairsJsonl: string;
      /** `$home/live/recipe/failure-explanations.jsonl` — imported into ledger `recipe-failure-explanations`. */
      readonly failureExplanationsJsonl: string;
      /** `$home/live/recipe/resync-owned.json` — imported into singleton `recipe-resync-owned`. */
      readonly resyncOwnedJson: string;
      /** `$home/live/recipe/team-repositories.json` — imported into singleton `recipe-team-repositories`. */
      readonly teamRepositoriesJson: string;
      /** `$home/live/recipe/own-repositories.json` — imported into singleton `recipe-own-repositories`. */
      readonly ownRepositoriesJson: string;
      /** `$home/live/recipe/retirements.json` — imported into singleton `recipe-retirements`. */
      readonly retirementsJson: string;
      /** `$home/live/recipe/switches.jsonl` — imported into ledger `recipe-switches`. */
      readonly switchesJsonl: string;
      /** `$home/live/recipe/resync-state` — imported into keyed `recipe-resync-state`. */
      readonly resyncStateDir: string;
      /**
       * `$home/live/recipe/propagation` — imported into keyed `recipe-propagation-records` and
       * `recipe-propagation-batches`.
       */
      readonly propagationDir: string;
      /** `$home/live/recipe/finding-debt` — imported into keyed `recipe-finding-debts`. */
      readonly findingDebtDir: string;
    };
  };
}

/**
 * The recipe sub-tree of {@link liveHomePaths}, its own function so the parent stays short enough to hold whole.
 *
 * @param root the `live/recipe` directory itself
 * @returns the recipe sub-tree, rooted at `root`
 */
function recipeHomePaths({ root }: { root: string }): LiveStateHomePaths["live"]["recipe"] {
  return {
    definitionRunsJson: join(root, "definition-runs.json"),
    definitionsDir: join(root, "definitions"),
    failureExplanationsJsonl: join(root, "failure-explanations.jsonl"),
    findingDebtDir: join(root, "finding-debt"),
    metricsPushDir: join(root, "metrics-push"),
    ownRepositoriesJson: join(root, "own-repositories.json"),
    postingsDir: join(root, "postings"),
    propagationDir: join(root, "propagation"),
    repairsJsonl: join(root, "repairs.jsonl"),
    resyncOwnedJson: join(root, "resync-owned.json"),
    resyncStateDir: join(root, "resync-state"),
    retirementsJson: join(root, "retirements.json"),
    slotAttemptsDir: join(root, "slot-attempts"),
    switchesJsonl: join(root, "switches.jsonl"),
    teamRepositoriesJson: join(root, "team-repositories.json"),
  };
}

/**
 * The `live/slack` sub-tree of {@link liveHomePaths}, its own function for the same reason as {@link recipeHomePaths}.
 *
 * @param root the `live/slack` directory itself
 * @returns the Slack sub-tree, rooted at `root`
 */
function liveSlackPaths({ root }: { root: string }): LiveStateHomePaths["live"]["slack"] {
  return {
    asksJsonl: join(root, "asks.jsonl"),
    checkpoints: join(root, "checkpoints"),
    detectives: join(root, "detectives"),
    dispatches: join(root, "dispatches"),
    ignoredAsksJsonl: join(root, "ignored-asks.jsonl"),
    ignoredConversationsJsonl: join(root, "ignored-conversations.jsonl"),
    placementsJsonl: join(root, "placements.jsonl"),
    progress: join(root, "progress"),
    recoverySweepJson: join(root, "recovery-sweep.json"),
    reviews: join(root, "reviews"),
    supersessionsJsonl: join(root, "supersessions.jsonl"),
    turnJournal: join(root, "turn-journal"),
    turnMarkers: join(root, "turn-markers"),
    witnessOutcomesJsonl: join(root, "witness-outcomes.jsonl"),
    witnessStateJson: join(root, "witness-state.json"),
    workerSessions: join(root, "worker-sessions"),
  };
}

/**
 * Resolve the retired `live` sub-tree.
 *
 * @param home the Slopweaver home
 * @returns the live sub-tree, rooted at `home`
 */
function liveHomePaths({ home }: { home: string }): LiveStateHomePaths["live"] {
  const live = join(home, "live");
  return {
    consoleSyncFailuresJsonl: join(live, "console-sync-failures.jsonl"),
    events: { cursorsDir: join(live, "events", "cursors"), streamJsonl: join(live, "events", "stream.jsonl") },
    github: {
      holdLedgerJsonl: join(live, "github", "hold-ledger.jsonl"),
      mergeHoldJson: join(live, "github", "merge-hold.json"),
    },
    gmail: { boardDrafts: join(live, "gmail", "board-drafts"), triageCards: join(live, "gmail", "triage-cards") },
    listener: {
      armsJsonl: join(live, "listener", "arms.jsonl"),
      connectionsJson: join(live, "listener", "connections.json"),
      queueJsonl: join(live, "listener", "queue.jsonl"),
    },
    machine: {
      diskLimitsJson: join(live, "machine", "disk-limits.json"),
      dispatchesJsonl: join(live, "machine", "dispatches.jsonl"),
    },
    recipe: recipeHomePaths({ root: join(live, "recipe") }),
    slack: liveSlackPaths({ root: join(live, "slack") }),
    syncRunsDir: join(live, "sync-runs"),
    vuln: { notABumpJson: join(live, "vuln", "not-a-bump.json"), reviewersJson: join(live, "vuln", "reviewers.json") },
  };
}

/**
 * Resolve the live area under one home. Pure: no I/O.
 *
 * @param home the resolved Slopweaver home
 * @returns the live area's fields, rooted at `home`
 */
export function liveStateHomePaths({ home }: { home: string }): LiveStateHomePaths {
  return {
    live: liveHomePaths({ home }),
  };
}
