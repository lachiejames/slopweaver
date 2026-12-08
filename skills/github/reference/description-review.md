# Description review — a fresh reader checks the description before GitHub does

**A pull-request description reaches GitHub only over a CLEAN review of its exact bytes**, bar two carried cases
([below](#an-unchanged-description-is-not-reviewed-again-over-an-immaterial-change), and a comment moving only in
[history](description-review-history.md)). `github stack push` and
`github pr update` call `requireCleanDescriptionReview` (`src/outbound/github/descriptionReviewGate.ts`) immediately
before they mutate, and refuse without a receipt for the exact title, body, inline comments, images, written rules
and change set they are about to send, and for every comment already on the pull request. There is no escape hatch: the refusal says so, and names what changed since the last
review. The check lives in those write verbs alone — no receipt is committed and hosted CI checks none, because a
committed one would change the very change set it binds.

## The publication scan comes first

`src/outbound/publicationScan.ts` is the one deterministic check over every text a pull request publishes: its
title, description, self-review comments, commit messages, and each image's proves and alt lines and captured frame
text. It refuses I/we/me/my/our/us in authored prose, installation state (session or transcript ids,
`transcript:` pointers, home paths), "this Mac" where "this machine" belongs, and the hygiene gate's own findings.
Frame text quotes a screen, so only the last two apply to it. The description write gate
(`src/cli/commands/github/prRenderGate.ts`), `github attach upload`, self-review, and the commit-message gate before
`push`, `stack push` and `stack submit` all call it. Whether an act credited to the owner has a record behind it is
judgement, so it is the review's to check, not the scan's.

## The loop

```bash
slopweaver github pr review-prepare --repo acme/widgets --base main --branch fix-the-widget --title "<exact title>" \
  --body-file ./body.md --comments ./comments.json --number 7 --images ./images.json --evidence ./owner-words.md
# run the `codex review` it prints; Codex capped or unregistered → the `codex review-fallback` pair it prints,
# from a SEPARATE visible Claude session
slopweaver github pr review-record --review <artifact-or-receipt-id>
```

**Run the write verb first; its refusal is the packet.** With no receipt, `stack push` (before the amend and push,
so a missing review costs no hosted CI run) and `pr update` (before the PATCH) write the exact body they would
send to `$SLOPWEAVER_HOME/pr-description-reviews/pending/`, the comments and the image list beside it, then print the one
`review-prepare` command over those files with the head, branch and checkout filled in (`src/cli/commands/github/descriptionReviewCheck.ts`).
Add `--evidence` to it and run it. A write that would change nothing sends nothing and owes no review.

**`--body-file` is the rendered body, never the authoring file**, which is refused as `BODY_FILE_IS_AUTHORING_FILE`
([the packet](description-review-packet.md#the-body-is-the-rendered-body-never-the-authoring-file)).

## The comments are part of the description

A reviewer judging the body alone misses what the same write posts beside it, and what is already being said on
the pull request. So `--comments` is required: a JSON array of `{ path, line, body }`, the inline comments exactly as
GitHub receives them, `[]` only where no walkthrough is owed, else refused unprepared ([self-review](self-review.md)).
A ♻️ comment the patch contradicts refuses `MOVED_UNCHANGED_FALSE` before any packet is built
([self-review](self-review.md#a-moved-unchanged-comment-is-checked-against-the-patch)). A create posts its walkthrough round, a `pr update` its `--self-review` round; one posted with no description change
answers to the same review over the live description (`src/cli/commands/github/selfReviewFlow.ts`). Exactly one of
`--new` (not yet opened, so none exist) or `--number <n>` names which; for an open one every conversation comment and
every inline review comment is read whole (`src/outbound/github/descriptionReviewComments.ts`) and bound, and the
write verb reads them again immediately before its mutation. A comment that arrives or is edited in between moves
the digest and the write is refused, naming "the pull request's existing comments changed".

**A thread's history is evidence, never bound**: a resolved thread, or one this write's round resolves, is shown as
history, kept out of the digest, and recorded on the receipt; a comment moving only inside history, or the reviewed
round posted byte for byte, carries the CLEAN review ([thread history](description-review-history.md)).

**`stack push` reads the branch's open pull request once, before either of its reviews**, and both describe what it
found (`src/cli/commands/github/stackPushPullRequest.ts`). None open reviews as `--new` and creates, as before. One
open onto the form's base is UPDATED, never created again: both checks review it as `--number <n>`, over the exact
bytes `pr update --form` would send, and the update's own check runs at the head the push just landed
(`src/cli/commands/github/stackPushUpdate.ts`). A read that fails, or an open pull request onto another base, refuses
before anything is amended or pushed; it never falls back to `--new`.

**Residues, stated.** The read is one GraphQL page of 100 nodes per connection; a pull request past that is refused
rather than reviewed in part. A review's own summary body is not read, only its inline comments. A comment landing
between the write's re-read and its mutation is not seen. `stack push` posts a create's round after the create
without a second check, so a comment arriving in that gap is the same race; an update's round is checked again
before it posts, as `pr update --self-review`'s is. A receipt written before the comments were bound
(schema 1) is not decoded: it reads as no review, and the write asks for a new one.
`--images` is a JSON array of `{ file, url, sha256, proves, receiptId }`, one per image the body shows. The verb
derives it: each screenshot slot's address must match an upload receipt `github attach upload` wrote
([attachments](attachments.md)); an address none names is refused, so a picture reaches a description only through
the image check. `--evidence` files are the records an act credited to the owner rests on.

`--branch`, required, names the head branch, never `--head`'s commit, and is refused unless `refs/heads/` or `refs/remotes/origin/` holds it at that commit (`HEAD_BRANCH_NOT_AT_HEAD`): a unit carry reads only a receipt recorded on it ([the ledger](description-review-ledger.md#a-passed-units-verdict-carries-into-the-next-review)).
When a fleet-finding row claims it (the finding gate's three exact matches), `evidence/` opens with
`01-fleet-finding.json` (`src/outbound/github/descriptionFindingEvidence.ts`): the origin, an agent as observer, the
registered day and how many records the row cites. That record is sufficient evidence that the observing agent saw
and registered the problem on `registeredOn`: for that problem it supports `by: agent` with `on` equal to
`registeredOn`, which is what an agent's seen day means on such a branch ([badges](pr-badges.md#what-each-derived-phrase-claims)).
It supports no other day and nothing else the body says about the run. It carries fixed fields only, never a string
the row's author wrote, so no session id or state-home path reaches the packet.

## What the reviewer reads

`review-prepare` commits a packet repository whose head commit adds the README stating the six questions, `rules/`
(the six written rule files below), the change set, `evidence/` and the description itself, so the diff a reviewer
is bound to carries all of it. The layout, the schemas a review binds to, and the README section naming the pull
request's own repository: [the packet](description-review-packet.md).

The six questions, one property (`pr-description-review`) the review must answer exactly:

1. Does every claim match the change set and the image it cites?
2. Is any act credited to the owner without a record in `evidence/`, or is any prose written as I or we?
3. Does anything in the text or an image identify a person, an account, this machine or a secret?
4. Is anything a reader could disagree with hidden below the fold?
5. Do a unit's own words break any ruling in `rules/`?
6. Does a unit's place in the description, or its relation to another unit, break any ruling in `rules/`? The packet
   README lists those rulings word for word.

**The pull request's own repository's exact address is never a check 3 failure**: naming that `owner/name` with an
edge the write gate admits is expected, a fork naming its own included; the address with any other edge, or its
owner standing alone, is judged like any other string. Its name standing alone passes where it names the software
the repository builds (the product in prose, the binary, a command line or code span starting with it), since whether a word is
private is the write gate's question, never the reviewer's. No other repository or account is covered ([the packet](description-review-packet.md#the-pull-requests-own-repositorys-exact-address-is-never-a-check-3-failure)).

**A review accounts for every check of every unit, never the first hit.** Its `evidence` is a ledger answering all
six checks for each title, body line, comment and image in `description/units.txt`, as
`<unit id> 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- <why>`; one that misses a unit or a check is INCOMPLETE, no verdict,
with one retry over the same packet ([the ledger](description-review-ledger.md)). Fix every broken unit before
preparing again. A later pass may still find more: recall per pass is below 1. A check an earlier review passed on
an unchanged unit can carry into the next receipt
([which checks, and when](description-review-ledger.md#a-passed-units-verdict-carries-into-the-next-review)).

The written rules are `pull-requests.md`, `composing-a-body.md`, `pr-badges.md`, `self-review.md` and
`attachments.md` in this directory, plus `.claude/rules/area-outbound.md`, hashed as `rulesSha256`. On this source
repository they are read at the head under review, by the commit the change digest resolved, so a pull request
that edits a rule is judged against the edited text; any other repository reads the installed build's copies. A
rule absent at that head (deleted or renamed) refuses as `RULE_ABSENT_AT_HEAD`, never falling back to the installed
copy, and the packet README names which tree `rules/` came from, without its ref or commit, so a rebase leaves the
README's bytes alone (`src/outbound/github/descriptionReviewRules.ts`). `pr-badges.md` is there because the badges are derived: the README tells the reviewer to read each
derived phrase by the meaning that file gives it and judge the typed field behind it. `unrecorded` is honest,
never an attribution failure, on `problemSeen.by` and on a proof slot's `runBy` alike, so a credit the record
cannot support is fixed by switching it to `unrecorded`; a slot left a reason is the landing hold's to refuse
([pull-requests](pull-requests.md)), never a description violation.

**When `github attach upload` is closed on the preparing install** ([attachments](attachments.md#attach-upload-is-closed-until-the-owners-ruling-permits-it)),
the README adds a section saying no picture can be attached, that proof saying its picture stays local is an honest
reading but no filled slot, that the fix to name is a `quote` of the run's own terminal or journal output on a scratch home, and never to ask the author for a picture (`ATTACH_UPLOAD_CLOSED_SECTION`,
`src/outbound/github/descriptionReviewPacketReadme.ts`). A reviewer told by `attachments.md` alone to attach a
terminal-shot picture is how a seat uploaded one against the owner's rule. The README is not in `rulesSha256`; the
packet's head commit holds it, inside the diff a review is bound to.

## What a receipt binds

`review-record` resolves the id (a Codex pass first, then a Claude fallback receipt), proves the review judged
this packet — its base and head commits, a diff that reproduces from them, the exact property — and stores ONE
receipt under the digest of the manifest: repository, base branch, title, body and both comment-set digests (the inline comments the write posts, and every comment already on the pull
request, so an update of an open pull request owes a fresh pass even when its body was cleared before it opened), every image's
`{ url, sha256, proves, receiptId }`, `rulesSha256`, `changeDigest`, and `evidenceSha256`, the digest of every
`--evidence` file (and the fleet-finding record) at its packet path (`src/outbound/github/descriptionReviewEvidenceDigest.ts`).

Evidence is bound because check 2 reads it: a packet whose only change is a new or amended evidence file is a new
packet, so `review-prepare` builds it rather than refusing `ALREADY_REVIEWED`. A write never sees the evidence, so it
matches the NEWEST receipt over exactly what it sends, whatever evidence each read
(`src/outbound/github/descriptionReviewWriteMatch.ts`): a newer BROKEN refuses rather than reaching behind it, and a
newer CLEAN over repaired evidence supersedes an older BROKEN. Finding it reads the whole receipt store strictly, so
any stored receipt that does not read refuses every write until it is moved aside, so a receipt is written whole or
not at all (staged, then hard-linked into place); a receipt from before evidence was bound still opens the write it
covers.

`review-prepare` first records every concluded earlier pass on the branch, BROKEN included, a line each (`--json`:
`priorRecordings`; [the ledger](description-review-ledger.md#a-passed-units-verdict-carries-into-the-next-review)).
It names one of this description left unrecorded (`descriptionReviewUnrecorded.ts`, `notices`), and unreadable ones.

`changeDigest` is the sha256 of the ordered tree delta between the merge base and the head
(`src/outbound/github/descriptionChangeDigest.ts`): status, both modes, both blob ids and the path of every
entry, binaries included, renames counted as a delete plus an add. A pure rebase onto a base that moved
elsewhere keeps it; a content edit, a rename, a mode-only change, a swapped binary, or a base change to a path
the branch also touches moves it. Real-git witnesses:
`src/__tests__/subprocess/outbound/github/descriptionChangeDigest.test.ts`.

## An unchanged description is not reviewed again over an immaterial change

A write no receipt covers exactly may ride the NEWEST receipt over the same description: every input but
`changeDigest` byte-identical, cited evidence set aside, and that receipt CLEAN. It rides when a schema-7 receipt's reviewed patch is the
same edit over a base a rebase moved, or failing that, when the change set moved only in Markdown outside the judged
trees that no claim names, the one route with a stated blind spot. Each route, what it prints and when it refuses:
[carrying a review](description-review-carry.md).

**The residue: a force-push mid-write.** `pr update` checks the receipt against the head it just re-read, but
GitHub has no PATCH conditional on the head, so a push landing between that check and the PATCH cannot be
refused. It is SEEN: the PATCH response carries the head it landed on, and a different one prints a warning
naming both commits (`src/cli/commands/github/updateSend.ts`, `patchAndConfirm`). Review the description again. Whether a receipt still carries after a rebase or a rule change is asked read-only, before writing: [`github pr review-status`](description-review-status.md).

## What a finished review leaves behind

`review-record` removes the preparation it just recorded, and its snapshot pool, unless a live review holds the pool;
`github pr review-reap` counts what earlier reviews left, and `--apply` removes it: [the reap](description-review-reap.md).

## A fresh reviewer, and what that proves

- **Codex** is fresh by construction: it runs its own thread and writes the verdict; recording copies it.
- **A Claude fallback review is recorded by the session that took it**, so `review-record` refuses one when
  that session is the one that prepared the packet, or when either session cannot be named
  (`CLAUDE_CODE_SESSION_ID` / `CODEX_THREAD_ID`). Residue: a session id is read from the environment and
  compared as an opaque value, so this catches a writer reviewing its own description, not a process that sets
  another session's id.

## Counting — its own lane

**One review per distinct packet.** A second `review-record`, or a second `review-prepare`, over a packet that
already has a receipt is refused, CLEAN or BROKEN; a new pass is owed only when the title, body, comments (its own or the pull request's existing ones), images,
rules or change set changes, and a change set moving only as the carried case allows owes none. The packet is its own repository, so these passes never touch the PR branch's
`codex-review-pass-cap` count or the code review floor `codex status --check` reads: the code's two Codex passes
are unaffected, and neither lane spends the other's budget.

A BROKEN receipt keeps the write shut: fix the description, prepare again, review again.
