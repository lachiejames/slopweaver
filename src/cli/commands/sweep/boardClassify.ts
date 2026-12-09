/**
 * The classification half of `sweep board` (`./boardRun.ts`): read the board the way `handover list` does, re-run each
 * row's own probes and classify the live rows, with the terminal ones judged for `UNCARDED` only.
 */

import { resolve } from "node:path";

import { archivedDependencies, journalEvidence } from "../../../handover/assemble.js";
import { isClosedBoardSection } from "../../../handover/boardRefusal.js";
import { composeBoardModels } from "../../../handover/boardState.js";
import { type BoardModel } from "../../../handover/boardTypes.js";
import { type HandoverDoc } from "../../../handover/doc.js";
import { scanBoard } from "../../../handover/store.js";
import type { FetchPrClosure } from "../../../live/github/prClosure.js";
import { stateHomePaths } from "../../../stateHome.js";
import { classifyBoard, type SweepCandidate } from "../../../sweep/classify.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { deadlineIn, probeStates } from "../handover/probeSweep.js";
import type { PageReachReaders } from "../handover/uncardedPageGate.js";
import { type BoardValues } from "./boardArgs.js";
import { partialReadReasons, unreadableSubReads } from "./boardPartialRead.js";
import { uncardedCandidates } from "./boardQueue.js";
import { flag } from "./core.js";
import { readEndedPullRequests } from "./endedRead.js";
import { boardSupersessions } from "./rowTexts.js";

/** The seams one classified pass reads through: where a diagnostic goes, and the page-reach registers. */
interface ClassifyDeps {
  readonly writeDiagnostic: (line: string) => void;
  /** The lock-in ledger and hand register an `UNCARDED` judgement reads, once per pass. */
  readonly pageReach: PageReachReaders;
}

/** One classified pass: every candidate, the docs scanned, and why a `--write` of it would be partial. */
interface BoardPass {
  readonly candidates: readonly SweepCandidate[];
  readonly docs: readonly HandoverDoc[];
  readonly partial: () => readonly string[];
}

/**
 * Whether one row is in the requested priority cohort.
 *
 * @param model the composed row
 * @param priority the requested priority, or undefined for every row
 * @returns true when the row belongs in the output
 */
function matchesPriority({ model, priority }: { model: BoardModel; priority: string | undefined }): boolean {
  if (priority === undefined) {
    return true;
  }
  return model.doc.priority === priority;
}

/**
 * Compose the scanned docs into rows the way `handover list` does: their journals, their probes within the budget,
 * and the archived docs a `blockedBy` resolves against.
 *
 * @param docs the docs the scan read
 * @param handoverDir the board directory the docs came from
 * @param seconds the probe budget
 * @param values the parsed flags
 * @returns the composed rows and every read they rest on
 */
function composePass({
  deps,
  docs,
  handoverDir,
  home,
  seconds,
  values,
}: {
  deps: ClassifyDeps;
  docs: readonly HandoverDoc[];
  handoverDir: string;
  home: string;
  seconds: number;
  values: BoardValues;
}): {
  archived: ReturnType<typeof archivedDependencies>;
  journals: ReturnType<typeof journalEvidence>;
  models: readonly BoardModel[];
  probes: ReturnType<typeof probeStates>;
} {
  const journals = journalEvidence({ docs, runsDir: stateHomePaths({ home }).runs });
  const probes = probeStates({
    base: flag({ name: "base", values }),
    deadline: deadlineIn({ seconds }),
    docs,
    runCommands: values["probe"] === true,
  });
  if (probes.unresolved > 0) {
    deps.writeDiagnostic(
      `sweep board: the deadline cut the probe sweep short of ${String(probes.unresolved)} of ${String(probes.total)} row(s) that declare probes — they read KEEP, unevaluated, not UNWITNESSED`,
    );
  }
  const archived = archivedDependencies({ docs, handoverDir });
  const models = composeBoardModels({
    journals,
    probeStates: probes.states,
    resolutionDocs: [...docs, ...archived],
    roots: docs,
  });
  return { archived, journals, models, probes };
}

/**
 * Read the board the way `handover list` does and classify it: the live rows by `classifyBoard`, the terminal ones
 * for `UNCARDED` only.
 *
 * @param handoverDir the board directory to scan
 * @param seconds the probe budget
 * @param values the parsed flags
 * @param fetch the pull-request closure read `PR_ENDED` is judged with
 * @returns the pass, or the error exit when the board would not scan
 */
export async function classifyPass({
  deps,
  fetch,
  handoverDir,
  home,
  seconds,
  values,
}: {
  deps: ClassifyDeps;
  fetch: FetchPrClosure;
  handoverDir: string;
  home: string;
  seconds: number;
  values: BoardValues;
}): Promise<BoardPass | number> {
  const scan = scanBoard({ handoverDir });
  if (scan.isErr()) {
    deps.writeDiagnostic(`sweep board: ${scan.error.message}`);
    return EXIT_ERROR;
  }
  const docs = scan.value.docs;
  const { archived, journals, models, probes } = composePass({ deps, docs, handoverDir, home, seconds, values });
  const priority = flag({ name: "priority", values });
  const live = models.filter((model) => !isClosedBoardSection({ section: model.section }));
  const supersessions = boardSupersessions({ docs, handoverDir, journals, live });
  const terminal = models.filter(
    (model) => isClosedBoardSection({ section: model.section }) && matchesPriority({ model, priority }),
  );
  const uncarded = await judgeUncarded({ deps, home, journals, models, terminal });
  const classified = await classifyLive({
    board: { handoverDir: resolve(handoverDir), home: resolve(home) },
    deps,
    fetch,
    models: live.filter((model) => matchesPriority({ model, priority })),
    supersessions: supersessions.edges,
  });
  const partial = (): readonly string[] => [
    ...partialReadReasons({
      elsewhere: resolve(handoverDir) !== resolve(stateHomePaths({ home }).handovers),
      filtered: flag({ name: "verdict", values }) !== undefined || priority !== undefined,
      subReads: unreadableSubReads({
        archived,
        docs,
        generations: supersessions.archiveUnreadable,
        handoverDir,
        journals,
        texts: supersessions.unreadable,
      }),
      unreadable: scan.value.unreadable,
      unresolved: probes.unresolved,
    }),
    ...uncardedUnreadReasons({ unread: uncarded.unread }),
  ];
  return { candidates: [...classified, ...uncarded.candidates], docs, partial };
}

/** Judge the terminal rows for `UNCARDED`, naming on the diagnostic channel each register that would not read. */
async function judgeUncarded({
  deps,
  home,
  journals,
  models,
  terminal,
}: {
  deps: ClassifyDeps;
  home: string;
  journals: ReturnType<typeof journalEvidence>;
  models: readonly BoardModel[];
  terminal: readonly BoardModel[];
}): ReturnType<typeof uncardedCandidates> {
  const uncarded = await uncardedCandidates({
    home: resolve(home),
    journals,
    models,
    pageReach: deps.pageReach,
    terminal,
  });
  uncarded.unread.forEach((line) => {
    deps.writeDiagnostic(`sweep board: UNCARDED was not judged — ${line}`);
  });
  return uncarded;
}

/** Classify the wanted live rows against the pull-request closures read for `PR_ENDED`, naming each read that failed. */
async function classifyLive({
  board,
  deps,
  fetch,
  models,
  supersessions,
}: {
  board: Parameters<typeof classifyBoard>[0]["board"];
  deps: ClassifyDeps;
  fetch: FetchPrClosure;
  models: readonly BoardModel[];
  supersessions: Parameters<typeof classifyBoard>[0]["supersessions"];
}): Promise<ReturnType<typeof classifyBoard>> {
  // A failed GitHub read leaves its row at the verdict the board alone gives it, so it never makes a pass partial.
  const ended = await readEndedPullRequests({ fetch, models });
  ended.unread.forEach((line) => {
    deps.writeDiagnostic(`sweep board: PR_ENDED could not read ${line} — its row keeps the board's own verdict`);
  });
  return classifyBoard({ board, closures: ended.closures, models, supersessions });
}

/** Why a `--write` of this pass is partial on the `UNCARDED` side: each page-reach register that would not read. */
function uncardedUnreadReasons({ unread }: { unread: readonly string[] }): readonly string[] {
  return unread.map((line) => `the page-reach registers would not read, so UNCARDED went unjudged: ${line}`);
}
