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
packet prepared this way (schema 8, or a schema-7, schema-6, schema-5 or schema-4 one already prepared, each against the
property it was prepared under): a schema-2 packet, whose evidence sits at its base, and a schema-3 one, which showed no thread's
history, refuse `review-record` naming `review-prepare`, while their recorded receipts still carry; a schema-2
receipt names no thread as history. The nested patch costs its own size plus a byte a line in the review diff;
prepare's printed `--max-diff-bytes` is that diff's exact size plus 4096, and a too-large refusal names the value
that holds the diff whole.

## The pull request's own repository is never a check 3 failure

The README names the manifest's repository, from `--repo`, never a constant. It says that naming its `owner/name`
address, its owner or its name in the title, body, comments or images is expected where it refers to this repository
or its owner, a fork naming its own repository included. The same string naming another account still fails: for
`acme/bob`, "Reviewed by @bob" is a person. No other repository is covered: the one it was forked from and a head
fork are other accounts. Every other
person, account, machine or secret still fails check 3 (`pullRequestRepositorySection`,
`src/outbound/github/descriptionReviewPacketReadme.ts`). The section rides the packet's head commit, inside the reviewed
diff, and is not in `rulesSha256`. The property agrees: from schema 7, check 3 expects the pull request's own
repository, its owner or its name as README.md names them, where it refers to that repository or its owner, and
the same string naming another account still fails (`OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY`, which schema 8's
`SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY` is built from). A schema-6 packet still records against the unqualified one.
