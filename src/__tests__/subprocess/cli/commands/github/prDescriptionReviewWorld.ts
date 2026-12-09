/*
 * The world `github pr review-prepare`, `github pr review-record` and the write verbs' check run in, end to end: a real
 * pull request checkout, a real rules tree, a real packet repository and receipt store under a throwaway home. Only
 * the reviewer is a fixture: a Codex pass record or a Claude fallback receipt built over the packet's own commits,
 * handed in through the deps seam.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runGithubPrReviewPrepare } from "../../../../../cli/commands/github/prDescriptionReviewPrepareRun.js";
import {
  type GithubPrDescriptionReviewDeps,
  runGithubPrReviewRecord,
} from "../../../../../cli/commands/github/prDescriptionReviewRun.js";
import type { FallbackReceiptScan } from "../../../../../codex/fallbackDocuments.js";
import type { ClaudeFallbackReviewReceipt } from "../../../../../codex/fallbackReview.js";
import type { CodexArtifactRecord } from "../../../../../codex/types.js";
import type { AttachUploadStanding } from "../../../../../handover/attachUploadRuling.js";
import { ok, unwrap } from "../../../../../lib/result.js";
import type { DescriptionUnderReview } from "../../../../../outbound/github/descriptionReviewGate.js";
import { releaseRecordedPreparation } from "../../../../../outbound/github/descriptionReviewReapStore.js";
import { preparationsDirectory, readPreparationAtRoot } from "../../../../../outbound/github/descriptionReviewStore.js";
import {
  DESCRIPTION_RULE_FILES,
  type DescriptionReviewComment,
  type ExistingPullRequestComment,
} from "../../../../../outbound/github/descriptionReviewTypes.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { PERMITTED_ATTACH_UPLOAD } from "../../../../attachRunFixture.js";
import { memoryReviewAttemptPort } from "../../../../codexPassFixture.js";
import { gitInTemp } from "../../../../tempGitRepo.js";
import {
  type BrokenCheck,
  codexPassRecord,
  fallbackReceiptOver,
  type PreparedPacket,
} from "./prDescriptionReviewReviewers.js";

/** A fixed identity, no signing and no hooks, for every command that writes a commit. */
export const IDENTITY: readonly string[] = [
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
];

const TITLE = "fix(widgets): count every widget once";
export const BODY =
  "Counts each widget once.\n\n## Test evidence\n\n| Check | Result |\n| --- | --- |\n| unit | pass |\n";

/** The one walkthrough comment the write posts. */
export const WALKTHROUGH: DescriptionReviewComment = {
  body: "💡 The counter now reads each widget once.",
  line: 1,
  path: "src/count.ts",
};

/** A conversation comment already on the open pull request. */
export const ON_THE_PR: ExistingPullRequestComment = {
  authorLogin: "zorvane",
  body: "Does this count a widget shared by two boards twice?",
  createdAtIso: "2026-11-17T00:30:00Z",
  id: "IC_1",
  kind: "issue-comment",
  updatedAtIso: "2026-11-17T00:30:00Z",
  url: "https://github.com/acme/widgets/pull/7#issuecomment-1",
};

/**
 * Commit everything in a working tree.
 *
 * @param repo the working tree to commit
 */
export function commitAll({ repo, message }: { repo: string; message: string }): void {
  gitInTemp({ args: ["add", "--all"], cwd: repo });
  gitInTemp({ args: [...IDENTITY, "commit", "--quiet", "--no-verify", "-m", message], cwd: repo });
}

/** One world's paths, its reviewer fixtures, what it observed, and the verbs run inside it. */
export interface DescriptionReviewWorld {
  readonly repo: string;
  readonly home: string;
  /** Where a packet's snapshot pool would live: absent until a test leases one. */
  readonly poolParent: string;
  /**
   * Whether `review-record` releases the packet it recorded, as production does. A test rewriting a receipt into a
   * shape from before receipts carried their delta turns it off, since every such receipt's packet was kept.
   */
  releaseOnRecord: boolean;
  readonly bodyFile: string;
  readonly commentsFile: string;
  readonly passes: Map<string, CodexArtifactRecord>;
  /** Every diagnostic line a verb wrote, in order. */
  readonly diagnostics: string[];
  /** Every line a verb printed to stdout, in order. */
  readonly printed: string[];
  /** Every pull-request number the comment reader was asked for. */
  readonly commentsAskedFor: number[];
  /** What the comment reader answers for the open pull request. */
  onThePr: readonly ExistingPullRequestComment[];
  /** The home's attach-upload standing; permitted unless a test refuses it. */
  attachUpload: AttachUploadStanding;
  /** The deps one session runs the verbs with. */
  readonly depsFor: (options: { session: string }) => GithubPrDescriptionReviewDeps;
  /** The full prepare argv over the checkout, for a new pull request unless one is named, at `feature` unless named. */
  readonly prepareArgs: (options?: { number?: number; branch?: string }) => string[];
  /** Prepare the packet as the writing session at `feature` unless another branch is named, and read it back. */
  readonly prepare: (options?: { number?: number; branch?: string }) => Promise<PreparedPacket>;
  /** Record one review id as the named session. */
  readonly record: (options: { reviewId: string; session: string }) => Promise<number>;
  /** Store a Codex pass over the packet, under its artifact id, a BROKEN one breaking `brokenAt` when named. */
  readonly codexPass: (
    options: PreparedPacket & { artifactId: string; verdict: "CLEAN" | "BROKEN"; brokenAt?: BrokenCheck },
  ) => void;
  /** Store a Claude fallback receipt over the packet. */
  readonly fallbackReview: (options: PreparedPacket & { receiptId: string }) => void;
  /** What the write verb would send, as it stands in the checkout now. */
  readonly described: (over?: Partial<DescriptionUnderReview>) => DescriptionUnderReview;
  /** Remove everything the world wrote. */
  readonly cleanUp: () => void;
}

/** The world's paths under one throwaway root. */
interface WorldPaths {
  readonly root: string;
  readonly repo: string;
  readonly rules: string;
  readonly home: string;
  readonly bodyFile: string;
  readonly commentsFile: string;
  readonly poolParent: string;
}

/** Mint the root and lay out a `main` branch with two files, a `feature` branch changing one, and the rules tree. */
function seedWorld(): WorldPaths {
  const root = mkdtempSync(join(tmpdir(), "sw-pr-desc-review-"));
  const paths = {
    bodyFile: join(root, "body.md"),
    commentsFile: join(root, "comments.json"),
    home: join(root, "home"),
    poolParent: join(root, "pools"),
    repo: join(root, "repo"),
    root,
    rules: join(root, "rules"),
  };
  const { repo } = paths;
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(paths.home);
  gitInTemp({ args: ["init", "--quiet", "--initial-branch=main"], cwd: repo });
  writeFileSync(join(repo, "src", "count.ts"), "export const count = 1;\n");
  writeFileSync(join(repo, "src", "other.ts"), "export const other = 1;\n");
  commitAll({ message: "base", repo });
  gitInTemp({ args: ["checkout", "--quiet", "-b", "feature"], cwd: repo });
  writeFileSync(join(repo, "src", "count.ts"), "export const count = 2;\n");
  commitAll({ message: "count once", repo });
  for (const file of DESCRIPTION_RULE_FILES) {
    mkdirSync(dirname(join(paths.rules, file)), { recursive: true });
    writeFileSync(join(paths.rules, file), `# ${file}\n\nA written rule.\n`);
  }
  writeFileSync(paths.bodyFile, BODY);
  // The change set touches code, so the write carries its walkthrough: a prepare refuses `[]` over it.
  writeFileSync(paths.commentsFile, `${JSON.stringify([WALKTHROUGH])}\n`);
  return paths;
}

/** A fallback scan holding exactly the receipts given. */
function scanOf({ receipts }: { receipts: ClaudeFallbackReviewReceipt[] }): FallbackReceiptScan {
  return {
    foreign: 0,
    foreignModes: [],
    foreignReceipts: [],
    pending: 0,
    pendingPlans: 0,
    planReceipts: [],
    problems: [],
    receipts,
    unboundReceipts: [],
    unreadable: 0,
  };
}

/** The full prepare argv over the world's checkout at `branch`, for a new pull request unless one is named. */
function prepareArgv({
  branch,
  paths,
  number,
}: {
  branch: string;
  paths: WorldPaths;
  number?: number | undefined;
}): string[] {
  const which = number === undefined ? ["--new"] : ["--number", String(number)];
  const { bodyFile, commentsFile, home, repo } = paths;
  const where = [
    "--repo",
    "acme/widgets",
    "--base",
    "main",
    "--base-ref",
    "main",
    "--head",
    branch,
    "--branch",
    branch,
    "--cwd",
    repo,
  ];
  return [...which, "--comments", commentsFile, ...where, "--title", TITLE, "--body-file", bodyFile, "--home", home];
}

/** What the write verb would send over the world's checkout, with any field replaced. */
function describedIn({
  paths,
  over,
}: {
  paths: WorldPaths;
  over: Partial<DescriptionUnderReview>;
}): DescriptionUnderReview {
  return {
    baseBranch: "main",
    baseRef: "main",
    body: BODY,
    comments: [WALKTHROUGH],
    existingComments: [],
    headRef: "feature",
    images: [],
    installedRulesRoot: paths.rules,
    repoDir: paths.repo,
    repository: "acme/widgets",
    title: TITLE,
    ...over,
  };
}

/** The release `review-record` runs in a world: the real one over the world's pools, unless a test turned it off. */
function worldRelease({
  poolParent,
  world,
}: {
  poolParent: string;
  world: () => Pick<DescriptionReviewWorld, "releaseOnRecord">;
}): GithubPrDescriptionReviewDeps["releasePreparation"] {
  return ({ home, preparationId, session }) => {
    if (!world().releaseOnRecord) {
      const kept = { failures: [], freedBytes: 0, movedReasons: [], movedSinceReport: 1 };
      return ok({ ...kept, poolsRemoved: 0, preparationsRemoved: 0 });
    }
    const ledgerPath = stateHomePaths({ home }).homeReclaimLedgerJsonl;
    const nowIso = (): string => "2026-11-17T01:00:00.000Z";
    return releaseRecordedPreparation({ home, ledgerPath, nowIso, poolParent, preparationId, session });
  };
}

/** The verbs' deps inside a world, for one session: every read answered from the world's own state. */
function worldDeps({
  counter,
  fallbacks,
  paths,
  session,
  world,
}: {
  counter: { ids: number };
  fallbacks: readonly ClaudeFallbackReviewReceipt[];
  paths: WorldPaths;
  session: string;
  world: () => DescriptionReviewWorld;
}): GithubPrDescriptionReviewDeps {
  return {
    attachUploadStanding: () => world().attachUpload,
    // No world here takes a Codex attempt over a description, so the register is an empty one.
    attemptPort: memoryReviewAttemptPort(),
    cwd: paths.repo,
    env: { CLAUDE_CODE_SESSION_ID: session },
    installedRulesRoot: paths.rules,
    newId: () => {
      counter.ids += 1;
      return `id-${String(counter.ids)}`;
    },
    nowIso: () => "2026-11-17T01:00:00.000Z",
    out: ({ line }) => {
      world().printed.push(line);
    },
    readComments: ({ number }) => {
      world().commentsAskedFor.push(number);
      return Promise.resolve(ok({ comments: world().onThePr, pullRequestId: "PR_7" }));
    },
    readPass: ({ artifactId }) => Promise.resolve(ok(world().passes.get(artifactId))),
    releasePreparation: worldRelease({ poolParent: paths.poolParent, world }),
    scanFallback: () => Promise.resolve(ok(scanOf({ receipts: [...fallbacks] }))),
    writeDiagnostic: ({ line }) => {
      world().diagnostics.push(line);
    },
  };
}

/**
 * Build a fresh world: the seeded checkout and rules tree, an empty home, the body file and an outgoing-comments
 * file holding the one walkthrough comment.
 *
 * @returns the world, which the caller removes with `cleanUp`
 */
export function descriptionReviewWorld(): DescriptionReviewWorld {
  const paths = seedWorld();
  const { home, repo } = paths;
  const counter = { ids: 0 };
  const fallbacks: ClaudeFallbackReviewReceipt[] = [];
  const world: DescriptionReviewWorld = {
    attachUpload: PERMITTED_ATTACH_UPLOAD,
    bodyFile: paths.bodyFile,
    cleanUp: () => {
      rmSync(paths.root, { force: true, recursive: true });
    },
    codexPass: (packet) => {
      world.passes.set(packet.artifactId, codexPassRecord(packet));
    },
    commentsAskedFor: [],
    commentsFile: paths.commentsFile,
    depsFor: ({ session }) => worldDeps({ counter, fallbacks, paths, session, world: () => world }),
    described: (over = {}) => describedIn({ over, paths }),
    diagnostics: [],
    fallbackReview: (packet) => {
      fallbacks.push(fallbackReceiptOver(packet));
    },
    home,
    onThePr: [],
    poolParent: paths.poolParent,
    passes: new Map(),
    releaseOnRecord: true,
    prepare: async ({ branch = "feature", number }: { number?: number; branch?: string } = {}) => {
      const rest = prepareArgv({ branch, number, paths });
      const exit = await runGithubPrReviewPrepare({ deps: world.depsFor({ session: "writer" }), rest });
      const repoRoot = join(preparationsDirectory({ home }), `id-${String(counter.ids)}`, "repo");
      return { exit, preparation: unwrap(readPreparationAtRoot({ home, repoRoot }))!, repoRoot };
    },
    prepareArgs: ({ branch = "feature", number }: { number?: number; branch?: string } = {}) =>
      prepareArgv({ branch, number, paths }),
    printed: [],
    record: ({ reviewId, session }) =>
      runGithubPrReviewRecord({ deps: world.depsFor({ session }), rest: ["--review", reviewId, "--home", home] }),
    repo,
  };
  return world;
}
