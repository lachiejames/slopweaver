/**
 * The SOURCE-GONE stamp: how the legacy Codex import retires a `codex_pass` row it can never fill.
 *
 * A row holding neither `record_bytes` nor `artifact_bytes` was projected before the exact-bytes columns existed, and
 * only the legacy import can fill it, from `state:orchestration/<id>/`. Thousands of such rows name a directory that
 * was removed long ago. Main, reading that tree directly, never counted a removed directory: the pass simply was not
 * there. The store-backed scan instead refused WHOLE on the first such row, naming an import that has no source to
 * fill it, so every Codex review and every landing floor refused for every session sharing the store.
 *
 * So the import, the one place allowed to read the tree, judges each byte-less row: a directory present fills it
 * (or, unfinished, leaves it refusing), and NO UUID-named directory at all stamps it with this key in its `record` jsonb, naming the home that judged and when. The
 * scan skips exactly a stamped byte-less row, as main skipped a removed directory, and still refuses an unstamped
 * one. A stamp counts only in the exact shape the import writes ({@link SOURCE_GONE_STAMPED_SQL}). It is undone two
 * ways: a later import that finds the directory fills the row and strips the key from the `record` it writes; and
 * {@link CLEAR_SOURCE_GONE_STAMPS_SQL} removes every stamp at once.
 *
 * What a stamp does NOT prove: `codex_pass` has no home column and homes may share one store, so absence under the
 * importing home cannot show another home lacks the directory. The stamp names the home that judged, and that other
 * home's own import fills the row, which un-retires it; `--expect-retired` is the operator's check on the count.
 */

/** The `record` jsonb key a retired row carries: `{ home, judgedAtIso }`. */
export const SOURCE_GONE_KEY = "sourceGone";

/**
 * Whether a `codex_pass` row's `record` carries a stamp in EXACTLY the shape the import writes: an object holding the
 * string `home` and the string `judgedAtIso` and nothing else. A source record may carry a top-level key of the same
 * name, and that is no stamp, so presence alone never retires a row. Guarded by `CASE` because Postgres may evaluate
 * an `AND` in any order, and subtracting a key from a scalar raises; `coalesce`d because a missing field reads NULL,
 * which would make `NOT` of it NULL and keep a malformed key from ever being replaced by a real stamp. SQL over the unqualified `record` column, for a
 * statement over `codex_pass` alone; the key is a code constant, never input.
 */
export const SOURCE_GONE_STAMPED_SQL = `coalesce(CASE WHEN jsonb_typeof(record -> '${SOURCE_GONE_KEY}') = 'object' THEN (record -> '${SOURCE_GONE_KEY}') - 'home' - 'judgedAtIso' = '{}'::jsonb AND jsonb_typeof(record -> '${SOURCE_GONE_KEY}' -> 'home') = 'string' AND jsonb_typeof(record -> '${SOURCE_GONE_KEY}' -> 'judgedAtIso') = 'string' ELSE false END, false)`;

/**
 * The one statement that removes every live source-gone stamp, putting the store back as it was before any import
 * judged a row: each one refuses `CODEX_PASS_IMPORT_REQUIRED` again. It deletes no row and touches neither byte
 * column, and it leaves alone a byte-bearing row, where a stamp never meant anything, and a key not in the stamp's
 * shape, which no import wrote. Quoted in the docs and the pull request; the code never runs it.
 */
export const CLEAR_SOURCE_GONE_STAMPS_SQL = `UPDATE codex_pass SET record = record - '${SOURCE_GONE_KEY}' WHERE record_bytes IS NULL AND artifact_bytes IS NULL AND ${SOURCE_GONE_STAMPED_SQL};`;
