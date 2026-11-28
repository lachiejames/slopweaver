# The third review pass a material rebase earns

Part of [rule 9's rationale](rule-9.md): the review cap is two passes, and this page is the one pass past it that
needs nobody's grant.

## The ruling, and why the diff sha cannot apply it

The owner's ruling is the cap at two with a third only when a rebase changed the edit; an identical patch after a
rebase earns no extra review, as a general rule rather than a per-pull-request exception. A rebase moves a diff's
bytes (hunk positions, context lines, `index` ids) while leaving the edit alone, so the diff sha256 the cap counts
cannot tell an identical patch from a changed one.

So every review row also records a **patch identity** (`src/codex/patchIdentity.ts`): a sha256 over each file's
headers and its exact `+`/`-` lines, with hunk headers, context, `index` ids and similarity dropped, files sorted and
every token length-prefixed. Whitespace, a carriage return and a no-newline marker on a changed line all count, so
only the base's own movement is removed. `git patch-id` was not used: it hashes context and ignores whitespace, the
opposite of both halves of what is wanted.

## The six facts, each refusing in its own words

With exactly two passes spent in a lane, the gate (`src/codex/reviewPassCap.ts`) admits a new diff as pass three when:

- pass two's NEWEST row and the candidate both carry a base, a head and a patch identity — a row written before the
  identity existed proves nothing and stays capped (`no-patch-evidence`);
- the candidate's merge base is not pass two's (`base-unchanged`: a fix after pass two, not a rebase);
- the identity matches no reviewed pass, pass one's included (`identical-patch`);
- git answers that pass two's merge base IS an ancestor of the candidate's (`base-not-forward` when not);
- git answers that the candidate's merge base is NOT an ancestor of pass two's head (`base-held-by-pass-two` when it
  is);
- git answers that pass two's head is NOT an ancestor of the candidate's head (`history-extended` when it is, the
  base merged in rather than rebased).

The base is the merge base of whatever `--base` the caller names, so the two middle facts are what make "the base
moved" mean a rebase. Without them, a fix amended after pass two and reviewed against an older ref, or against one of
the branch's own commits, read as a moved base with a rewritten history; over real git both were admitted before
these facts existed.

Git is asked only once the recorded facts hold, in that order, stopping at the first no; `ancestry-unreadable` when it
cannot answer one. There is never a fourth by this route (`beyond-the-rebase-pass`);
past three is the pinned supervisor's `codex extend`, exactly as before, and an extension admits a third without
asking git at all. The landing floor is unchanged: a BROKEN third is a leftover like a BROKEN second.

## Residue, stated

A seat that rebases can fold an unrelated fix into the same diff and spend the pass on it. The bound on that is one
pass, which is the trade the rule already makes. No row names the base ref, so nothing tells the base branch from
a side branch a seat cut and rebased onto; that is deliberate work to spend one pass. A pure rebase whose context moved still yields a new diff sha with
no current review, so it lands on the `codex-loop-incomplete` acknowledgement like any fix after the last pass.
