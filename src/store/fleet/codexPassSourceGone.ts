/**
 * The SOURCE-GONE stamp: how the legacy Codex import retires a `codex_pass` row it can never fill.
 *
 * A row holding neither `record_bytes` nor `artifact_bytes` was projected before the exact-bytes columns existed, and
 * only the legacy import can fill it, from `state:orchestration/<id>/`. Thousands of such rows name a directory that
 * was removed long ago. Main, reading that tree directly, never counted a removed directory: the pass simply was not
 * there. The store-backed scan instead refused WHOLE on the first such row, naming an import that has no source to
 * fill it, so every Codex review and every landing floor refused for every session sharing the store.
 *
 * So the import, the one place allowed to read the tree, judges each byte-less row: a directory present fills it,
 * and a directory absent stamps it with this key in its `record` jsonb, naming the home that judged and when. The
 * scan skips exactly a stamped byte-less row, as main skipped a removed directory, and still refuses an unstamped
 * one. The stamp is undone two ways: a later import that finds the directory fills the row, and the fill replaces
 * `record` whole, which drops the stamp; and {@link CLEAR_SOURCE_GONE_STAMPS_SQL} removes every stamp at once.
 */

/** The `record` jsonb key a retired row carries: `{ home, judgedAtIso }`. */
export const SOURCE_GONE_KEY = "sourceGone";

/**
 * The one statement that removes every source-gone stamp, putting the store back as it was before any import
 * judged a row. Quoted in the docs and the pull request; the code never runs it.
 */
export const CLEAR_SOURCE_GONE_STAMPS_SQL = `UPDATE codex_pass SET record = record - '${SOURCE_GONE_KEY}' WHERE record ? '${SOURCE_GONE_KEY}';`;
