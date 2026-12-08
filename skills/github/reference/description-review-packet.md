# Description review packet — what the reviewer reads, and the body it is built over

Child of [description review](description-review.md).

## The body is the rendered body, never the authoring file

`--body-file` holds the exact bytes the write verb sends, which its refusal writes to `pending/`. A file the
authoring parser accepts whole (the markdown and frontmatter passed to `--file`) is refused as
`BODY_FILE_IS_AUTHORING_FILE` before anything is prepared (`src/outbound/github/descriptionReviewBodyInput.ts`). A
review of those bytes could never open the write, whose gate hashes the rendered body. The frontmatter's `target:`
block also puts the repository's owner on a line of its own, which a reviewer once flagged under check 3 three passes
running. A body opening on `---` that the parser declines is still admitted.

## What the packet commits

`review-prepare` commits a packet repository under `$SLOPWEAVER_HOME/pr-description-reviews/preparations/<id>/`.
Its BASE commit holds only `.gitattributes` and `images/` by digest, because a review diff refuses binary. Its HEAD
commit adds every text file, so the diff a reviewer is bound to carries all of it: a `README.md` stating the six
questions and listing the check-6 rulings word for word, `rules/` (the six written rule files), `change/diff.patch` and `change/delta.txt`, `evidence/`
(the comments already on the pull request at `evidence/pull-request-comments.json`), and the description itself,
`description/title.txt`, `description/body.md`, `description/comments.json`, `description/images.json`,
`description/units.txt`. A reviewer given only the diff once never saw the evidence; the page review lost a pass the
same way. `.gitattributes` reads `* -text -filter diff`, so a global attributes file cannot turn a text file binary;
every file is staged with `--force`, so a global excludes file cannot drop one, and the repository is initialised
with no template, so an init template cannot install a `.git/info/attributes` that outranks the packet's own; and a
text file holding a NUL byte refuses as `FILE_NOT_TEXT` before anything is written. A new review binds only to a
packet prepared this way (schema 11, or a schema-10, schema-9, schema-8, schema-7, schema-6, schema-5 or schema-4 one already prepared, each
against the property it was prepared under): a schema-2 packet, whose evidence sits at its base, and a schema-3 one, which showed no thread's
history, refuse `review-record` naming `review-prepare`, while their recorded receipts still carry; a schema-2
receipt names no thread as history. The nested patch costs its own size plus a byte a line in the review diff;
prepare's printed `--max-diff-bytes` is that diff's exact size plus 4096, and a too-large refusal names the value
that holds the diff whole.

## The pull request's own repository's exact address is never a check 3 failure

The README names the manifest's repository, from `--repo`, never a constant. It says that naming that exact
`owner/name` address in the title, body, comments or images is expected, a link carrying the exact address and a fork
naming its own repository included, when it is written in exactly that case with an edge the write gate admits on
each side. The section lists those edges, which are the gate's pull-request token edges (`ownAddressRanges`,
`src/hygiene/ownRepository.ts`): a full stop straight after the address, or the `<code>` tag a rendered body wraps a
code span in, leaves it a different string. The write gate forgives a private term only wholly inside the exact
address between those edges (`src/outbound/privacyCheck.ts`), so a private term that is the owner's or the
repository's name never refuses a body the reviewer passes for naming the exact address; a unit test holds every
edge the section lists to the gate's own reading. Standing alone, the owner is an account, judged under check 3 like
any other string. The name standing alone is judged by what it names: used as the software the repository builds, as
the product in prose, the command-line binary or a command line or code span starting with it, it names software and
passes check 3. Whether a word is on the installation's private list is the write gate's question, never check 3's:
the list is not in the packet, and the gate holds a match on a row recording its meaning for its own review and
refuses one on a row without (`src/outbound/privateTermReview/gate.ts`). So a body check 3 passed can still meet a
hold or a refusal there. Measured: told only that the name standing alone was judged like any other string, a
reviewer failed the product's own CLI name in prose and at the head of every `Source:` and `Re-run` command, strings
earlier rounds had passed, over nine rounds of one unchanged change. No other repository is covered: the one it was
forked from and a head fork are other accounts. Every other person, account, machine or secret still fails check 3
(`pullRequestRepositorySection`, `src/outbound/github/descriptionReviewPacketReadme.ts`). The section rides the
packet's head commit, inside the reviewed diff, and is not in `rulesSha256`, so its README digest keeps a receipt over
the earlier wording from carrying into a packet prepared under this one.

The property agrees: from schema 9, check 3 expects only the exact address README.md names
(`EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY`, and from schema 10 the same check inside
`SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY`, [the ledger](description-review-ledger.md)). A schema-8 packet still records against
`SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY` and a schema-7 one against `OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY`, whose
check 3 expects the owner or name as well; a schema-6 packet records against the unqualified one. Only a review of a
schema-11 packet carries a unit's verdict, and only from a receipt answering schema 11 on the same head branch, so it
never carries one from a review that was asked the wider question; a review of a schema-8, 9 or 10 packet writes a
schema-7 receipt and carries nothing.

**A receipt over a packet schema newer than the checkout reads is passed over by name, never refused.** Every write
reads every stored receipt, and the first schema-10 receipt in the shared home refused every description write
from a checkout reading schema 9 at most. That older checkout still refuses until it pulls or rebases, since its own
reader predates the skip; from this one on, `readEveryReceipt` names such a file "pull or rebase to read it" and
carries past it (`NEWEST_PREPARATION_SCHEMA`, `descriptionReviewReceiptListing.ts`). A receipt over a known packet
schema is read as strictly as before.
