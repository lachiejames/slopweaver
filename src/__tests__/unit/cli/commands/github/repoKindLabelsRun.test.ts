/**
 * `github repo --define-kind-labels` end to end over the in-memory repository fake: the preview, the approved
 * creates and their read-backs, and every way a run stops without sending what it should not.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { DoorLedgerPort } from "../../../../../admit/doorLedgerPort.js";
import { planRepoKindLabelsWrite } from "../../../../../cli/commands/github/repoKindLabelsRun.js";
import { runGithubRepo } from "../../../../../cli/commands/github/repoRun.js";
import { unwrap } from "../../../../../lib/result.js";
import { KIND_LABEL_DEFINITIONS } from "../../../../../outbound/github/kindLabels.js";
import { memoryDoorLedger } from "../../../../doorLedgerFixture.js";
import { manifestFake } from "../../../../githubRepoManifestFake.js";
import { type ManifestWorld, manifestWorld } from "../../../../githubRepoManifestWorld.js";
import { approvedRepoDeps } from "../../../../githubRepoWriteFakes.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

const REST = ["--repo", "acme/widget", "--define-kind-labels"];

/** Every create the fake records for the whole kind-label set, in definition order. */
const ALL_CREATES = KIND_LABEL_DEFINITIONS.map((definition) => `label-create:${definition.name}`);

/** Run one `github repo` invocation over a repository world. */
async function run({
  rest = REST,
  world,
  door = memoryDoorLedger().port,
}: {
  rest?: readonly string[];
  world: ManifestWorld;
  door?: DoorLedgerPort;
}): Promise<{ code: number; out: string[]; diagnostic: string[] }> {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-kind-labels-"));
  homes.push(home);
  const out: string[] = [];
  const diagnostic: string[] = [];
  const deps = approvedRepoDeps({ diagnostic, door, home, manifest: world, out });
  const code = await runGithubRepo({ deps, rest });
  return { code, diagnostic, out };
}

/** The digest a `--json` preview of `rest` prints. */
async function previewDigest({
  world,
  rest = REST,
}: {
  world: ManifestWorld;
  rest?: readonly string[];
}): Promise<string> {
  const preview = await run({ rest: [...rest, "--json"], world });
  return (JSON.parse(preview.out[0]!) as { digest: string }).digest;
}

/** Preview, then send on that preview's digest. */
async function approveOnce({
  world,
  rest = REST,
  door,
}: {
  world: ManifestWorld;
  rest?: readonly string[];
  door?: DoorLedgerPort;
}): Promise<{ code: number; out: string[]; diagnostic: string[] }> {
  const approve = await previewDigest({ rest, world });
  world.reads.length = 0;
  return run({ rest: [...rest, "--approve", approve], world, ...(door === undefined ? {} : { door }) });
}

describe("github repo --define-kind-labels preview", () => {
  it("names each label it would create with its colour and description, and sends nothing", async () => {
    const world = manifestWorld();
    const result = await run({ rest: [...REST, "--kind-label", "bug fix,feature"], world });

    expect(result.code).toBe(0);
    expect(world.sent).toStrictEqual([]);
    expect(world.reads).toStrictEqual(["repository", "labels", "repository"]);
    expect(result.out[0]).toBe(
      'preview: define the kind labels on acme/widget (id 101): create "bug fix" (#d73a4a, "A fix: change"), ' +
        '"feature" (#a2eeef, "A feat: change")',
    );
    expect(result.out[2]).toMatch(
      /^ {2}apply: {2}slopweaver github repo --repo acme\/widget --define-kind-labels --kind-label "bug fix,feature" --approve ghrepo-[0-9a-f]{16}$/,
    );
  });

  it("names a label already holding a kind label's name as kept, ignoring case", async () => {
    const world = manifestWorld({ labels: [{ color: "ededed", description: null, name: "Feature" }] });
    const result = await run({ rest: [...REST, "--kind-label", "feature,docs"], world });

    expect(result.out[0]).toBe(
      'preview: define the kind labels on acme/widget (id 101): create "docs" (#0075ca, "A docs: change"); ' +
        'keep as they are "Feature" (#ededed, no description)',
    );
  });

  it("reports a repository already holding every selected name as done, with no door record", async () => {
    const world = manifestWorld({ labels: KIND_LABEL_DEFINITIONS.map((definition) => ({ ...definition })) });
    const door = memoryDoorLedger();
    const result = await run({ door: door.port, world });

    expect(result.code).toBe(0);
    expect(world.sent).toStrictEqual([]);
    expect(door.records()).toStrictEqual([]);
    expect(result.out[0]).toMatch(
      /^already done: define the kind labels on acme\/widget \(id 101\): nothing to create; keep/,
    );
  });

  it("refuses when another repository is at the address by the second read, and sends nothing", async () => {
    const world = manifestWorld();
    world.afterRead = {
      change: ({ world: live }) => {
        live.repository = { ...live.repository, id: 202 };
      },
      read: "labels",
    };
    const result = await run({ world });

    expect(result.code).toBe(1);
    expect(world.sent).toStrictEqual([]);
    expect(result.out).toStrictEqual([]);
    expect(result.diagnostic.join("\n")).toContain(
      "acme/widget was repository id 101 when its labels were read and is id 202 now",
    );
  });

  it("refuses --kind-label without --define-kind-labels, and a name outside the kind labels, before any read", async () => {
    const world = manifestWorld();
    const stray = await run({ rest: ["--repo", "acme/widget", "--create", "--kind-label", "docs"], world });
    const outside = await run({ rest: [...REST, "--kind-label", "ready"], world });

    expect(stray.code).toBe(2);
    expect(stray.diagnostic[0]).toBe("--kind-label only qualifies --define-kind-labels");
    expect(outside.code).toBe(2);
    expect(outside.diagnostic[0]).toContain('--kind-label "ready" is not a kind label');
    expect(world.reads).toStrictEqual([]);
  });
});

describe("github repo --define-kind-labels apply", () => {
  it("creates every kind label in order on the preview's digest, each read back, through one door record", async () => {
    const world = manifestWorld();
    const door = memoryDoorLedger();
    const result = await approveOnce({ door: door.port, world });

    expect(result.code).toBe(0);
    expect(world.sent).toStrictEqual(ALL_CREATES);
    expect(world.labels.slice(1)).toStrictEqual([...KIND_LABEL_DEFINITIONS]);
    expect(result.out).toStrictEqual([
      `confirmed: created ${KIND_LABEL_DEFINITIONS.map((definition) => definition.name).join(", ")} on acme/widget`,
    ]);
    expect(door.records().length).toBe(1);
    expect(door.records()[0]!["action"]).toBe("verb:github.repo define-kind-labels");
  });

  it("creates only the narrowed selection, and keeps a held name as it is", async () => {
    const held = { color: "ededed", description: null, name: "Docs" };
    const world = manifestWorld({ labels: [held] });
    const result = await approveOnce({ rest: [...REST, "--kind-label", "docs,tests"], world });

    expect(result.code).toBe(0);
    expect(world.sent).toStrictEqual(["label-create:tests"]);
    expect(world.labels).toStrictEqual([held, KIND_LABEL_DEFINITIONS[3]]);
    expect(result.out).toStrictEqual(["confirmed: created tests on acme/widget; already held, kept as they are: Docs"]);
  });

  it("sends nothing when a label appeared after the preview, since the digest no longer matches", async () => {
    const world = manifestWorld();
    const approve = await previewDigest({ world });
    world.labels.push({ color: "ededed", description: null, name: "feature" });
    const result = await run({ rest: [...REST, "--approve", approve], world });

    expect(result.code).toBe(1);
    expect(world.sent).toStrictEqual([]);
  });

  it("counts a create GitHub errored on but made, once its read-back shows it exactly as sent", async () => {
    const world = manifestWorld({ appliedButErrored: "label-create:bug fix" });
    const result = await approveOnce({ rest: [...REST, "--kind-label", "bug fix,feature"], world });

    expect(result.code).toBe(0);
    expect(world.sent).toStrictEqual(["label-create:bug fix", "label-create:feature"]);
  });

  it("stops at a create that did not land, names what landed and what was not attempted, and sends no more", async () => {
    const world = manifestWorld({ ignored: "label-create:feature" });
    const result = await approveOnce({ rest: [...REST, "--kind-label", "bug fix,feature,docs"], world });

    expect(result.code).toBe(1);
    expect(world.sent).toStrictEqual(["label-create:bug fix", "label-create:feature"]);
    expect(result.diagnostic.join("\n")).toContain(
      'defining the kind labels on acme/widget stopped at "feature" (confirmed: bug fix; not attempted: docs). ' +
        "Nothing is rolled back",
    );
  });

  it("sends nothing more once another repository is at the address mid-run", async () => {
    const world = manifestWorld();
    world.afterSend = {
      change: ({ world: live }) => {
        live.repository = { ...live.repository, id: 202 };
      },
      step: "label-create:bug fix",
    };
    const result = await approveOnce({ rest: [...REST, "--kind-label", "bug fix,feature"], world });

    expect(result.code).toBe(1);
    expect(world.sent).toStrictEqual(["label-create:bug fix"]);
    expect(result.diagnostic.join("\n")).toContain("is now repository id 202, not the planned 101");
  });
});

describe("planRepoKindLabelsWrite", () => {
  it("plans the narrowed creates with a preview command that repeats the selection, and sends nothing", async () => {
    const world = manifestWorld();
    const planned = unwrap(
      await planRepoKindLabelsWrite({
        api: manifestFake({ world }),
        owner: "acme",
        repo: "widget",
        selected: ["feature", "docs"],
      }),
    );

    expect(planned.kind).toBe("define-kind-labels");
    expect(planned.alreadyDone).toBe(false);
    expect(planned.previewCommand).toBe(
      'slopweaver github repo --repo acme/widget --define-kind-labels --kind-label "feature,docs"',
    );
    expect(world.reads).toStrictEqual(["repository", "labels", "repository"]);
    expect(world.sent).toStrictEqual([]);
  });
});
