/**
 * The flags of the approval-gated `github repo` writes that act on a repository's lifecycle, settings, Actions and
 * labels — `--create [--public]`, `--set-public`, `--apply-manifest <path>`, `--enable-actions`, `--push-fresh-cut`
 * and `--define-kind-labels [--kind-label <name,...>]` — read apart from `./repoCore.ts` so the one parser stays one
 * screen. Pure: no credential, no network.
 */

import type { KindLabelName } from "../../../outbound/github/kindLabels.js";
import { parseKindLabelSelection } from "./repoKindLabelsPlan.js";

/** The approval-gated `github repo` writes `./repoApprovedWrite.ts` runs. */
export type GithubRepoApprovedKind =
  "create" | "set-public" | "apply-manifest" | "enable-actions" | "push-fresh-cut" | "define-kind-labels";

/** The boolean flags these writes add to the verb's flag spec. */
export const GITHUB_REPO_APPROVED_WRITE_FLAGS: readonly string[] = [
  "create",
  "public",
  "set-public",
  "enable-actions",
  "define-kind-labels",
];

/** The string flags these writes add to the verb's flag spec. */
export const GITHUB_REPO_APPROVED_WRITE_STRING_FLAGS: readonly string[] = [
  "apply-manifest",
  "push-fresh-cut",
  "kind-label",
];

/** Every write flag, in the order a usage problem names them. */
export const GITHUB_REPO_WRITE_FLAG_LIST =
  "--description, --rename-to, --transfer-to, --archive, --create, --set-public, --apply-manifest, --enable-actions, " +
  "--push-fresh-cut or --define-kind-labels";

/** A fresh-cut record id, as `fresh-cut produce` prints it: a lower-case UUID. */
const FRESH_CUT_RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One resolved create, visibility change, settings apply or Actions policy, previewed unless `approve` carries the digest. */
export interface GithubRepoApprovedArgs {
  readonly owner: string;
  readonly repo: string;
  readonly write: GithubRepoApprovedKind;
  /** Only a create reads it: true makes the new repository public, false (the default) private. */
  readonly public: boolean;
  /** Only a settings apply reads it: the apply artifact's path. */
  readonly manifestPath: string | undefined;
  /** Only a fresh-cut push reads it: the cut's record id. */
  readonly freshCutRecordId: string | undefined;
  /** Only a kind-label definition reads it: the kind labels selected, every one unless `--kind-label` narrows. */
  readonly kindLabels: readonly KindLabelName[] | undefined;
  readonly approve: string | undefined;
  readonly json: boolean;
  readonly home: string | undefined;
}

/**
 * Read every approved write the flags name, refusing `--public` anywhere but on a create.
 *
 * @param values the parsed flag values
 * @param errors the list a problem is appended to
 * @returns every approved write named, so the caller can refuse more than one write
 */
export function approvedWritesOf({
  values,
  errors,
}: {
  values: Readonly<Record<string, string | boolean | undefined>>;
  errors: string[];
}): GithubRepoApprovedKind[] {
  const writes: GithubRepoApprovedKind[] = [];
  if (values["create"] === true) {
    writes.push("create");
  }
  if (values["set-public"] === true) {
    writes.push("set-public");
  }
  const manifestPath = values["apply-manifest"];
  if (typeof manifestPath === "string") {
    if (manifestPath.trim() === "") {
      errors.push("--apply-manifest takes the apply artifact's path");
    } else {
      writes.push("apply-manifest");
    }
  }
  if (values["enable-actions"] === true) {
    writes.push("enable-actions");
  }
  if (freshCutPushNamed({ errors, values })) {
    writes.push("push-fresh-cut");
  }
  if (values["define-kind-labels"] === true) {
    writes.push("define-kind-labels");
  }
  if (values["public"] === true && values["create"] !== true) {
    errors.push("--public only qualifies --create; --set-public makes an existing repository public");
  }
  return writes;
}

/**
 * The kind labels a `--define-kind-labels` invocation selects, refusing `--kind-label` without it and any name in
 * it that is not a kind label.
 *
 * @param values the parsed flag values
 * @param errors the list a problem is appended to
 * @returns the selected names for a kind-label definition, or undefined for every other write and on a refusal
 */
export function kindLabelSelectionOf({
  values,
  errors,
}: {
  values: Readonly<Record<string, string | boolean | undefined>>;
  errors: string[];
}): readonly KindLabelName[] | undefined {
  const selection = values["kind-label"];
  const named = typeof selection === "string" ? selection : undefined;
  if (values["define-kind-labels"] !== true) {
    if (named !== undefined) {
      errors.push("--kind-label only qualifies --define-kind-labels");
    }
    return undefined;
  }
  const parsed = parseKindLabelSelection({ value: named });
  if (parsed.isErr()) {
    errors.push(...parsed.error);
    return undefined;
  }
  return parsed.value;
}

/**
 * Whether `--push-fresh-cut` names a write, appending the refusal when its value is not a record id.
 *
 * @param values the parsed flag values
 * @param errors the list a malformed record id is appended to
 * @returns true when the flag carries a well-formed record id
 */
function freshCutPushNamed({
  values,
  errors,
}: {
  values: Readonly<Record<string, string | boolean | undefined>>;
  errors: string[];
}): boolean {
  const recordId = values["push-fresh-cut"];
  if (typeof recordId !== "string") {
    return false;
  }
  if (!FRESH_CUT_RECORD_ID.test(recordId)) {
    errors.push("--push-fresh-cut takes the cut's record id, the UUID fresh-cut produce printed");
    return false;
  }
  return true;
}
