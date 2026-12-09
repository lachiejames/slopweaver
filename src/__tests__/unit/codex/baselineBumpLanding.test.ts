/**
 * The landing half of a ratchet bump, read on a real repository: what a landing measures, which records it
 * places, and where those records come from — the state home and nowhere else. A record the home holds, with its
 * exact Codex witness, clears the landing. The witness is read from the pass store the home selects, so a pass
 * another home sharing that store recorded counts: its CLEAN clears, its BROKEN or unreadable marker refuses, and
 * either only for this exact pull request, diff and property; the same declaration committed under `.baselines/bumps/` declares
 * nothing, and the landing refuses the file itself.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unwrap } from "#lib/result.js";
import { measureLanding } from "../../../codex/baselineBumpLanding.js";
import { readBaselineBumpWitness } from "../../../codex/baselineBumpWitnessRun.js";
import { bumpRecordPath, writeBumpRecord } from "../../../codex/bumpRecordStore.js";
import { commitDiffsNow } from "../../../codex/diffsNow.js";
import { commitTreeFingerprint, resolveRepoRoot } from "../../../codex/gitDiff.js";
import type { CodexPassPort } from "../../../codex/passPort.js";
import { passRecordText } from "../../../codex/passStorePort.js";
import type { CodexArtifactRecord } from "../../../codex/types.js";
import {
  type BumpManifest,
  type BumpRow,
  digestOf,
  witnessClaim,
  witnessPropertyId,
} from "../../../devLint/baselineBump.js";
import { BaselineComparisonErrors } from "../../../devLint/baselineComparison.js";
import { memoryCodexPassPort, memoryCodexPassStore, putPasses } from "../../codexPassFixture.js";
import { memorySupersessionPort } from "../../landingRegistersFixture.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../tempGitRepo.js";

const SIZE = ".baselines/file-size-baseline.json";
const ROW: BumpRow = { cause: "widening", entry: "offenders:tools/gen.ts", file: SIZE, from: null, to: 319 };

/**
 * A manifest declaring the one row against a base.
 *
 * @returns the manifest
 */
function manifestAgainst({ base }: { base: string }): BumpManifest {
  return { base, digest: digestOf({ base, rows: [ROW] }), loosenings: [ROW], reason: "r" };
}

/** Where the home keeps a record, relative to the home. */
const homePath = ({ manifest }: { manifest: BumpManifest }): string =>
  bumpRecordPath({ name: `${manifest.digest}.json` });

let root = "";
const made: string[] = [];
let base = "";
let raised = "";
let committed = "";
let addedOnly = "";
let manifest: BumpManifest;

/** A fresh empty directory, removed after the file. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "bump-landing-"));
  made.push(dir);
  return dir;
}

beforeAll(() => {
  root = scratch();
  const git = (...args: readonly string[]): string => gitInTemp({ args, cwd: root });
  const put = ({ path, text }: { path: string; text: string }): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = ({ message }: { message: string }): string => {
    git("add", ".");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const raise = (): void => {
    put({ path: SIZE, text: JSON.stringify({ exempt: [], offenders: [{ codeLines: 319, path: "tools/gen.ts" }] }) });
  };
  git("init", "--initial-branch=main", ".");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  git("remote", "add", "origin", "https://github.com/acme/widget.git");
  put({ path: SIZE, text: JSON.stringify({ exempt: [], offenders: [] }) });
  put({ path: "tools/gen.ts", text: "export {};\n" });
  base = commit({ message: "base" });
  raise();
  raised = commit({ message: "the rise, declared nowhere in the tree" });
  manifest = manifestAgainst({ base });
  put({ path: `.baselines/bumps/${manifest.digest}.json`, text: `${JSON.stringify(manifest, null, 2)}\n` });
  committed = commit({ message: "the rise, with a declaration committed beside it" });
  git("checkout", "-q", "--detach", base);
  put({ path: `.baselines/bumps/${"0".repeat(64)}.json`, text: "{}\n" });
  addedOnly = commit({ message: "no rise, only a file added under the bump directory" });
}, REAL_GIT_TIMEOUT_MS);

afterAll(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * A home holding the record, and a CLEAN r3 Codex review of its exact claim recorded against the raised head —
 * current there, with no uncommitted bytes, its base pinned to the pull request's base commit.
 *
 * @param repoRoot the checkout the witness says it ran in; a path that does not exist is a deleted worktree
 * @param originRepository the recorded origin binding, or `undefined` for a record written before it existed
 * @param stale whether the witness read an older tree AND a different diff, so neither freshness nor diff carry
 *   holds at the raised head
 * @returns the home
 */
async function homeWithWitnessedRecord({
  repoRoot,
  originRepository,
  stale,
}: {
  repoRoot: string;
  originRepository: string | undefined;
  stale: boolean;
}): Promise<{ home: string; passPort: CodexPassPort }> {
  const home = scratch();
  const passPort = memoryCodexPassPort();
  unwrap(writeBumpRecord({ home, manifest }));
  let treeAt = raised;
  let diffSha256 = currentDiff();
  if (stale) {
    treeAt = base;
    diffSha256 = "0".repeat(64);
  }
  await putPasses({
    home,
    port: passPort,
    records: [
      witnessRecord({
        artifactId: "witness-1",
        createdAtIso: "2026-11-02T01:00:00.000Z",
        diffSha256,
        originRepository,
        repoRoot,
        treeAt,
        verdict: "CLEAN",
      }),
    ],
  });
  return { home, passPort };
}

/**
 * An r3 Codex review of the record's exact claim against the raised head, with no uncommitted bytes and its base
 * pinned to the pull request's base commit.
 *
 * @param treeAt the commit whose tree the review read: the raised head when current, the base when stale
 * @param verdict what the review concluded
 * @returns the pass record
 */
function witnessRecord({
  artifactId,
  createdAtIso,
  diffSha256,
  originRepository,
  repoRoot,
  treeAt,
  verdict,
}: {
  artifactId: string;
  createdAtIso: string;
  diffSha256: string;
  originRepository: string | undefined;
  repoRoot: string;
  treeAt: string;
  verdict: "CLEAN" | "BROKEN";
}): CodexArtifactRecord {
  const atHead = unwrap(commitTreeFingerprint({ commit: treeAt, cwd: root }));
  const propertyId = witnessPropertyId({ digest: manifest.digest });
  return {
    artifactId,
    attempts: [],
    bound: { conclusionWindowMs: 150, totalMs: 1000, warnAfterMs: 850 },
    createdAtIso,
    observedElapsedMs: 10,
    ...(originRepository === undefined ? {} : { originRepository }),
    outcome: {
      answer: { counterexample: "", evidence: "read", propertyId, summary: "", verdict },
      kind: "answered",
      rawFinalResponse: "{}",
    },
    repoRoot,
    requestedApprovalPolicy: "never",
    requestedModel: "m",
    requestedNetworkAccess: true,
    requestedReasoningEffort: "medium",
    requestedSandboxMode: "workspace-write",
    requestedWebSearch: true,
    requestedWritableRoots: [],
    schemaVersion: 1,
    scope: {
      baseRef: base,
      baseSha: base,
      diffBytes: 100,
      diffSha256,
      headSha: raised,
      mode: "review",
      pass: "r3",
      property: { id: propertyId, statement: witnessClaim({ manifest }) },
    },
    tree: {
      branch: "feature",
      dirtyBytes: 0,
      fingerprint: atHead.digest,
      headSha: treeAt,
      treeSha: atHead.treeSha,
    },
  };
}

/** The diff a current witness reads: the raised head against the base. */
const currentDiff = (): string => commitDiffsNow({ baseRefs: [base], commit: raised, cwd: root }).get(base)!;

/** The pull request under judgement, on `feature` against the fixture's base. */
const headOf = ({ headSha }: { headSha: string }) => ({
  baseSha: base,
  branch: "feature",
  headSha,
  repository: "acme/widget",
});

describe(
  "readBaselineBumpWitness reads the home's records and the pass store it selects",
  { timeout: REAL_GIT_TIMEOUT_MS },
  () => {
    it("clears a rise the home's record declares and its exact Codex witness judged CLEAN", async () => {
      const { home, passPort } = await homeWithWitnessedRecord({
        originRepository: undefined,
        repoRoot: unwrap(resolveRepoRoot({ cwd: root })),
        stale: false,
      });
      const verdict = await readBaselineBumpWitness({
        cwd: root,
        head: headOf({ headSha: raised }),
        home,
        passPort,
        supersessions: memorySupersessionPort(),
      });

      expect(verdict).toEqual({ kind: "clear", setAside: [] });
    });

    it("counts a pass another home sharing the store recorded: its CLEAN clears, its BROKEN or marker refuses", async () => {
      const repoRoot = unwrap(resolveRepoRoot({ cwd: root }));
      const witness = ({ artifactId, at, verdict }: { artifactId: string; at: string; verdict: "CLEAN" | "BROKEN" }) =>
        witnessRecord({
          artifactId,
          createdAtIso: at,
          diffSha256: currentDiff(),
          originRepository: undefined,
          repoRoot,
          treeAt: raised,
          verdict,
        });
      /* Home A holds the record; home B holds none; both select ONE store, each through its own port. */
      const sharedWorld = () => {
        const homeA = scratch();
        unwrap(writeBumpRecord({ home: homeA, manifest }));
        const store = memoryCodexPassStore();
        return {
          homeA,
          homeB: scratch(),
          portA: memoryCodexPassPort({ store }),
          portB: memoryCodexPassPort({ store }),
          store,
        };
      };
      const judgedFromA = ({ homeA, portA }: { homeA: string; portA: CodexPassPort }) =>
        readBaselineBumpWitness({
          cwd: root,
          head: headOf({ headSha: raised }),
          home: homeA,
          passPort: portA,
          supersessions: memorySupersessionPort(),
        });

      const cleanFromB = sharedWorld();
      await putPasses({
        home: cleanFromB.homeB,
        port: cleanFromB.portB,
        records: [witness({ artifactId: "witness-b", at: "2026-11-02T01:00:00.000Z", verdict: "CLEAN" })],
      });

      const brokenFromB = sharedWorld();
      await putPasses({
        home: brokenFromB.homeA,
        port: brokenFromB.portA,
        records: [witness({ artifactId: "witness-a", at: "2026-11-02T01:00:00.000Z", verdict: "CLEAN" })],
      });
      await putPasses({
        home: brokenFromB.homeB,
        port: brokenFromB.portB,
        records: [witness({ artifactId: "witness-b", at: "2026-11-02T02:00:00.000Z", verdict: "BROKEN" })],
      });

      const markerFromB = sharedWorld();
      await putPasses({
        home: markerFromB.homeA,
        port: markerFromB.portA,
        records: [witness({ artifactId: "witness-a", at: "2026-11-02T01:00:00.000Z", verdict: "CLEAN" })],
      });
      const markerBytes = Buffer.from(
        passRecordText({
          record: witness({ artifactId: "marker-b", at: "2026-11-02T02:00:00.000Z", verdict: "CLEAN" }),
        }),
        "utf8",
      );
      markerFromB.store.rows.set("marker-b", {
        artifactBytes: Buffer.from("# published\n", "utf8"),
        id: "marker-b",
        recordBytes: markerBytes,
        unprojectable: true,
      });

      expect(await judgedFromA(cleanFromB)).toEqual({ kind: "clear", setAside: [] });
      expect(await judgedFromA(brokenFromB)).toMatchObject({
        details: [
          expect.any(String),
          expect.stringContaining("(review witness-b is CURRENT and BROKEN under this manifest's property id;"),
          expect.any(String),
        ],
        kind: "refused",
      });
      expect(await judgedFromA(markerFromB)).toEqual({
        details: ["1 pass record(s) could not be parsed, so a witness or a BROKEN review may be missing"],
        kind: "refused",
      });
    });

    it("clears on a witness from a DELETED worktree only when its origin binding is this repository", async () => {
      const gone = join(scratch(), "deleted-worktree");
      const kinds: string[] = [];
      for (const originRepository of ["acme/widget", undefined, "fork/widget"]) {
        const { home, passPort } = await homeWithWitnessedRecord({ originRepository, repoRoot: gone, stale: false });
        const verdict = await readBaselineBumpWitness({
          cwd: root,
          head: headOf({ headSha: raised }),
          home,
          passPort,
          supersessions: memorySupersessionPort(),
        });
        kinds.push(verdict.kind);
      }

      expect(kinds).toEqual(["clear", "refused", "refused"]);
    });

    it("refuses a STALE witness from a deleted worktree exactly as from a standing one: re-proof never freshens", async () => {
      const kinds: string[] = [];
      for (const repoRoot of [unwrap(resolveRepoRoot({ cwd: root })), join(scratch(), "deleted-worktree")]) {
        const { home, passPort } = await homeWithWitnessedRecord({
          originRepository: "acme/widget",
          repoRoot,
          stale: true,
        });
        const verdict = await readBaselineBumpWitness({
          cwd: root,
          head: headOf({ headSha: raised }),
          home,
          passPort,
          supersessions: memorySupersessionPort(),
        });
        kinds.push(verdict.kind);
      }

      expect(kinds).toEqual(["refused", "refused"]);
    });

    it("names the home's record when no witness judged it, so the record is what the landing read", async () => {
      const home = scratch();
      unwrap(writeBumpRecord({ home, manifest }));

      const verdict = await readBaselineBumpWitness({
        cwd: root,
        head: headOf({ headSha: raised }),
        home,
        passPort: memoryCodexPassPort(),
        supersessions: memorySupersessionPort(),
      });

      expect(verdict).toMatchObject({
        details: [
          `the store bump records do not cover what this pull request loosens against ${base.slice(0, 12)}:`,
          `  ${SIZE} offenders:tools/gen.ts: null -> 319 (no applicable store bump record declaring it has a ` +
            "qualifying Codex witness)",
          expect.stringContaining(`${homePath({ manifest })} has no Codex witness`),
        ],
        kind: "refused",
      });
    });

    it("refuses a declaration the change commits under .baselines/bumps/, even with the home empty", async () => {
      const verdict = await readBaselineBumpWitness({
        cwd: root,
        head: headOf({ headSha: committed }),
        home: scratch(),
        passPort: memoryCodexPassPort(),
        supersessions: memorySupersessionPort(),
      });

      expect(verdict).toEqual({
        details: [
          "the baselines could not be compared against the base: " +
            BaselineComparisonErrors.bumpDirectoryWrite({
              path: `.baselines/bumps/${manifest.digest}.json`,
              write: { kind: "added" },
            }).message,
        ],
        kind: "refused",
      });
    });

    it("refuses a change that loosens nothing but adds a file under .baselines/bumps/, before any quiet clear", async () => {
      const verdict = await readBaselineBumpWitness({
        cwd: root,
        head: headOf({ headSha: addedOnly }),
        home: scratch(),
        passPort: memoryCodexPassPort(),
        supersessions: memorySupersessionPort(),
      });

      expect(verdict).toEqual({
        details: [
          "the baselines could not be compared against the base: " +
            BaselineComparisonErrors.bumpDirectoryWrite({
              path: `.baselines/bumps/${"0".repeat(64)}.json`,
              write: { kind: "added" },
            }).message,
        ],
        kind: "refused",
      });
    });
  },
);

describe("measureLanding", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("measures the merge landing would produce, with what it loosens against the base", () => {
    const measured = measureLanding({
      baseSha: base,
      candidates: { ownRoot: root, roots: [root] },
      head: headOf({ headSha: raised }),
    });

    expect(measured).toMatchObject({ kind: "measured", root });
    expect(measured).toMatchObject({
      comparison: { loosened: [{ entry: ROW.entry, file: SIZE, from: null, to: 319 }] },
    });
  });

  it("refuses when no checkout considered holds both commits", () => {
    expect(
      measureLanding({
        baseSha: base,
        candidates: { ownRoot: undefined, roots: [] },
        head: headOf({ headSha: raised }),
      }),
    ).toMatchObject({
      details: [expect.stringContaining(`checkout holding base ${base} and head ${raised}`)],
      kind: "refused",
    });
  });
});
