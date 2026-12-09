/**
 * `automation edit`'s own argv tail, parsed into the row and the changes asked of it — pure, so the verb's flag
 * contract is tested without a home. Every caller mistake is refused here, before the store is opened: no recipe id,
 * no change, a `--set` that is not `<path>=<json>`, an anchor that is half of one or two of them, an anchored change
 * with no anchor, and an anchor with nothing to anchor.
 */
import { err, ok, type Result } from "#lib/result.js";
import {
  type DefinitionEdit,
  type EditAnchor,
  parseSetSpec,
  parseUnsetSpec,
} from "../../../live/automation/definitionEdit.js";
import { parseFlags, repeatedFlagValues } from "../../parseFlags.js";
import { type AutomationEditError, AutomationEditErrors } from "./editErrors.js";
import { RECIPE_EDIT_FLAG_SPEC } from "./editUsage.js";

/** The resolved invocation. */
export interface EditOptions {
  readonly recipeId: string;
  /** Every change asked for: each `--set` in argv order, then each `--unset`, then the one anchored or narrowing change. */
  readonly edits: readonly DefinitionEdit[];
  readonly dryRun: boolean;
  readonly home: string;
}

/** One value flag's string, or `undefined` when it was not given. */
function valueOf({ values, key }: { values: Readonly<Record<string, unknown>>; key: string }): string | undefined {
  const value = values[key];
  return typeof value === "string" ? value : undefined;
}

/** The one anchor the flags name, `undefined` for none, or why they name a half or two. */
function anchorOf({
  values,
}: {
  values: Readonly<Record<string, unknown>>;
}): Result<EditAnchor | undefined, AutomationEditError> {
  const runSlug = valueOf({ key: "run-slug", values });
  const dmChannel = valueOf({ key: "dm-channel", values });
  const ts = valueOf({ key: "ts", values });
  const messageNamed = dmChannel !== undefined || ts !== undefined;
  if (runSlug !== undefined && messageNamed) {
    return err(
      AutomationEditErrors.usage({ why: "names two anchors: --run-slug, or --dm-channel and --ts, never both" }),
    );
  }
  if (runSlug !== undefined) {
    return ok({ runSlug });
  }
  if (dmChannel !== undefined && ts !== undefined) {
    return ok({ dmChannel, ts });
  }
  if (messageNamed) {
    return err(AutomationEditErrors.usage({ why: "needs both --dm-channel and --ts to name one message" }));
  }
  return ok(undefined);
}

/** The anchored or narrowing change the flags ask for, or why they ask for more than one or leave one unanchored. */
function dedicatedEdit({
  values,
  anchor,
}: {
  values: Readonly<Record<string, unknown>>;
  anchor: EditAnchor | undefined;
}): Result<DefinitionEdit | undefined, AutomationEditError> {
  const approve = valueOf({ key: "approve-channel", values });
  const revoke = valueOf({ key: "revoke-channel", values });
  const clear = values["clear-hold"] === true;
  const asked = [approve !== undefined, revoke !== undefined, clear].filter(Boolean).length;
  if (asked > 1) {
    return err(
      AutomationEditErrors.usage({
        why: "takes one of --approve-channel, --revoke-channel and --clear-hold at a time",
      }),
    );
  }
  const anchored = approve !== undefined || clear;
  if (anchored && anchor === undefined) {
    return err(
      AutomationEditErrors.usage({
        why: "needs the anchor of the owner's word: --run-slug for their Queue answer, or --dm-channel and --ts for their message",
      }),
    );
  }
  if (!anchored && anchor !== undefined) {
    return err(
      AutomationEditErrors.usage({
        why: "was given an anchor and nothing to anchor: it goes with --approve-channel or --clear-hold",
      }),
    );
  }
  if (approve !== undefined) {
    return ok({ anchor: anchor!, channel: approve, kind: "approve-channel" });
  }
  if (clear) {
    return ok({ anchor: anchor!, kind: "clear-hold" });
  }
  return ok(revoke === undefined ? undefined : { channel: revoke, kind: "revoke-channel" });
}

/** Every `--set` and `--unset`, in argv order within each flag, or the first spec that is not one. */
function genericEdits({ rest }: { rest: readonly string[] }): Result<readonly DefinitionEdit[], AutomationEditError> {
  const parsed = [
    ...repeatedFlagValues({ name: "set", rest }).map((spec) => parseSetSpec({ spec })),
    ...repeatedFlagValues({ name: "unset", rest }).map((spec) => parseUnsetSpec({ spec })),
  ];
  const refused = parsed.flatMap((edit) => (edit.isErr() ? [edit.error] : []))[0];
  if (refused !== undefined) {
    return err(AutomationEditErrors.usage({ why: `--set/--unset: ${refused.message}` }));
  }
  return ok(parsed.flatMap((edit) => (edit.isOk() ? [edit.value] : [])));
}

/**
 * Parse this verb's own tail.
 *
 * @param rest the argv tail after `automation edit`
 * @param defaultHome the home to use when the caller named none
 * @returns the resolved options, or the reason the invocation was rejected
 */
export function parseEditArgs({
  rest,
  defaultHome,
}: {
  readonly rest: readonly string[];
  readonly defaultHome: string;
}): Result<EditOptions, AutomationEditError> {
  const parsed = parseFlags({
    allowPositionals: true,
    args: rest,
    spec: {
      boolean: [...RECIPE_EDIT_FLAG_SPEC.boolean],
      repeatable: [...RECIPE_EDIT_FLAG_SPEC.repeatable],
      string: [...RECIPE_EDIT_FLAG_SPEC.string],
    },
  });
  if (parsed.isErr()) {
    return err(AutomationEditErrors.usage({ why: `flags: ${parsed.error.join("; ")}` }));
  }
  const { positionals, values } = parsed.value;
  const recipeId = positionals[0];
  if (recipeId === undefined || positionals.length > 1) {
    return err(AutomationEditErrors.usage({ why: "needs the recipe id to edit, as its one positional argument" }));
  }
  const anchor = anchorOf({ values });
  const generic = genericEdits({ rest });
  const dedicated = anchor.andThen((named) => dedicatedEdit({ anchor: named, values }));
  if (generic.isErr()) {
    return err(generic.error);
  }
  if (dedicated.isErr()) {
    return err(dedicated.error);
  }
  const edits = dedicated.value === undefined ? generic.value : [...generic.value, dedicated.value];
  if (edits.length === 0) {
    return err(
      AutomationEditErrors.usage({
        why: "asks for no change: give --set, --unset, --approve-channel, --revoke-channel or --clear-hold",
      }),
    );
  }
  const home = typeof values["home"] === "string" ? values["home"] : defaultHome;
  return ok({ dryRun: values["dry-run"] === true, edits, home, recipeId });
}
