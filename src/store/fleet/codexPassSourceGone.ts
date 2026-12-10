/**
 * The SOURCE-GONE stamp: how the Codex pass scan tells a `codex_pass` row nothing can fill from one an import still can.
 *
 * A row holding neither `record_bytes` nor `artifact_bytes` was projected before the exact-bytes columns existed, and
 * only the legacy import can fill it, from `state:orchestration/<id>/`. Thousands of such rows name a directory that
 * was removed long ago. Main, reading that tree directly, never counted a removed directory: the pass simply was not
 * there. The store-backed scan instead refused WHOLE on the first such row, naming an import that has no source to
 * fill it, so every Codex review and every landing floor refused for every session sharing the store.
 *
 * So a byte-less row whose `record` jsonb carries this key, in exactly the shape {@link SOURCE_GONE_STAMPED_SQL}
 * accepts, is skipped by the scan, as main skipped a removed directory, and a read of its id refuses
 * `CODEX_PASS_SOURCE_GONE`; an unstamped byte-less row still refuses `CODEX_PASS_IMPORT_REQUIRED`. NOTHING in this
 * repository writes a stamp. The ones in the owner's store were written once, by a run of a commit this repository never
 * shipped, that stamped only rows with no legacy directory; a stamp column, with provenance outside `record`, is the
 * follow-up that would let a writer ship. A source record that itself carries this exact shape reads as stamped, and
 * no writer here produces one.
 *
 * Undone two ways: a later import that finds the directory fills the row, replacing `record` whole, so the key goes
 * and the predicate (which needs both byte columns NULL) is false besides; and {@link CLEAR_SOURCE_GONE_STAMPS_SQL}
 * removes every stamp at once.
 */

/** The `record` jsonb key a stamped row carries: `{ home, judgedAtIso }`, naming the home that judged and when. */
export const SOURCE_GONE_KEY = "sourceGone";

/**
 * Whether a `codex_pass` row's `record` carries a stamp in EXACTLY its one shape: an object holding the
 * string `home` and the string `judgedAtIso` and nothing else. A source record may carry a top-level key of the same
 * name, and one in any other shape is no stamp, so presence alone never hides a row. Guarded by `CASE` because
 * Postgres may evaluate an `AND` in any order, and subtracting a key from a scalar raises; `coalesce`d because a
 * missing field reads NULL, and a NULL would leave the answer unknown rather than false. SQL over the unqualified
 * `record` column, for a statement over `codex_pass` alone; the key is a code constant, never input.
 */
export const SOURCE_GONE_STAMPED_SQL = `coalesce(CASE WHEN jsonb_typeof(record -> '${SOURCE_GONE_KEY}') = 'object' THEN (record -> '${SOURCE_GONE_KEY}') - 'home' - 'judgedAtIso' = '{}'::jsonb AND jsonb_typeof(record -> '${SOURCE_GONE_KEY}' -> 'home') = 'string' AND jsonb_typeof(record -> '${SOURCE_GONE_KEY}' -> 'judgedAtIso') = 'string' ELSE false END, false)`;

/**
 * The one statement that removes every live source-gone stamp, putting the store back as it was before any row
 * was stamped: each such row refuses `CODEX_PASS_IMPORT_REQUIRED` again. It deletes no row and touches neither byte
 * column, and it leaves alone a byte-bearing row, where a stamp never meant anything, and a key not in the stamp's
 * shape. Quoted in the docs and the pull request; the code never runs it.
 */
export const CLEAR_SOURCE_GONE_STAMPS_SQL = `UPDATE codex_pass SET record = record - '${SOURCE_GONE_KEY}' WHERE record_bytes IS NULL AND artifact_bytes IS NULL AND ${SOURCE_GONE_STAMPED_SQL};`;
