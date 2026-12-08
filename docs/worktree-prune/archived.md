# `archived`: a pre-cut tree another remote carries

Part of [Reclaiming worktrees](../worktree-prune.md); the other classes are in [the classes](classes.md#the-classes).

MEASURED: an apply planned 30 trees `salvaged` and kept all 30, each declined by the salvage's history check ("its
history reaches 1 root commit origin's live trunk does not"). That decline is right and stays. But a clean one had its
HEAD inside `archive/main` (`git branch -r --contains HEAD` in the tree), so its work was already backed up, about
0.4 GB a tree (`du -shc` over three: the first 2.4G, then 401M and 398M). A tree is `archived`
(`src/worktree/pruneArchivedClass.ts`) when:

- its history reaches a root commit `origin`'s trunk does not, and the repository is not shallow — read FIRST, so
  another remote is never asked about an origin-history tree
  ([the firewall](decision-mechanics.md#two-measurements-that-decide-everything));
- a branch of a configured remote fetching from another url than `origin`'s contains its HEAD
  (`src/worktree/pruneArchivedScan.ts`'s `distinctRemote`). Never a second name for `origin`'s own url, such as this
  checkout's `public`: fetched newer than a stale `origin/HEAD`, it would carry an origin commit the scan misread as
  foreign;
- the ONLY hold rules firing are 12 and 14 (`detached-off-origin`, `commits-off-origin` in
  `src/worktree/pruneHoldRules.ts`), the two that say `origin` lacks its commits. Any other (dirt, a hidden edit,
  ignored work, a stash, a lock, a live reference, warmth, an unreadable fact) keeps the ordinary verdict, so a dirty
  pre-cut tree is still `salvaged` and still declined;
- it is untouched past `--older-than`, never `--nuke-after`: the week is the delay before a removal MAKES a backup,
  and this one already exists. A closed board row does not shorten that age.

It is decided before the waiver, and `--no-salvage` does not turn it off, since it pushes nothing. The scan asks only
a clean tree `origin` does not wholly carry, so every other tree pays no root walk.

## The apply asks both remotes again

`src/worktree/pruneArchived.ts`, in order, keeping the tree at the first that fails:

1. the repository is not shallow — a cut boundary reads as a root, which would admit an origin-history tree;
2. the salvage's own history check, against `origin`'s LIVE trunk (`ls-remote`, the url bound through the same host
   judge the salvage push runs), answers `FOREIGN_ROOT`: a pass means `origin` now reaches this history, and any
   other answer is a read that showed nothing;
3. the sha that verdict judged is the HEAD the scan found, so a commit made since is never pinned unchecked;
4. the carrying remote is still configured at another url than `origin`'s, and, asked with `ls-remote`, still has a
   live branch descending from it — never the tracking ref this clone remembers;
5. the HEAD is pinned under `refs/slopweaver/pruned-archived/<sha>`, so the remote dropping that branch a moment later
   loses nothing.

**The plan is scan-time evidence; the apply is the authority.** The scan judges the root set against this clone's
`refs/remotes/origin/HEAD`, so after `origin` absorbs a pre-cut history that has not been fetched, a dry run can still
plan the tree `archived`; step 2 asks the live trunk and keeps it. A pinned class never deletes a branch, whatever a
verdict says.

The apply runs these itself from the edges its caller wires (`ArchivedEdges` in `src/worktree/pruneApply.ts`), so no
caller can hand it a sha in place of the proof. The removal then takes the same last reads every class takes, HEAD read last against the pin, and runs
`git worktree remove` without `--force`. Nothing is fetched or pushed, and the branch is kept. A seat close leaves
the class to the hourly row ([seat close](seat-close.md)). `git for-each-ref refs/slopweaver/pruned-archived/` lists
the pins; `git update-ref -d <ref>` lets one go.
