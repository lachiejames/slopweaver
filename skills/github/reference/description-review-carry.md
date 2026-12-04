# Carrying a CLEAN description review over a change set that moved

A write no receipt covers exactly may ride the NEWEST receipt over the same description: every input but
`changeDigest` byte-identical, and that receipt CLEAN. The cited evidence a receipt binds is set aside here, as
in the exact match, because a write cannot see it. It rides on one of two routes
(`src/outbound/github/descriptionReviewMateriality.ts` decides, `src/outbound/github/descriptionReviewCarry.ts` reads).
The parent page is [description review](description-review.md).

## The identical patch

A schema-7 or schema-8 receipt binds the patch its reviewer read. When the current change set makes the same edit, the same paths
with the same statuses and modes, it carries however far a rebase moved the base under that edit
(`src/outbound/github/descriptionPatchEvidence.ts`). A path the patch cannot carry whole (a binary, a submodule, an
added file or a mode change) must keep its exact head-side blob too, as must a text edit whose base-side blob did not
move, where the same lines could only have landed elsewhere. The write prints one line naming the receipt and
the paths the base moved, with no blind spot, since nothing outside the reviewed edit changed. Real-git witness:
`src/__tests__/subprocess/outbound/github/descriptionReviewRebaseCarry.test.ts`.

The residue: an edit whose `+`/`-` lines are unchanged while the context the base moved around them changes what they
mean is read as the same edit. That is the patch identity's own blind spot, which the Codex material-rebase rule
already accepts.

## Unnamed Markdown

Failing that, the change set the receipt reviewed, re-hashed to its `changeDigest`, differs from the current one in
nothing but content, and only in files that:

- end in `.md`;
- sit outside `skills/` and `.claude/rules/`, the trees a description is judged against;
- are named, by path or file name in any case, nowhere in the title, body, outgoing comments or proves lines.

The same paths, statuses, modes and base-side blobs are required.

**The blind spot, chosen, on this route only:** a claim about prose in a changed Markdown file the description never
names can ride the earlier review unread. The write prints one line naming the receipt it rode, the paths that moved
and that blind spot. Whether the reviewer holds to its own earlier CLEAN on unchanged text when a review is asked is a
separate open question.

## What every carry reads, and when it refuses

A receipt of schema 4 or later stores the change set it reviewed as `reviewedTreeDelta`, so it carries with its packet
gone; an older one reads it from its packet's `change/delta.txt` (the head of a schema-3 packet, the base of a schema-2
one). The newest receipt over the exact bytes still decides first, a BROKEN newest receipt refuses without reaching
behind it, and a packet that is gone or does not re-hash asks for a fresh review. A stored receipt that does not read
refuses the write outright, since the receipt store is read whole before any match. The refusal names each path that
forced it.

A retired schema-1 receipt is never read as a pass; a write prints ONE `skipped N retired …` line, `review-status`
names each. A file that does not parse, or claims schema 2+ and does not decode, still refuses
(`src/outbound/github/descriptionReviewReceiptListing.ts`).
