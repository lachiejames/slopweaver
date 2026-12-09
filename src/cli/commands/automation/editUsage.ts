/**
 * `automation edit`'s usage string and flag spec — a usage leaf, so `--help` and the manifest read these LITERALS
 * without loading the verb's run module.
 */

export const RECIPE_EDIT_USAGE =
  "usage: slopweaver automation edit <recipeId> [--set <field.path>=<json>]... [--unset <field.path>]...\n" +
  "         [--approve-channel <channel> | --revoke-channel <channel> | --clear-hold]\n" +
  "         [--run-slug <slug> | --dm-channel <dm> --ts <ts>] [--dry-run] [--home <dir>]\n" +
  "  Edit ONE automation's definition row in the store, the way its retired file could be edited by hand: the\n" +
  "  row is read, every change applied, the WHOLE row checked by the reader the store runs, the changed fields\n" +
  "  printed, then written by ONE compare-and-set on the revision read. Another write landing first is refused\n" +
  "  and never retried. Every other field, one this build does not know included, is kept as it stands.\n" +
  '  --set              write one field: `params.question="…"`, `cadence="0 9 * * *"`, `params={…}`. The value is\n' +
  "                     JSON, so quote a string. Repeatable. A missing parent object is created\n" +
  "  --unset            remove one field. Repeatable\n" +
  "  --approve-channel  record the owner's approval for this row to post into one channel, on the anchor of\n" +
  "                     their word: --run-slug for their answer to a Queue row, or --dm-channel and --ts for a\n" +
  "                     message they sent in their bot DM. Stamped with the moment it is recorded\n" +
  "  --revoke-channel   drop the row's approval for one channel; the row then posts to the owner's DM\n" +
  "  --clear-hold       lift the row's standing hold, on the same anchor as --approve-channel\n" +
  "  --dry-run          print the before and after of every changed field and write nothing, the lock included\n" +
  "  --home             the state home to edit in, instead of $SLOPWEAVER_HOME\n" +
  "  Refused: `enabled` (`automation enable` or `disable`), `channelApprovals` and a hold's release or\n" +
  "  finding by a generic edit, `recipeId` and `schemaVersion`, an edit the reader refuses (naming the field),\n" +
  "  a row the store does not hold, and a store that does not answer — never a file in its place.";

export const RECIPE_EDIT_FLAG_SPEC = {
  boolean: ["clear-hold", "dry-run"],
  repeatable: ["set", "unset"],
  string: ["approve-channel", "dm-channel", "home", "revoke-channel", "run-slug", "set", "ts", "unset"],
} as const;

/** Every flag `automation edit` accepts, as the `--`-prefixed tokens a caller types. */
export const RECIPE_EDIT_FLAG_NAMES: readonly string[] = [
  ...RECIPE_EDIT_FLAG_SPEC.boolean,
  ...RECIPE_EDIT_FLAG_SPEC.string,
]
  .map((name) => `--${name}`)
  .toSorted();
