# The evidence ledger — a description review accounts for every unit it read

Child of [description review](description-review.md). Asked in words to list every violation, a reviewer still
came back with one new finding per pass over unchanged body bytes: one pull request took twelve passes, and nothing
could tell an answer that read the whole description from one that stopped at its first hit. So reading all of it
is a checkable claim, not an instruction.

## The units

A schema-5 packet commits `description/units.txt` (`src/outbound/github/descriptionReviewUnits.ts`), one line per
unit, its id, a tab, then the text as a JSON string:

- `title:1`, the title;
- `body:<n>`, each non-blank body line by its real 1-based line number;
- `comment:<k>`, the k-th entry of `description/comments.json`;
- `image:<k>`, the k-th entry of `description/images.json`.

The three files are built from the same ordered arrays, so an id always names the entry a reviewer opens.

## The ledger, and what makes an answer INCOMPLETE

The answer's `evidence` is one line per unit, any order (`src/codex/reviewEvidenceLedger.ts`):

```text
<unit id> ok
<unit id> broken <check 1-5> <why>
```

as in `body:7 broken 5 two facts in one sentence`; `broken check 5 …` parses the same. The verdict must agree: BROKEN exactly when some line is broken. A ledger that leaves a unit out, names one twice,
invents one, or disagrees with its verdict is **INCOMPLETE, and is no verdict at all**: every problem is listed at
once, no receipt is written, the packet is kept, and the pass is not spent. `review-prepare` prints both the
`codex review` and the `review-fallback prepare` with `--evidence-units-file <packet>/description/units.txt`, and the
description property refuses to run without it, alone and inline, before any spend.

## One retry, over the same packet

Both reviewers share one attempt register under `$SLOPWEAVER_HOME/orchestration/review-attempts/`, keyed by the diff's
sha256 and the property id (`src/codex/reviewAttempts.ts`, `src/codex/reviewAttemptStore.ts`). The key carries no
pass id, so `r2` over the same bytes is the same question. A packet is asked at most twice:

- an INITIAL attempt;
- one INCOMPLETE-RETRY, admitted only after the initial came back INCOMPLETE and only with
  `--retry-after-incomplete <that attempt's id>`, over the byte-identical packet.

A verdict is final, a second INCOMPLETE spends both, and a concurrent attempt is refused as running. A pass that
produced neither a verdict nor an INCOMPLETE (a transport fault, a cap, a timeout, an answer failing the shared
shape) releases its slot, and so does a Codex claimant that died, judged by pid and start stamp. After both
attempts, a changed description is a new packet.

## Bound to this packet at record

`review-record` re-checks the ledger against the packet's own committed `description/units.txt`
(`src/outbound/github/descriptionReviewRecordChecks.ts`), so a review run over another packet's units, or a shortened
list, refuses as `REVIEW_WRONG_PACKET` rather than recording a verdict over units it never named. A Codex pass that
came back INCOMPLETE refuses as `REVIEW_INCOMPLETE`, naming the retry flag.

## Schemas

`review-prepare` writes schema 5 only. A schema-4 packet already prepared is never rewritten under a session holding
it: it stays reviewable against the legacy property with free-form evidence, owes no ledger, and its receipts still
carry. Only a schema-5 receipt carries the [comment history](description-review-history.md) case.

## Residue, stated

- The register settles a review run over the WRONG units file as conclusive, so it takes no retry, and
  `review-record` then refuses it as the wrong packet: prepare again.
- A fallback request prepared and never recorded holds its slot, so that packet takes no further attempt.
- A Codex claimant killed after its answer streamed but before it settled re-opens the slot; the pass's artifact
  still records what it said.
- A ledger proves every unit was NAMED, not that each was read well: a line can say `ok` over a unit it skimmed.
