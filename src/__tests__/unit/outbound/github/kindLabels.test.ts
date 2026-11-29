/**
 * The kind labels a conventional-commit title derives, and the ones a pull request is missing.
 */
import { describe, expect, it } from "vitest";

import {
  holdsLabel,
  KIND_LABEL_DEFINITIONS,
  kindLabelsForTitle,
  missingKindLabels,
} from "../../../../outbound/github/kindLabels.js";

describe("kindLabelsForTitle", () => {
  it("maps each type to its one label", () => {
    const titles = [
      "fix: x",
      "feat: x",
      "refactor: x",
      "perf: x",
      "test: x",
      "docs: x",
      "build: x",
      "chore: x",
      "ci: x",
      "dx: x",
      "style: x",
      "revert: x",
    ];
    expect(titles.map((title) => kindLabelsForTitle({ title }))).toStrictEqual([
      ["bug fix"],
      ["feature"],
      ["refactor"],
      ["refactor"],
      ["tests"],
      ["docs"],
      ["maintenance"],
      ["maintenance"],
      ["maintenance"],
      ["maintenance"],
      ["maintenance"],
      ["maintenance"],
    ]);
  });

  it("reads a scope and a breaking bang without changing the type's label", () => {
    expect(kindLabelsForTitle({ title: "fix(export)!: keep the last row" })).toStrictEqual(["bug fix"]);
  });

  it("makes a maintenance change under a deps scope a dependency change", () => {
    expect(kindLabelsForTitle({ title: "chore(deps): update typescript" })).toStrictEqual(["dependencies"]);
    expect(kindLabelsForTitle({ title: "build(dependencies): bump node" })).toStrictEqual(["dependencies"]);
  });

  it("keeps a non-maintenance type's label under a deps scope", () => {
    expect(kindLabelsForTitle({ title: "fix(deps): pin a broken release" })).toStrictEqual(["bug fix"]);
  });

  it("adds security beside the type's label, reading every scope in a list", () => {
    expect(kindLabelsForTitle({ title: "fix(security): close the open port" })).toStrictEqual(["bug fix", "security"]);
    expect(kindLabelsForTitle({ title: "chore(deps, Security): bump a vulnerable package" })).toStrictEqual([
      "dependencies",
      "security",
    ]);
  });

  it("derives nothing for a title with no recognised type", () => {
    expect(kindLabelsForTitle({ title: "Update the readme" })).toStrictEqual([]);
    expect(kindLabelsForTitle({ title: "wip: something" })).toStrictEqual([]);
    expect(kindLabelsForTitle({ title: "" })).toStrictEqual([]);
  });
});

describe("missingKindLabels", () => {
  it("names each derived label the pull request lacks, in derivation order", () => {
    expect(missingKindLabels({ labels: ["bug fix"], title: "fix(security): close the open port" })).toStrictEqual([
      "security",
    ]);
  });

  it("is empty once every derived label is carried, whatever else is", () => {
    expect(missingKindLabels({ labels: ["feature", "needs-review"], title: "feat: x" })).toStrictEqual([]);
  });

  it("counts a carried name differing only in case as carried", () => {
    expect(missingKindLabels({ labels: ["Feature"], title: "feat: x" })).toStrictEqual([]);
  });
});

describe("holdsLabel", () => {
  it("matches a name without regard to case", () => {
    expect(holdsLabel({ labels: ["Bug Fix"], name: "bug fix" })).toBe(true);
  });

  it("does not match a different name", () => {
    expect(holdsLabel({ labels: ["bug", "fix"], name: "bug fix" })).toBe(false);
    expect(holdsLabel({ labels: [], name: "bug fix" })).toBe(false);
  });
});

describe("KIND_LABEL_DEFINITIONS", () => {
  it("defines exactly the eight kind labels, each with a colour and a description", () => {
    expect(KIND_LABEL_DEFINITIONS).toStrictEqual([
      { color: "d73a4a", description: "A fix: change", name: "bug fix" },
      { color: "a2eeef", description: "A feat: change", name: "feature" },
      { color: "c5def5", description: "A refactor: or perf: change", name: "refactor" },
      { color: "bfd4f2", description: "A test: change", name: "tests" },
      { color: "0075ca", description: "A docs: change", name: "docs" },
      { color: "0366d6", description: "A change scoped deps or dependencies", name: "dependencies" },
      { color: "ededed", description: "A build, chore, ci, dx, style or revert change", name: "maintenance" },
      { color: "b60205", description: "A change scoped security", name: "security" },
    ]);
  });

  it("defines every label a title can derive", () => {
    const titles = [
      "fix: x",
      "feat: x",
      "refactor: x",
      "test: x",
      "docs: x",
      "chore(deps): x",
      "chore: x",
      "fix(security): x",
    ];
    const derived = new Set(titles.flatMap((title) => kindLabelsForTitle({ title })));
    expect([...derived].toSorted()).toStrictEqual(
      KIND_LABEL_DEFINITIONS.map((definition) => definition.name).toSorted(),
    );
  });
});
