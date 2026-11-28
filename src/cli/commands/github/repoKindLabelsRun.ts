/**
 * `github repo --define-kind-labels`: read a repository and the labels it defines, plan which kind labels to create
 * (`./repoKindLabelsPlan.ts`), and build the write the shared shell (`./repoApprovedWrite.ts`) previews or sends.
 *
 * The send creates one label at a time, each confirmed by reading that label back on the same repository before the
 * next is sent. Nothing is rolled back, exactly as `./repoManifestApply.ts` does not: deleting a label that landed
 * would be a second write nobody approved. A create whose send errors is read back once, since GitHub may have made
 * it anyway, and counts only when that read shows it exactly as asked.
 *
 * The residue, stated: GitHub's label list, create and read are addressed by owner and name and take no repository
 * id, so the identity reads around them are not atomic with them. A swap still in place at the next identity read
 * stops the run there. One swapped in and back between two identity reads is not seen at all, and every label sent
 * inside it lands on, and is read back from, the other repository.
 */

import { formatIngestError, type IngestError } from "../../../lib/ingestError.js";
import { err, ok, type Result } from "../../../lib/result.js";
import {
  KIND_LABEL_DEFINITIONS,
  type KindLabelDefinition,
  type KindLabelName,
} from "../../../outbound/github/kindLabels.js";
import type { GithubRepoManifestApi } from "../../../outbound/github/repoManifest.js";
import { GithubVerbErrors, type GithubVerbResult } from "./errors.js";
import { type ApprovedRepoWrite, type ApprovedWriteOutcome, upstreamRefusedOf } from "./repoApprovedWrite.js";
import { repositoryDrift } from "./repoIdentity.js";
import {
  kindLabelText,
  planRepoKindLabels,
  type RepoKindLabelsPlan,
  repoKindLabelsPlanView,
} from "./repoKindLabelsPlan.js";
import { labelMatches } from "./repoManifestPlan.js";

/** One repository address. */
interface Address {
  readonly owner: string;
  readonly repo: string;
}

/** Whether one create is confirmed, and when it is not, why, each in GitHub's or the read's own words. */
interface CreateConfirmation {
  readonly confirmed: boolean;
  readonly causes: readonly string[];
}

/** Send one create and confirm it landed exactly as asked, with the planned repository at the address on both sides. */
async function createAndConfirm({
  api,
  address,
  id,
  label,
}: {
  api: GithubRepoManifestApi;
  address: Address;
  id: number;
  label: KindLabelDefinition;
}): Promise<CreateConfirmation> {
  const before = await repositoryDrift({ address, api, id, publicOnly: false });
  if (before.length > 0) {
    return { causes: before.map((cause) => `before send: ${cause}`), confirmed: false };
  }
  const sent = await api.createLabel({ ...address, label });
  const read = (await api.label({ ...address, name: label.name })).map(
    (live) => live !== undefined && labelMatches({ desired: label, live }),
  );
  const after = await repositoryDrift({ address, api, id, publicOnly: false });
  return judgeCreate({ after, read, sent });
}

/** Judge one create from its send, its read-back and the repository's drift after that read. */
function judgeCreate({
  sent,
  read,
  after,
}: {
  sent: Result<void, IngestError>;
  read: Result<boolean, IngestError>;
  after: readonly string[];
}): CreateConfirmation {
  const readMatched = read.isOk() && read.value;
  if (readMatched && after.length === 0) {
    return { causes: [], confirmed: true };
  }
  const causes: string[] = [];
  if (sent.isErr()) {
    causes.push(`send: ${formatIngestError({ error: sent.error })}`);
  }
  if (read.isErr()) {
    causes.push(`read-back: ${formatIngestError({ error: read.error })}`);
  }
  if (read.isOk() && !read.value) {
    causes.push("read-back: the label is absent, or not the colour and description sent");
  }
  causes.push(...after.map((cause) => `after read-back: ${cause}`));
  return { causes, confirmed: false };
}

/**
 * Create every planned label in order, confirming each before the next is sent, and stop at the first that is not
 * confirmed.
 *
 * @param api the repository-settings client, whose label create and read this uses
 * @param address the repository the labels are created on
 * @param fullName the repository's name as the plan read it, for the outcome and a stop
 * @param id the repository id the plan read, which the identity reads around every send and read-back must find
 * @param plan the planned creates, and the labels kept because their names are already held
 * @returns the confirmed outcome, or the stop naming what landed and what was not attempted
 */
async function applyRepoKindLabels({
  api,
  address,
  fullName,
  id,
  plan,
}: {
  api: GithubRepoManifestApi;
  address: Address;
  fullName: string;
  id: number;
  plan: RepoKindLabelsPlan;
}): Promise<GithubVerbResult<ApprovedWriteOutcome>> {
  const landed: string[] = [];
  for (const [index, label] of plan.create.entries()) {
    const { confirmed, causes } = await createAndConfirm({ address, api, id, label });
    if (!confirmed) {
      const notAttempted = plan.create.slice(index + 1).map((rest) => rest.name);
      return err(GithubVerbErrors.kindLabelsIncomplete({ causes, failed: label.name, fullName, landed, notAttempted }));
    }
    landed.push(label.name);
  }
  const kept = plan.kept.map((entry) => entry.live.name);
  const rest = kept.length === 0 ? "" : `; already held, kept as they are: ${kept.join(", ")}`;
  return ok({ fields: { created: landed, kept }, line: `created ${landed.join(", ")} on ${fullName}${rest}` });
}

/** The one human line naming what the write creates and what it keeps. */
function changeLine({ fullName, id, plan }: { fullName: string; id: number; plan: RepoKindLabelsPlan }): string {
  const creates = plan.create.map((definition) => kindLabelText({ definition }));
  const kept = plan.kept.map((entry) => kindLabelText({ definition: entry.live }));
  const createPart = creates.length === 0 ? "nothing to create" : `create ${creates.join(", ")}`;
  const keptPart = kept.length === 0 ? "" : `; keep as they are ${kept.join(", ")}`;
  return `define the kind labels on ${fullName} (id ${String(id)}): ${createPart}${keptPart}`;
}

/**
 * Read the repository and its labels, and build the previewed definition write, or the fact that refuses it.
 *
 * The repository is read on both sides of the label list, and a different id at the address the second time
 * refuses before anything is previewed. A repository swapped in and back between those two reads is not seen.
 *
 * @param api the repository-settings client
 * @param owner the owner login typed
 * @param repo the repository name typed
 * @param selected the kind label names to define, in definition order
 * @returns the write the shared shell previews or sends, or the refusal
 */
export async function planRepoKindLabelsWrite({
  api,
  owner,
  repo,
  selected,
}: {
  api: GithubRepoManifestApi;
  owner: string;
  repo: string;
  selected: readonly KindLabelName[];
}): Promise<GithubVerbResult<ApprovedRepoWrite>> {
  const address = { owner, repo };
  const where = `${owner}/${repo}`;
  const repository = await api.repository(address);
  if (repository.isErr()) {
    return err(upstreamRefusedOf({ error: repository.error, operation: `read ${where}` }));
  }
  const labels = await api.labels(address);
  if (labels.isErr()) {
    return err(upstreamRefusedOf({ error: labels.error, operation: `read ${where}'s labels` }));
  }
  const reread = await api.repository(address);
  if (reread.isErr()) {
    return err(upstreamRefusedOf({ error: reread.error, operation: `read ${where} again` }));
  }
  const { fullName, id } = repository.value;
  if (reread.value.id !== id) {
    return err(GithubVerbErrors.kindLabelsRepositoryMoved({ address: where, after: reread.value.id, before: id }));
  }
  const plan = planRepoKindLabels({ live: labels.value, selected });
  const narrowed = selected.length === KIND_LABEL_DEFINITIONS.length ? "" : ` --kind-label "${selected.join(",")}"`;
  return ok({
    alreadyDone: plan.create.length === 0,
    change: changeLine({ fullName, id, plan }),
    consequences: [],
    kind: "define-kind-labels",
    perform: () => applyRepoKindLabels({ address, api, fullName, id, plan }),
    previewCommand: `slopweaver github repo --repo ${where} --define-kind-labels${narrowed}`,
    view: repoKindLabelsPlanView({ plan, repository: repository.value, source: where }),
    waiting: [],
  });
}
