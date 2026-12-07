# Where the draw went: by worktree, row or plan

`slopweaver session attribute --by worktree|row|plan [--days 7 | --since <UTC midnight>] [--limit n] [--json]` puts
Claude transcript draw and Codex passes side by side along one axis, over the same whole UTC days `session spend`
reads (today left out). It answers "which rows did the spend buy" without a seat writing one-off scripts. It is
read-only: no write, no model turn, no network.

Each model host keeps its own counters, never blended:

- **Claude**: model-weighted units (the `session spend` card) and output tokens. A model the card does not weight is
  counted, never priced, and named in the head line.
- **Codex**: passes, one per pass record whatever its attempts, and measured output tokens. Those tokens are a floor
  whenever any pass went partly or wholly unmeasured.

## The joins

- **worktree** is the transcript's recorded directory or the pass's `repoRoot`, spelled as recorded.
- **row** and Claude **plan** come from the seat a transcript or pass ran under. That is the session ledger's deepest
  `spawned` directory holding it, and the latest spawn there no more than two minutes after it began. The two
  minutes is the spawn row's lag behind the boot (9s measured). The ledger's `sessionId` is the workspace's, never a
  transcript's, so directory and time are the join.
- **A description-review pass** read a snapshot under `pr-description-reviews/preparations/<id>/repo`. It is credited
  to the Claude session that prepared the snapshot. That session is named by the snapshot's own record or, once the
  snapshot is reaped, by the receipt that names it.
- **Codex plan** is the registered store holding the pass's thread rollouts. Only file names are read, never a byte.

## What it cannot see

Whatever no join can place lands in the `unattributed` row, its reason counted. The rows are re-checked against
totals folded with no key: a mismatch is printed, never hidden. A gap in the read itself (an unreadable pass record,
ledger line or store directory) opens the report `INCOMPLETE`; the observed numbers still print.

MEASURED over seven days (`slopweaver session attribute --by plan --days 7`, about 36s on this machine): every one of
894 passes placed on a Codex plan, and 96% of Claude units on a named Claude plan. By row
(`slopweaver session attribute --by row --days 7`), 75 passes and 0.02% of units were unattributed. Most of those
passes (48) ran in a directory no seat was spawned in, such as a page-review snapshot or a scratch checkout.
