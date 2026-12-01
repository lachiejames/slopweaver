# The evidence ledger — a description review accounts for every check of every unit it read

Child of [description review](description-review.md). Asked in words to list every violation, a reviewer still
came back with one new finding per pass over unchanged body bytes: one pull request took twelve passes, and nothing
could tell an answer that read the whole description from one that stopped at its first hit. So reading all of it
is a checkable claim, not an instruction.

## The units

A packet commits `description/units.txt` (`src/outbound/github/descriptionReviewUnits.ts`), one line per unit, its
id, a tab, then the text as a JSON string:

- `title:1`, the title;
- `body:<n>`, each non-blank body line by its real 1-based line number;
- `comment:<k>`, the k-th entry of `description/comments.json`;
- `image:<k>`, the k-th entry of `description/images.json`.

The three files are built from the same ordered arrays, so an id always names the entry a reviewer opens.

## The ledger, and what makes an answer INCOMPLETE

The answer's `evidence` is one line per unit, any order, each answering all five checks in order
(`src/codex/reviewEvidenceLedger.ts`, shape `per-check-v2`):

```text
<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok
<unit id> 1:ok 2:ok 3:ok 4:ok 5:broken -- <why>
```

A line breaking any check ends in ` -- <why>`; an all-ok line carries no reason. The verdict must agree: BROKEN
exactly when some check on some line is broken. A ledger that leaves a unit out, names one twice, invents one, misses,
repeats or reorders a check, or disagrees with its verdict is **INCOMPLETE, and is no verdict at all**: every problem
is listed at once, no receipt is written, the packet is kept, and the pass is not spent. `review-prepare` prints both
the `codex review` and the `review-fallback prepare` with `--evidence-units-file <packet>/description/units.txt`, and
the description property refuses to run without it, alone and inline, before any spend.

## Why each check is its own answer, and what that does not promise

Five fresh passes over one unchanged description each came back BROKEN, and three units a pass marked `ok` were
flagged by a later pass with their bytes unchanged. Every pass named every unit. Two things let an `ok` be free:

- the review prompt framed the pass as a hunt for ONE counterexample, against the property's own every-violation
  clause, so a pass that found one had its verdict;
- one `ok` per unit answered five checks at once, so a check never asked looked exactly like one asked and passed.

So a ledger-contracted review runs under an audit frame instead (`ledgerAuditFrame`, `src/codex/prompt.ts`): every
check of every unit, keep going past the first violation, name every broken unit. A Codex pass reads it in its
prompt, a fallback session in what `review-fallback prepare` prints. Every other review keeps the counterexample
frame byte for byte, pinned by `src/__tests__/unit/codex/prompt.test.ts`.

**What stays true**: recall per pass is below 1, and a later pass may still find more. The grammar refuses a check
left out, unknown or out of order; one written `ok` but never asked still reads `ok`, and only the audit frame guards
that. It raises recall; it does not make one pass converge.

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
(`src/outbound/github/descriptionReviewRecordChecks.ts`), in the line shape the packet's own schema asked for, so a
review run over another packet's units, or a shortened list, refuses as `REVIEW_WRONG_PACKET` rather than recording
a verdict over units it never named. A Codex pass that came back INCOMPLETE refuses as `REVIEW_INCOMPLETE`, naming
the retry flag.

## Schemas

`review-prepare` writes preparation schema 7, whose property carries the per-check rule and a check 3 expecting the
pull request's own repository (`OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY`). A packet already prepared is never
rewritten under a session holding it, and each stays reviewable against the property it was prepared under:

- schema 6 binds the same per-check rule under the unqualified check 3 (`DESCRIPTION_REVIEW_PROPERTY`);
- schema 5 binds the one-verdict property (`UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY`) and its ledger is read as
  `unit-verdict-v1`, `<unit id> ok` or `<unit id> broken <check 1-5> <why>`;
- schema 4 binds the legacy property with free-form evidence and owes no ledger.

A fallback request frozen before the per-check shape carries no `evidenceLedgerShape` and is held to
`unit-verdict-v1`. The ledger is never stored in a receipt, so every receipt on disk reads exactly as before: the
receipt is schema 5 whichever packet it came from, and only it carries the
[comment history](description-review-history.md) case.

## Residue, stated

- The register settles a review run over the WRONG units file as conclusive, so it takes no retry, and
  `review-record` then refuses it as the wrong packet: prepare again.
- A fallback request prepared and never recorded holds its slot, so that packet takes no further attempt.
- A Codex claimant killed after its answer streamed but before it settled re-opens the slot; the pass's artifact
  still records what it said.
- A ledger proves every check of every unit was ANSWERED, not that each was asked well: a line can say `ok` over a
  check it skimmed.
