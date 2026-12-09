/**
 * One edit of a recipe definition row, planned in memory: the stored document in, the edited document and exactly the
 * fields that changed out, or the one reason it is refused. Pure — the verb that reads the row, prints the plan and
 * writes it by one compare-and-set is `../../cli/commands/automation/edit.ts`.
 *
 * ## Why a verb, and what it restores
 *
 * The definitions lived as files under the home, and any field could be changed by editing one: a row's `params`
 * (which `./investigateErrors.ts`'s refusals name), its `cadence`, `destination`, `onMissed`, `kind`, `effect`,
 * `names` and `workspace`, a channel approval, and a hold's release. The store (`./definitionPort.ts`) closed that
 * path, so this is every one of those edits as a verb, worked on the RAW document so a field this build does not know
 * is carried, never dropped, and re-validated WHOLE by the same parse the store's import and port run.
 *
 * ## What a generic edit may not touch, and where each goes instead
 *
 * A generic `--set`/`--unset` would otherwise be a way round the anchoring another verb demands, so:
 *
 * - `enabled` is `automation enable|disable`, which check the owner's words against their record;
 * - `channelApprovals` is `--approve-channel`, which takes the SAME anchor the retired file's approval carried —
 *   `{ runSlug }` for the owner's Queue answer or `{ dmChannel, ts }` for a message they sent — and `--revoke-channel`;
 * - a hold's `clearedBy` is `--clear-hold`, on that same anchor, and its `finding` is the store's own (a failure
 *   hold lifts when its finding settles, `./failureHold.ts`). A generic edit may place a hold, reword one or write
 *   its `placedBy`, which only ever holds a row: it may not lift one, nor drop one that stands;
 * - `recipeId` and `schemaVersion` are the row's identity and the build's, never an edit.
 *
 * The anchor is checked exactly as the reader checks it — each arm strict, each field carrying a non-whitespace
 * character — because that is the requirement a hand-written approval met. It is an ANCHOR, not an authentication
 * (`.claude/rules/cross-session-messages.md` § "Anchoring an authority"): a wrong one is visible, a missing one refuses.
 */
import { isDeepStrictEqual } from "node:util";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";
import { type DefinitionEditError, DefinitionEditErrors } from "./definitionEditErrors.js";
import { parseStoredDefinition } from "./definitionPort.js";

/** Where the owner's word can be read again: their answer to a Queue row, or a message they sent in their bot DM. */
export type EditAnchor = { readonly runSlug: string } | { readonly dmChannel: string; readonly ts: string };

/** One change an invocation asks for. */
export type DefinitionEdit =
  | { readonly kind: "set"; readonly path: readonly string[]; readonly value: unknown }
  | { readonly kind: "unset"; readonly path: readonly string[] }
  | { readonly kind: "approve-channel"; readonly channel: string; readonly anchor: EditAnchor }
  | { readonly kind: "revoke-channel"; readonly channel: string }
  | { readonly kind: "clear-hold"; readonly anchor: EditAnchor };

/** One field the edit moved, `undefined` on a side where the field is absent. */
export interface DefinitionFieldChange {
  readonly path: string;
  readonly before: unknown;
  readonly after: unknown;
}

/** The edited document, and exactly the fields it changed — empty when the edit asked for what the row already says. */
export interface DefinitionEditPlan {
  readonly document: Record<string, unknown>;
  readonly changes: readonly DefinitionFieldChange[];
}

/** Each top-level field a generic edit refuses, and the route that writes it. */
const PROTECTED_FIELDS: Readonly<Record<string, string>> = {
  channelApprovals:
    "`--approve-channel <channel>` records one on the anchor of the owner's word, and `--revoke-channel <channel>` drops one",
  enabled: "`slopweaver automation enable` or `disable` switches it, on the owner's words checked against their record",
  recipeId: "a row is keyed by its recipe id, so another id is another row",
  schemaVersion: "the schema version is the build's, never a row's",
};

/** A path segment that would reach an object's prototype rather than a field of it. */
const UNSAFE_SEGMENTS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** A dotted field path split into segments, or why it names no field. */
function pathOf({ spec, dotted }: { spec: string; dotted: string }): Result<readonly string[], DefinitionEditError> {
  const path = dotted.split(".");
  if (path.some((segment) => segment.length === 0 || UNSAFE_SEGMENTS.has(segment))) {
    return err(DefinitionEditErrors.specInvalid({ spec, why: "names no field: a path is dot-separated field names" }));
  }
  return ok(path);
}

/**
 * One `--set <path>=<json>`, parsed. The value is JSON, never a bare word, so `true` and `"true"` cannot be confused:
 * a string is quoted (`--set 'cadence="0 9 * * *"'`).
 *
 * @param spec the flag's value as typed
 * @returns the edit, or why the spec is not one
 */
export function parseSetSpec({ spec }: { spec: string }): Result<DefinitionEdit, DefinitionEditError> {
  const at = spec.indexOf("=");
  if (at <= 0) {
    return err(DefinitionEditErrors.specInvalid({ spec, why: "is not <field.path>=<json>" }));
  }
  const path = pathOf({ dotted: spec.slice(0, at), spec });
  if (path.isErr()) {
    return err(path.error);
  }
  try {
    return ok({
      kind: "set",
      path: path.value,
      value: safeJsonParse({ label: "automation edit --set", text: spec.slice(at + 1) }),
    });
  } catch {
    return err(
      DefinitionEditErrors.specInvalid({ spec, why: "carries a value that is not JSON — quote a string as JSON" }),
    );
  }
}

/**
 * One `--unset <path>`, parsed.
 *
 * @param spec the flag's value as typed
 * @returns the edit, or why the spec names no field
 */
export function parseUnsetSpec({ spec }: { spec: string }): Result<DefinitionEdit, DefinitionEditError> {
  return pathOf({ dotted: spec, spec }).map((path) => ({ kind: "unset", path }));
}

/** The object holding a path's last segment, created on the way for a `set`, or why the path cannot be walked. */
function parentOf({
  document,
  path,
  create,
}: {
  document: Record<string, unknown>;
  path: readonly string[];
  create: boolean;
}): Result<Record<string, unknown>, DefinitionEditError> {
  let container = document;
  for (const [index, segment] of path.slice(0, -1).entries()) {
    const at = path.slice(0, index + 1).join(".");
    if (!Object.hasOwn(container, segment) && create) {
      container[segment] = {};
    }
    const child = container[segment];
    if (!isRecord(child)) {
      const why =
        child === undefined ? "is not on the row, so there is nothing under it to unset" : "is not a JSON object";
      return err(DefinitionEditErrors.pathUnwritable({ path: at, why }));
    }
    container = child;
  }
  return ok(container);
}

/** Apply one `set` or `unset` to the document in place, refusing a protected field. */
function applyGeneric({
  document,
  edit,
}: {
  document: Record<string, unknown>;
  edit: Extract<DefinitionEdit, { kind: "set" | "unset" }>;
}): Result<void, DefinitionEditError> {
  const field = edit.path[0]!;
  const route = PROTECTED_FIELDS[field];
  if (route !== undefined) {
    return err(DefinitionEditErrors.fieldProtected({ field, route }));
  }
  const parent = parentOf({ create: edit.kind === "set", document, path: edit.path });
  if (parent.isErr()) {
    return err(parent.error);
  }
  const last = edit.path.at(-1)!;
  if (edit.kind === "set") {
    parent.value[last] = structuredClone(edit.value);
    return ok(undefined);
  }
  if (!Object.hasOwn(parent.value, last)) {
    return err(
      DefinitionEditErrors.pathUnwritable({
        path: edit.path.join("."),
        why: "is not on the row, so there is nothing to unset",
      }),
    );
  }
  delete parent.value[last];
  return ok(undefined);
}

/**
 * Refuse a generic edit that moved a hold's release or finding, or dropped a hold that stands.
 *
 * @param before the stored row's `hold`
 * @param after the edited row's `hold`
 * @returns nothing, or which field the edit may not move
 */
function holdUnmoved({ before, after }: { before: unknown; after: unknown }): Result<void, DefinitionEditError> {
  const prior = isRecord(before) ? before : undefined;
  if (prior?.["clearedBy"] === null && after === undefined) {
    return err(DefinitionEditErrors.holdGuarded({ field: "hold", why: "stands, and an edit may not drop it" }));
  }
  if (!isRecord(after)) {
    return ok(undefined);
  }
  if (!isDeepStrictEqual(after["clearedBy"], prior === undefined ? null : prior["clearedBy"])) {
    return err(DefinitionEditErrors.holdGuarded({ field: "hold.clearedBy", why: "would move" }));
  }
  if (!isDeepStrictEqual(after["finding"], prior === undefined ? undefined : prior["finding"])) {
    return err(DefinitionEditErrors.holdGuarded({ field: "hold.finding", why: "would move" }));
  }
  return ok(undefined);
}

/** The row's approvals as a list, absent read as none, or a refusal when the field is not a list at all. */
function approvalsOf({
  document,
  channel,
}: {
  document: Record<string, unknown>;
  channel: string;
}): Result<unknown[], DefinitionEditError> {
  const approvals = document["channelApprovals"];
  if (approvals === undefined) {
    return ok([]);
  }
  if (!Array.isArray(approvals)) {
    return err(DefinitionEditErrors.approvalRefused({ channel, why: "the row's `channelApprovals` is not a list" }));
  }
  const list: unknown[] = [...approvals];
  return ok(list);
}

/** Whether one stored approval names this channel. */
function approves({ approval, channel }: { approval: unknown; channel: string }): boolean {
  return isRecord(approval) && approval["channel"] === channel;
}

/** Apply one anchored or narrowing edit to the document in place. */
function applyDedicated({
  document,
  edit,
  recipeId,
  nowIso,
}: {
  document: Record<string, unknown>;
  edit: Exclude<DefinitionEdit, { kind: "set" | "unset" }>;
  recipeId: string;
  nowIso: string;
}): Result<void, DefinitionEditError> {
  if (edit.kind === "clear-hold") {
    const hold = document["hold"];
    if (!isRecord(hold)) {
      return err(DefinitionEditErrors.holdNotClearable({ recipeId, why: "carries no hold" }));
    }
    if (hold["clearedBy"] !== null) {
      return err(DefinitionEditErrors.holdNotClearable({ recipeId, why: "carries a hold that is already lifted" }));
    }
    hold["clearedBy"] = { atIso: nowIso, ...edit.anchor };
    return ok(undefined);
  }
  const { channel } = edit;
  const approvals = approvalsOf({ channel, document });
  if (approvals.isErr()) {
    return err(approvals.error);
  }
  const named = approvals.value.some((approval) => approves({ approval, channel }));
  if (edit.kind === "approve-channel") {
    if (named) {
      return err(DefinitionEditErrors.approvalRefused({ channel, why: "the row already carries an approval for it" }));
    }
    document["channelApprovals"] = [...approvals.value, { atIso: nowIso, channel, ...edit.anchor }];
    return ok(undefined);
  }
  if (!named) {
    return err(
      DefinitionEditErrors.pathUnwritable({ path: "channelApprovals", why: `carries no approval for ${channel}` }),
    );
  }
  const kept = approvals.value.filter((approval) => !approves({ approval, channel }));
  if (kept.length === 0) {
    // Absent is the DM-only case by construction (`./definition.ts`), so the last approval takes the field with it.
    delete document["channelApprovals"];
    return ok(undefined);
  }
  document["channelApprovals"] = kept;
  return ok(undefined);
}

/**
 * Every leaf where two JSON values differ, objects walked key by key and anything else compared whole.
 *
 * @param before the stored value
 * @param after the edited value
 * @param at the path walked so far
 * @returns one change per differing field, in key order
 */
export function changedFields({
  before,
  after,
  at = [],
}: {
  before: unknown;
  after: unknown;
  at?: readonly string[];
}): readonly DefinitionFieldChange[] {
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();
    return keys.flatMap((key) => changedFields({ after: after[key], at: [...at, key], before: before[key] }));
  }
  return isDeepStrictEqual(before, after) ? [] : [{ after, before, path: at.join(".") }];
}

/**
 * Apply one phase's edits to the document in place, in the order asked: the generic `set`/`unset` ones, or the
 * anchored and narrowing ones that run after the hold check.
 *
 * @param document the edited copy, changed in place
 * @param edits every change the invocation asked for
 * @param phase which of the two kinds this pass applies
 * @param nowIso the instant an approval or a release records
 * @param recipeId the row's key
 * @returns nothing once every edit of the phase applied, or the first refusal
 */
function applyEach({
  document,
  edits,
  phase,
  nowIso,
  recipeId,
}: {
  document: Record<string, unknown>;
  edits: readonly DefinitionEdit[];
  phase: "generic" | "dedicated";
  nowIso: string;
  recipeId: string;
}): Result<void, DefinitionEditError> {
  for (const edit of edits) {
    const isGeneric = edit.kind === "set" || edit.kind === "unset";
    if (isGeneric !== (phase === "generic")) {
      continue;
    }
    const applied = isGeneric ? applyGeneric({ document, edit }) : applyDedicated({ document, edit, nowIso, recipeId });
    if (applied.isErr()) {
      return err(applied.error);
    }
  }
  return ok(undefined);
}

/**
 * Plan one edit of one row: apply every generic edit, check none of them moved a hold, apply the anchored and narrowing
 * ones, then validate the WHOLE edited document with the store's own reader.
 *
 * @param recipeId the row's key, which the edited document must still name
 * @param document the row's document exactly as stored
 * @param edits every change the invocation asked for, in the order applied
 * @param nowIso the instant an approval or a release records as its `atIso`
 * @returns the edited document and the fields it changed, or the one reason the edit is refused
 */
export function planDefinitionEdit({
  recipeId,
  document,
  edits,
  nowIso,
}: {
  recipeId: string;
  document: unknown;
  edits: readonly DefinitionEdit[];
  nowIso: string;
}): Result<DefinitionEditPlan, DefinitionEditError> {
  if (!isRecord(document)) {
    return err(DefinitionEditErrors.rowNotObject({ recipeId }));
  }
  const next = structuredClone(document);
  const generic = applyEach({ document: next, edits, nowIso, phase: "generic", recipeId });
  if (generic.isErr()) {
    return err(generic.error);
  }
  const unmoved = holdUnmoved({ after: next["hold"], before: document["hold"] });
  if (unmoved.isErr()) {
    return err(unmoved.error);
  }
  const dedicated = applyEach({ document: next, edits, nowIso, phase: "dedicated", recipeId });
  if (dedicated.isErr()) {
    return err(dedicated.error);
  }
  const parsed = parseStoredDefinition({ document: next, recipeId });
  if (parsed.isErr()) {
    const issues = parsed.error.code === "MALFORMED_DEFINITION" ? parsed.error.issues : [parsed.error.message];
    return err(DefinitionEditErrors.definitionInvalid({ issues, recipeId }));
  }
  return ok({ changes: changedFields({ after: next, before: document }), document: next });
}
