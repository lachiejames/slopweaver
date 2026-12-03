# A review thread's history in a description review

Child of [description review](description-review.md). No verb edits a posted inline comment, so a corrected
walkthrough is a new round, and that round resolves the previous one it owns in the same mutation
([self-review](self-review.md)). A review that read the old comment as live evidence would call the corrected one a
contradiction, so the packet shows each thread's history instead.

## What the reviewer is shown

Each inline comment in `evidence/pull-request-comments.json` carries `threadId`, `threadResolved` and
`supersededByThisWrite`. The last is true for every thread in the previous round the self-review ledger owns, and is
set only when this write posts inline comments (`src/outbound/github/descriptionReviewEvidence.ts`, which
`review-prepare` and the write's own check both call, so both see the same marks). A comment with either flag true is
history and never a check 1 refutation; one with both false is live, whoever wrote it. A ledger round that cannot be
trusted refuses the read, never reads as no round. A held self-review reservation or lock refuses it too, as
`SELF_REVIEW_RESERVED`: the round's own send refuses on that hold before resolving anything, so a superseded mark then
would hide a thread that stays live after the description goes out. A reservation never expires, so the refusal names
the way through: read the threads on GitHub, then `slopweaver github self-review release --repo <owner/name> --pr <n>
--head <sha>`.

## What is bound, and what refuses

Neither flag is in the digest (`existingCommentsDigestText`, `src/outbound/github/descriptionReviewCommentText.ts`),
so resolving a thread, or posting the round itself, voids no CLEAN review. Instead the receipt records the threads its
reviewer was told are history, and a write whose receipt names a thread that is live again, unresolved and not
resolved by this write, refuses `REVIEW_HISTORY_REACTIVATED` (`src/outbound/github/descriptionReviewHistory.ts`),
whether the receipt matched exactly or was carried, with no hatch: answer the comment in the description or the
outgoing comments, which makes a new packet. A thread reviewed as live that resolves later never refuses.

## A change only in the comments carries the CLEAN review

A reply landing in a resolved thread moves the digest, and once asked for a whole new review over unchanged body
bytes. So did the push that posted the round a review read: the same bytes moved from the comments the write posts to
the comments already there, and `pr review-status` called a green pull request uncovered. A schema-5 receipt copies the
comments its reviewer read as `reviewedExistingComments`, re-hashed against the manifest at record and again at decode,
so the write compares them with the live ones by comment id alone (`src/outbound/github/descriptionReviewCommentCarry.ts`).
The newest receipt over every OTHER manifest input, `changeDigest` included, carries when it is CLEAN, the write posts
either the comments it read or none, and every difference is one of two things:

- a comment GitHub reports resolved or this write supersedes (history only);
- the round the review read as the write's own, posted, when the write now posts none (posted round,
  `src/outbound/github/descriptionReviewPostedRound.ts`). The read names the GitHub review each inline
  comment was submitted in (`pullRequestReviewId`, evidence no digest binds), and exactly ONE wholly new review (none
  of its comments read by the review, none the review read naming it)
  must reproduce the receipt's `commentsSha256` whole over each comment's path, original line and body, so a changed
  byte, line, path, count or duplicate misses. Resolved since counts; a comment naming no review, or no original
  line, cannot be part of it, and two reviews both matching is ambiguous. That round is set aside and the rest is
  judged as history only.

A live comment added or edited, one history to the review and live now, one the review read and now gone or back as
another kind, or an id named twice on either side whatever its kind, asks for a fresh review, and the refusal names
each. It is tried after the exact match and before the Markdown carry, never combined with it, and the thread check
above runs after it. A receipt before schema 5 holds no copy, so it never carries this way.

The same posted-round test decides whether a unit carry may read a source once the description changed too
([unit carry](description-review-ledger.md#a-passed-units-verdict-carries-into-the-next-review)). There the comments
left after the round is set aside must hash exactly to the source's own existing-comments digest, with no
history-only leniency.

## Residue, stated

- A thread unresolved between the write's last read and its mutation is not seen, the same window a newly arriving
  comment has.
- A `pr update --self-review` that also edits the description PATCHes the body before the round posts and resolves,
  so a round its door then declines, or one failing mid-mutation, leaves a thread marked superseded live. The held
  reservation is the one such refusal knowable before the write, and the only one refused up front.
- After a BROKEN receipt, resolving a thread alone cannot earn a new review, since the manifest is unchanged.
- A reply by another person inside a thread the ledger owns reads as history once this write supersedes that thread,
  because the mark is per thread, not per comment.
