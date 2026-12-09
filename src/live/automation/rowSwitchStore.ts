/**
 * The effectful half of a SWITCH: writing one definition's `enabled`, and appending the journal line that says who
 * asked for it. The rules are `./rowSwitch.ts`; the verb that composes them under the definition hold lock is
 * `../../cli/commands/automation/switch.ts`.
 *
 * ## Only the `enabled` key is ever written
 *
 * A definition row is shared by every checkout on the machine and by both registrars, so this reads the row's raw
 * document (`./definitionPort.ts`) and sets ONE key, exactly as a hold write does (`./failureHoldStore.ts`), by one
 * compare-and-set on the revision read, never retried. Re-serialising a parsed definition would drop any field this
 * build does not know, and would write back the defaults the parse filled in. A value JSON cannot write back as it
 * parsed (`-0` comes back `0`, a number past double range comes back `null`) is REFUSED, the row left as it was: the
 * object is serialised, parsed back and compared, numbers by `Object.is`, before anything lands.
 *
 * ## The journal is append-only and nothing ever edits a line
 *
 * The store's `recipe-switches` ledger (`./rowSwitchPort.ts`), one line per switch that changed a row, into which the
 * retired `live/recipe/switches.jsonl` was imported once. The definition is the state; the journal is who asked for it
 * and on what words, so a wrong switch is findable afterwards.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";
import type { RecipeDefinition } from "./definition.js";
import type { RecipeDefinitionPort } from "./definitionPort.js";
import { definitionRowLabel } from "./failureHoldStore.js";
import { type AutomationSwitch, AutomationSwitchRuleErrors, type SwitchStoreError } from "./rowSwitch.js";
import type { RowSwitchPort } from "./rowSwitchPort.js";

/** One definition row, read raw and parsed: the object to write back, the row it describes, and its revision. */
export interface RawDefinitionRead {
  readonly raw: Record<string, unknown>;
  readonly definition: RecipeDefinition;
  /** The revision the switch's one compare-and-set is pinned to. */
  readonly revision: number;
}

/**
 * Read one definition row as the raw JSON object it holds and the row it parses to.
 *
 * @param definitions the definitions register's port
 * @param home the state home whose store is read
 * @param recipeId the row to read
 * @returns both views and the revision, or why the row cannot be switched
 */
export async function readDefinitionForSwitch({
  definitions,
  home,
  recipeId,
}: {
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly recipeId: string;
}): Promise<Result<RawDefinitionRead, SwitchStoreError>> {
  const path = definitionRowLabel({ recipeId });
  const refuse = ({ detail }: { readonly detail: string }): Result<RawDefinitionRead, SwitchStoreError> =>
    err(AutomationSwitchRuleErrors.definitionNotWritten({ detail, path }));
  const stored = await definitions.get({ home, recipeId });
  if (stored.isErr()) {
    return refuse({ detail: stored.error.message });
  }
  if (stored.value === undefined) {
    return refuse({ detail: "the register holds no such row" });
  }
  const { document, definition, revision } = stored.value;
  if (!isRecord(document)) {
    return refuse({ detail: "the row is not a JSON object" });
  }
  if (definition.isErr()) {
    return refuse({ detail: `it does not parse: ${definition.error.message}` });
  }
  return ok({ definition: definition.value, raw: document, revision });
}

/** Whether two decoded JSON values are the same value, every number compared with `Object.is`. */
function sameJsonValue({ left, right }: { readonly left: unknown; readonly right: unknown }): boolean {
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJsonValue({ left: item, right: right[index] }))
    );
  }
  if (isRecord(left)) {
    if (!isRecord(right)) {
      return false;
    }
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && sameJsonValue({ left: left[key], right: right[key] }))
    );
  }
  return Object.is(left, right);
}

/**
 * Write `enabled` onto the raw object a definition row holds, every other key carried as it parsed, by ONE
 * compare-and-set on the revision read — or refuse with the row untouched when a value in it would not survive being
 * written back, or when another writer moved it since.
 *
 * @param definitions the definitions register's port
 * @param home the state home whose store is written
 * @param recipeId the row to write
 * @param read the row as read under the same lock: its raw object and revision
 * @param enabled the state to write
 * @returns ok, or why the write failed or was refused
 */
export async function writeDefinitionEnabled({
  definitions,
  home,
  recipeId,
  read,
  enabled,
}: {
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly recipeId: string;
  readonly read: RawDefinitionRead;
  readonly enabled: boolean;
}): Promise<Result<void, SwitchStoreError>> {
  const path = definitionRowLabel({ recipeId });
  const next = { ...read.raw, enabled };
  try {
    const text = JSON.stringify(next);
    if (!sameJsonValue({ left: next, right: safeJsonParse({ label: path, text }) })) {
      return err(
        AutomationSwitchRuleErrors.definitionNotWritten({
          detail: "a value in the row would not survive being written back (`-0`, or a number past double range)",
          path,
        }),
      );
    }
  } catch (cause) {
    return err(AutomationSwitchRuleErrors.definitionNotWritten({ detail: errorMessage({ error: cause }), path }));
  }
  const written = await definitions.replace({ document: next, expectedRevision: read.revision, home, recipeId });
  if (written.isErr()) {
    return err(AutomationSwitchRuleErrors.definitionNotWritten({ detail: written.error.message, path }));
  }
  return ok(undefined);
}

/**
 * Append one switch to the journal.
 *
 * @param home the state home whose store holds the journal
 * @param entry the switch to record
 * @param switches the journal's port
 * @returns ok, or why the append failed
 */
export async function appendAutomationSwitch({
  home,
  entry,
  switches,
}: {
  readonly home: string;
  readonly entry: AutomationSwitch;
  readonly switches: RowSwitchPort;
}): Promise<Result<void, SwitchStoreError>> {
  return switches.append({ entry, home });
}
