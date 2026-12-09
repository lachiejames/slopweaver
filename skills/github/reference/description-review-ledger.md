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
- `image:<k>`, the k-th entry of `description/images.json`;
- `<unit id>#<n>`, the n-th sentence of a title, body or comment unit, listed directly under it
  (`src/outbound/github/descriptionReviewSentences.ts`). A badge's hover counts as a body line's sentence, less
  a derived opening such as `The problem wasn't captured:` or the seen hover's `Seen <day>:`: the renderer wrote it, so
  the sentence listed is the author's words alone, still judged in full (`REASON_HOVER_PREFIXES` and
  `SEEN_HOVER_OPENING`, `src/outbound/github/tooltips.ts`). A heading or
  code fence has none, and neither does an image.

The three files are built from the same ordered arrays, so an id always names the entry a reviewer opens. The packet
does the sentence split, so a reviewer judges sentences and never has to find them.

## The ledger, and what makes an answer INCOMPLETE

The answer's `evidence` has one line per id, in any order (`src/codex/reviewEvidenceLedger.ts`, shape
`sentence-audit-v4`). A unit's line answers all six checks in order. A sentence's line gives its fact count, then
answers the four per-sentence rulings:

```text
<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok
<unit id> 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- <why>
<unit id>#<n> facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok
<unit id>#<n> facts:0 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok
<unit id>#<n> facts:2 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- <why>
```

`facts:0` is the count for a fragment the split lists but which claims nothing, such as a fold label. It is kept as
written, so a sentence miscounted as zero stays visible in the ledger. The grammar checks only that the count agrees
with `one-fact`; whether the count is right stays the reviewer's judgement.

`one-fact` is broken exactly when `facts` is above 1. A broken `one-fact` must break its unit's check 5. A broken
`mechanism-last`, `taxonomy` or `arithmetic` must break its unit's check 6. The packet's `README.md` quotes each
ruling and states the fact-counting test (`perSentenceRulingsSection`).

Check 5 is a ruling in `rules/` that a unit's own words break. Check 6 is a ruling about a unit's place in the
description or its relation to another unit. The packet's `README.md` lists the check-6 rulings word for word
(`PLACEMENT_RULINGS`, `src/outbound/github/descriptionReviewPacketReadme.ts`), so filing a ruling under 5 or 6 is a lookup.

A line breaking any check ends in ` -- <why>`; an all-ok line carries no reason. The verdict must agree: BROKEN
exactly when some check on some unit line is broken. A ledger is **INCOMPLETE, and is no verdict at all** when it
leaves out an id, names one twice or invents one. The same holds when it misses, repeats or reorders a check, when a
sentence line disagrees with its fact count or its unit, or when the ledger disagrees with its verdict. Every problem
is listed at once, no receipt is written, the packet is kept, and the pass is not spent. `review-prepare` prints both
the `codex review` and the `review-fallback prepare` with `--evidence-units-file <packet>/description/units.txt`, and
the description property refuses to run without it, alone and inline, before any spend.

## Why each check is its own answer, and what that does not promise

Over five passes on one unchanged description, a later pass flagged three units an earlier one marked `ok`. Two things let an `ok` be free:

- the review prompt framed the pass as a hunt for ONE counterexample, against the property's own every-violation
  clause, so a pass that found one had its verdict;
- one `ok` per unit answered five checks at once, so a check never asked looked exactly like one asked and passed.

So a ledger-contracted review runs under an audit frame instead (`ledgerAuditFrame`, `src/codex/prompt.ts`): every
check of every unit, keep going past the first violation, name every broken unit. A Codex pass reads it in its
prompt, a fallback session in what `review-fallback prepare` prints. Every other review keeps the counterexample
frame byte for byte, pinned by `src/__tests__/unit/codex/prompt.test.ts`.

The same thing happened one level down. Every pass over one description came back BROKEN. Three walkthrough
comments that three passes marked all-ok then failed "One fact per sentence" in the fourth, with their bytes unchanged.
One `5:ok` answered every sentence of the unit at once. The passes also read the rule at different strictnesses:
three read "X, and Y" as one fact and the fourth read it as two. So a schema-10 packet lists each sentence, and its
ledger answers each one with a fact count under the test `README.md` writes down. A walkthrough comment is also held to
the fold's packing rules before any review runs ([self-review](self-review.md)).

**What stays true**: recall per pass is below 1, and a later pass may still find more. The grammar refuses a check or
sentence left out, unknown or out of order. One written `ok` but never asked still reads `ok`, and only the audit frame
guards that. A fact count is still the reviewer's judgement, so two passes can still count one sentence differently.
The written test narrows that gap and does not close it.

## One retry, over the same packet

Both reviewers share one attempt register, the store's `codex_review_attempt` table, keyed by the diff's sha256 and
the property id (`src/codex/reviewAttempts.ts`, `src/codex/reviewAttemptStorePort.ts`). The key carries no pass id,
so `r2` over the same bytes is the same question; an unreachable store refuses. A packet is asked at most twice:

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

## A passed unit's verdict carries into the next review

A fresh reviewer re-judges every unit, and its recall wobbles over identical bytes. Measured: one pull request's fourth
review passed the one reworded sentence and failed two units unchanged since the third review, which had passed
both. So `review-record` on a schema-11 packet carries a check forward (`src/outbound/github/descriptionReviewUnitCarry.ts`).
The receipt stores unit lines only, because each sentence's breaks already sit in its unit's checks 5 and 6:

- **Every pass is recorded, BROKEN included**, and only a stored receipt is a source. Measured over one day: all 18
  BROKEN passes went unrecorded, so no pass had a source. So `review-prepare` first records each concluded earlier pass
  on the branch, oldest first, via the attempt register (`prDescriptionReviewAutoRecord.ts`); one older than a receipt
  already there is left alone as superseded, since recording it would rank it newest.
- **The source is on the same head branch first.** Only a schema-8 receipt is a source, because it is the one schema
  recording the head branch its packet was prepared for (`review-prepare --branch`, required, refused unless that
  branch is at the head commit, so a label cannot pick another branch's receipts). A source must name the
  fresh review's branch exactly, case included. Measured: with two branches under review in one repository, a branch's
  second pass broke a comment byte-identical to one its own earlier receipt held all ok, because another branch's
  receipt, recorded ten seconds before, was the newest and held no unit with that text. A renamed branch, and a
  schema-6 or schema-7 receipt, is never a source: nothing stored proves the continuity, so a fresh review establishes it.
- **Then the same rules**: the ONE newest earlier schema-8 receipt on that branch with the same packet schema,
  the same `README.md` bytes, the same repository and the same `rulesSha256`
  (`src/outbound/github/descriptionReviewUnitCarryEvidence.ts`). No older source is searched. It is then classified
  as **same evidence** or **same rules only**. Same evidence means a manifest equal in every field but the title, body,
  outgoing comments and existing comments digests, its cited evidence (`evidenceSha256`) included. The existing comments match on the same digest, or once the push posted
  the round the source read as outgoing: exactly one new GitHub review reproduces it
  ([posted round](description-review-history.md#a-change-only-in-the-comments-carries-the-clean-review)), the fresh
  write posts none, and every other comment hashes to the source's own digest. That last test is exact equality, never
  the history-only leniency, so a comment edited and then resolved still refuses. The receipt binds the patch its reviewer read (`reviewedPatch`), so its change
  digest is compared through that patch instead: the same edit over a base a rebase moved is the same evidence
  (`src/outbound/github/descriptionPatchEvidence.ts`).
- **A unit matches** by kind and byte-identical text, since a body line's number moves when a line above it changes.
- **Each check names what it depends on** (`SIX_CHECK_CARRY_DEPENDENCIES`, `src/outbound/github/descriptionReviewCarryDependencies.ts`):
  - **Check 3, privacy, never carries.** A fresh privacy finding on old text always stands.
  - **Check 5** (a ruling the unit's own words break) carries whenever the unit is unchanged. From a source under the
    same rules only, it also needs the same unit id, so a sentence moved to another line never inherits a rules verdict.
  - **Checks 1 and 2** (a claim against the change set, an act credited to the owner) carry for an unchanged unit,
    from a source over the same evidence only. Check 1 once also needed no unit changed at all, and measured on one
    branch's eight passes that left every one BROKEN: each pass reworded the unit it was fixing, and check 1 on the
    units it left alone was re-judged and flipped.
  - **Check 4** (the fold) carries only from a source over the same evidence and only when no unit changed at all.
  - **Check 6** (place or relation) carries when no unit in its section (a `## ` body section, the title, one comment)
    changed; the badges-and-explainer section, `Checks` and images when none changed (`descriptionReviewUnitSections.ts`).
- **Each check is held on its own.** A source holds a check on a text when every unit with that text answered it ok,
  so a unit the source broke on check 5 still carries its check 2. Nothing carries for a changed or new unit.
- **The blind spot, stated**: a ruling an earlier CLEAN pass missed on byte-identical text at the same id rides that
  pass, and a reviewer filing an evidence or cross-unit break under check 5 makes it carry.
- **A later failure blocks that check**: a receipt recorded after the source, on the same head branch, in the same
  repository and packet schema, that failed a check on that text stops that check carrying, whatever evidence that
  receipt read. Another branch's failure never blocks it.
- **The write's carries are not branch-scoped.** The whole-description carry, the comment carry and the materiality
  carry each match the exact description bytes being written, so another branch's receipt cannot stand in for them
  the way it stood in as the newest unit source.

The receipt stores the effective ledger and verdict, plus the fresh verdict and every override with the fresh reason
it replaced. `review-record` prints one `carried` line per override.

The carry reads the store through `readUnitLedgerReceipts` (`src/outbound/github/descriptionReviewReceiptListing.ts`):

- **Skipped**: a file that parses as a JSON object whose top-level `schemaVersion` is an integer below 8. It records
  no head branch, so it can be neither a source nor a later failure.
- **Still blocking**: any other file that does not read. That is one that does not parse, is not an object, carries
  no integer `schemaVersion`, claims a schema above 8, or claims 8 and fails its shape or hash (an empty or missing
  `headBranch` included). Then nothing carries: the fresh verdict stands, and `review-record` says why.

## Schemas

`review-prepare` writes preparation schema 11 (the required `--branch` as `headBranch`), whose review writes receipt
schema 8. Every older preparation and receipt schema, the property each asks and what each carries:
[schemas](description-review-schemas.md).

## Residue, stated

- The register settles a review run over the WRONG units file as conclusive, so it takes no retry, and
  `review-record` then refuses it as the wrong packet: prepare again.
- A fallback request prepared and never recorded holds its slot, so that packet takes no further attempt.
- A Codex claimant killed after its answer streamed but before it settled re-opens the slot; the pass's artifact
  still records what it said.
- A ledger proves every check of every unit was ANSWERED, not that each was asked well: a line can say `ok` over a
  check it skimmed.
- The same words under another kind are another unit, so a title the source failed never stops a body line with
  those words carrying.
- A listed receipt file the carry cannot open at read time, a dangling link included, is treated as absent, as the
  strict reader already does.
- A reviewer filing a cross-unit break under check 2 or 5 makes that break carry; under check 3 it never does, since
  check 3 never carries. A check-6 ruling filed under 5 is the named case. The `README.md` list keeps it rare, and nothing at record can see the misfiling.
- Check 1 carries on an unchanged unit after a neighbour changed, so a neighbour's edit giving its "this" a new
  referent is not re-read. Check 3 never carries, so a reviewer re-sampling privacy on the same bytes can still flip
  a verdict: one pull request's last flip was exactly that, a bare product name.
- Auto-record runs only at `review-prepare`: a pass concluding after that scan waits for the next one, and a Claude
  fallback pass stays the reviewing session's to record.
- A carried check 5 still overrides a fresh `one-fact` break on an unchanged unit. The carry trades a late finding on
  unchanged bytes for convergence, and it is kept on purpose. The sentence lines make the fresh break visible in the
  pass's artifact, and they do not make it stick.
