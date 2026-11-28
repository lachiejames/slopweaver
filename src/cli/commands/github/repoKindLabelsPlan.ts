/**
 * The pure half of `github repo --define-kind-labels`: which kind labels (`../../../outbound/github/kindLabels.ts`)
 * a `--kind-label` selection names, which of them the repository already defines, and the view the digest binds.
 *
 * CREATE-ONLY, and narrower than `--apply-manifest` on purpose. A label already holding a kind label's name,
 * compared without case as GitHub compares it, is kept exactly as it is whatever its colour or description: the
 * apply in `./kindLabelApply.ts` needs only the name to exist, and a label already there is somebody's. So nothing
 * here is a conflict, and nothing here recolours, renames or deletes.
 */

import { err, ok, type Result } from "#lib/result.js";
import {
  holdsLabel,
  KIND_LABEL_DEFINITIONS,
  type KindLabelDefinition,
  type KindLabelName,
} from "../../../outbound/github/kindLabels.js";
import type { RepoLabel, RepoManifestRepositoryState } from "../../../outbound/github/repoManifest.js";

/** Every kind label name, in definition order. */
const KIND_LABEL_NAMES: readonly KindLabelName[] = KIND_LABEL_DEFINITIONS.map((definition) => definition.name);

/** Whether a typed name is a kind label name, exactly as the definitions spell it. */
function isKindLabelName(name: string): name is KindLabelName {
  return KIND_LABEL_NAMES.some((kind) => kind === name);
}

/**
 * Read a `--kind-label` value into the kind labels it names, in definition order so two spellings of one selection
 * plan and digest the same. Absent selects every kind label.
 *
 * @param value the flag's value, or undefined when it was not given
 * @returns the selected names, or one line per item refused: empty, repeated, or not a kind label name
 */
export function parseKindLabelSelection({ value }: { value: string | undefined }): Result<readonly KindLabelName[]> {
  if (value === undefined) {
    return ok(KIND_LABEL_NAMES);
  }
  const items = value.split(",").map((item) => item.trim());
  const problems: string[] = [];
  if (items.some((item) => item.length === 0)) {
    problems.push("--kind-label has an empty name: separate kind label names with single commas");
  }
  const seen = new Set<string>();
  for (const item of items.filter((name) => name.length > 0)) {
    if (seen.has(item)) {
      problems.push(`--kind-label names "${item}" more than once`);
    } else if (!isKindLabelName(item)) {
      problems.push(`--kind-label "${item}" is not a kind label; the kind labels are ${KIND_LABEL_NAMES.join(", ")}`);
    }
    seen.add(item);
  }
  if (problems.length > 0) {
    return err(problems);
  }
  return ok(KIND_LABEL_NAMES.filter((name) => seen.has(name)));
}

/** What the definition write sends, and what it leaves alone. */
export interface RepoKindLabelsPlan {
  readonly requested: readonly KindLabelDefinition[];
  readonly create: readonly KindLabelDefinition[];
  /** Each selected kind label the repository already holds, and the live label holding its name. */
  readonly kept: readonly { readonly desired: KindLabelDefinition; readonly live: RepoLabel }[];
}

/**
 * Plan the creates: each selected kind label no live label holds the name of, ignoring case.
 *
 * @param live every label the repository defines
 * @param selected the kind label names to define, in definition order
 * @returns the definitions to create, and each selected label kept because its name is already held
 */
export function planRepoKindLabels({
  live,
  selected,
}: {
  live: readonly RepoLabel[];
  selected: readonly KindLabelName[];
}): RepoKindLabelsPlan {
  const requested = KIND_LABEL_DEFINITIONS.filter((definition) => selected.includes(definition.name));
  const create: KindLabelDefinition[] = [];
  const kept: { desired: KindLabelDefinition; live: RepoLabel }[] = [];
  for (const desired of requested) {
    const holder = live.find((label) => holdsLabel({ labels: [label.name], name: desired.name }));
    if (holder === undefined) {
      create.push(desired);
    } else {
      kept.push({ desired, live: holder });
    }
  }
  return { create, kept, requested };
}

/**
 * The fields the digest binds and a `--json` preview prints: the repository's identity and visibility, each
 * requested definition, the live label holding each kept name, and the creates. A live label no selected kind label
 * names is left out, so one created elsewhere changes nothing sent and leaves the digest as it was.
 *
 * @param source the address typed
 * @param repository the repository as the plan read it
 * @param plan the planned creates
 * @returns a plain, stably stringifiable view
 */
export function repoKindLabelsPlanView({
  source,
  repository,
  plan,
}: {
  source: string;
  repository: RepoManifestRepositoryState;
  plan: RepoKindLabelsPlan;
}): Readonly<Record<string, unknown>> {
  return {
    action: "define-kind-labels",
    create: plan.create,
    current: {
      fullName: repository.fullName,
      id: repository.id,
      kept: plan.kept.map((entry) => entry.live),
      visibility: repository.visibility,
    },
    requested: plan.requested,
    source,
  };
}

/**
 * One human line for a definition, as the preview and a stop name it.
 *
 * @param definition the kind label's definition
 * @returns its name, colour and description
 */
export function kindLabelText({ definition }: { definition: RepoLabel }): string {
  const description = definition.description === null ? "no description" : `"${definition.description}"`;
  return `"${definition.name}" (#${definition.color.toLowerCase()}, ${description})`;
}
