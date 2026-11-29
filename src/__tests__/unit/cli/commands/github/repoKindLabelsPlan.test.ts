/**
 * The pure half of `github repo --define-kind-labels`: the `--kind-label` selection, the creates planned over the
 * repository's live labels, and the view the digest binds.
 */
import { describe, expect, it } from "vitest";

import {
  kindLabelText,
  parseKindLabelSelection,
  planRepoKindLabels,
  repoKindLabelsPlanView,
} from "../../../../../cli/commands/github/repoKindLabelsPlan.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { KIND_LABEL_DEFINITIONS } from "../../../../../outbound/github/kindLabels.js";
import { manifestWorld } from "../../../../githubRepoManifestWorld.js";

const ALL = KIND_LABEL_DEFINITIONS.map((definition) => definition.name);

describe("parseKindLabelSelection", () => {
  it("selects every kind label when --kind-label is not given", () => {
    expect(unwrap(parseKindLabelSelection({ value: undefined }))).toStrictEqual(ALL);
  });

  it("returns a trimmed subset in definition order, however it was typed", () => {
    expect(unwrap(parseKindLabelSelection({ value: " security , bug fix" }))).toStrictEqual(["bug fix", "security"]);
  });

  it("refuses a name that is not a kind label, a wrong-case one included, naming the kind labels", () => {
    expect(unwrapErr(parseKindLabelSelection({ value: "feature,Feature,ready" }))).toStrictEqual([
      `--kind-label "Feature" is not a kind label; the kind labels are ${ALL.join(", ")}`,
      `--kind-label "ready" is not a kind label; the kind labels are ${ALL.join(", ")}`,
    ]);
  });

  it("refuses an empty name and a repeated one", () => {
    expect(unwrapErr(parseKindLabelSelection({ value: "docs,,docs," }))).toStrictEqual([
      "--kind-label has an empty name: separate kind label names with single commas",
      '--kind-label names "docs" more than once',
    ]);
    expect(unwrapErr(parseKindLabelSelection({ value: "" }))).toStrictEqual([
      "--kind-label has an empty name: separate kind label names with single commas",
    ]);
  });
});

describe("planRepoKindLabels", () => {
  it("plans every selected definition when the repository holds none of their names", () => {
    const plan = planRepoKindLabels({ live: [], selected: ALL });
    expect(plan).toStrictEqual({ create: KIND_LABEL_DEFINITIONS, kept: [], requested: KIND_LABEL_DEFINITIONS });
  });

  it("plans only the selected subset", () => {
    const plan = planRepoKindLabels({ live: [], selected: ["feature"] });
    expect(plan.create.map((definition) => definition.name)).toStrictEqual(["feature"]);
    expect(plan.requested.map((definition) => definition.name)).toStrictEqual(["feature"]);
  });

  it("keeps a label holding a kind label's name, ignoring case, whatever its colour and description", () => {
    const held = { color: "ededed", description: null, name: "Feature" };
    const plan = planRepoKindLabels({ live: [held], selected: ["bug fix", "feature"] });
    expect(plan.create.map((definition) => definition.name)).toStrictEqual(["bug fix"]);
    expect(plan.kept).toStrictEqual([{ desired: KIND_LABEL_DEFINITIONS[1], live: held }]);
  });

  it("has nothing to create once every selected name is held", () => {
    const live = KIND_LABEL_DEFINITIONS.map((definition) => ({ ...definition }));
    expect(planRepoKindLabels({ live, selected: ALL }).create).toStrictEqual([]);
  });
});

describe("repoKindLabelsPlanView", () => {
  const { repository } = manifestWorld();

  it("binds the repository, the requested definitions, the kept labels and the creates", () => {
    const held = { color: "ededed", description: null, name: "docs" };
    const plan = planRepoKindLabels({ live: [held], selected: ["docs", "tests"] });
    expect(repoKindLabelsPlanView({ plan, repository, source: "acme/widget" })).toStrictEqual({
      action: "define-kind-labels",
      create: [KIND_LABEL_DEFINITIONS[3]],
      current: { fullName: "acme/widget", id: 101, kept: [held], visibility: "private" },
      requested: [KIND_LABEL_DEFINITIONS[3], KIND_LABEL_DEFINITIONS[4]],
      source: "acme/widget",
    });
  });

  it("leaves out a live label no selected kind label names, so it cannot move the digest", () => {
    const bare = planRepoKindLabels({ live: [], selected: ["docs"] });
    const other = planRepoKindLabels({
      live: [{ color: "000000", description: null, name: "ready" }],
      selected: ["docs"],
    });
    expect(repoKindLabelsPlanView({ plan: other, repository, source: "acme/widget" })).toStrictEqual(
      repoKindLabelsPlanView({ plan: bare, repository, source: "acme/widget" }),
    );
  });
});

describe("kindLabelText", () => {
  it("names a label's name, colour and description", () => {
    expect(kindLabelText({ definition: KIND_LABEL_DEFINITIONS[0] })).toBe('"bug fix" (#d73a4a, "A fix: change")');
    expect(kindLabelText({ definition: { color: "EDEDED", description: null, name: "Feature" } })).toBe(
      '"Feature" (#ededed, no description)',
    );
  });
});
