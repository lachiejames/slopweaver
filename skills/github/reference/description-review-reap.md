# What a finished description review leaves behind

Child of [description review](description-review.md). Each `review-prepare` writes a preparation directory, and
the review over its packet repository can mint a snapshot pool. This page says when each goes and what keeps one.

## Release on record

Once `review-record` stores a receipt, CLEAN or BROKEN, it removes that preparation and any snapshot pool still keyed
to its packet (`src/outbound/github/descriptionReviewReapStore.ts`). A pool a live review holds keeps both, and so
does any tree registered against the packet outside that pool. Every step that failed or found its unit moved prints
one diagnostic line, a pool's included when the preparation itself went, and the exit code stays the verdict's.

## The reap

```bash
slopweaver github pr review-reap            # count only; nothing is removed
slopweaver github pr review-reap --apply    # remove what the count names
```

It takes what earlier reviews left:

- a packet pool no live review holds, whether its preparation is kept, spent or already gone;
- a preparation whose receipt stores its own delta, or whose schema-2 or schema-3 receipt is BROKEN.

It keeps a preparation with no receipt, one still being written, one whose record no current schema reads (a
schema-1 one), and one whose schema-2 or schema-3 CLEAN receipt a later write may still carry from, since that
carry reads the packet. It also keeps a spent one while a tree registered against its packet is there outside every
pool it takes, or while a registration cannot be read: one with no `gitdir` yet, or one naming no absolute
`<tree>/.git` (a relative one included). A plain file there, such as a `.DS_Store`, is no registration and is
skipped. A review's tree sits under the reviewing process's own temp
folder, a pooled slot or a fresh snapshot, and no temp folder is recorded, so the packet's own `.git/worktrees` is
the one place every such tree shows (`src/outbound/github/descriptionReviewReapTrees.ts`). An unreadable record
never stops the count; a receipt that does not read, bar a schema-1
one, stops the whole run before anything is removed. A pool counts only when its `common-dir`
names `<id>/repo/.git` under this home's preparations and the pool is named by that path's key; any other pool is
left alone (`src/outbound/github/descriptionReviewReap.ts`).

## Each unit is re-proved at its turn

The count is never the authority. A pool goes only under every slot's lease, with its `common-dir` read again under
those leases. A preparation goes only while its pool is absent, no tree is registered against its packet, and its
record still reads as spent; then it is renamed aside and sized, and only then are its pool and registrations
looked for once more (either there puts it back), so nothing but the remove runs after that last look. It is then
removed, witnessed gone, and journalled in the home's reclaim ledger as `pr-description-reviews` /
`spent-preparation`. A unit that no longer qualifies is counted as moved since the report and kept, and a removal
step that found it moved prints why on a `KEPT` line. A throw before the remove puts it back too. One whose put-back
finds its name taken, or whose remove fails part way, is left under its aside name, which the failure prints and
every later count keeps. A pool stopped after its own rename is reported with its aside path the same
way. The pool a finished `codex review` removes is judged the same way, by its packet's own `common-dir`; that
removal takes no preparation.

## Known limits

- A pool under another temp folder is never reaped; its registrations keep its preparation instead.
- A `git worktree add` already running when a preparation is renamed aside can register after the last look.
- A live pooled slot rebuilding (`src/codex/snapshotSync.ts` `rebuildHeldSlot`) holds no registration between its
  `git worktree remove` and its `git worktree add`, so a pool under another temp folder with no other slot tree reads
  as holding nothing then. A fresh snapshot and a first slot mint hold none until their add registers. Measured
  (`src/__tests__/subprocess/codex/snapshotPoolRebuildGap.test.ts`): the acquire then fails naming the repository and
  leaves no tree or registration. Read from the code, not run: the fresh-snapshot fallback fails the same way, the
  pass reads a path that is gone, and `review-record` refuses it: only a spent preparation is reaped, so the packet
  already has its receipt and the record answers that.
- A partial deregister names only the slot git refused; earlier slots' trees are already gone, and the pool is kept.
- Two reaps at once: one can remove a pool without deregistering while the other holds its preparation aside. The
  registrations left then name trees that are gone, and keep nothing.
- Only the last path component is checked for a link, and apply removes by the logical preparations path where
  the scan read the real one. A same-user process swapping a directory or a link in between is not defended.
- A ledger write that fails after a removal leaves that removal's bytes out of the tally.
