# Description review schemas — which property each packet asks, and which receipt its review writes

Child of [the evidence ledger](description-review-ledger.md): the property each preparation schema asks, and the
receipt schema its review writes.

## Preparations

`review-prepare` writes preparation schema 11, recording the required `--branch` as `headBranch`. Its property is
schema 10's: six checks of each unit and the four per-sentence rulings of each listed sentence
(`SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY`), read as `sentence-audit-v4`. A packet already prepared is never
rewritten under a session holding it, and each stays reviewable against the property it was prepared under:

- schema 10 binds the same property with no head branch, so its review carries nothing;
- schema 9 binds the six checks alone, under a check 3 expecting only the pull request's own repository's exact
  address (`EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY`, [the packet](description-review-packet.md)),
  read as `six-check-v3`;
- schema 8 binds the same six checks under a check 3 expecting the repository's owner or name standing alone as well
  (`SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY`), read as `six-check-v3`;
- schema 7 binds five checks and a check 3 expecting the pull request's own repository
  (`OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY`), read as `per-check-v2`;
- schema 6 binds the same per-check rule under the unqualified check 3 (`DESCRIPTION_REVIEW_PROPERTY`);
- schema 5 binds the one-verdict property (`UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY`) and its ledger is read as
  `unit-verdict-v1`, `<unit id> ok` or `<unit id> broken <check 1-5> <why>`;
- schema 4 binds the legacy property with free-form evidence and owes no ledger.

## Receipts

A fallback request frozen before the per-check shape carries no `evidenceLedgerShape` and is held to
`unit-verdict-v1`. A review of a schema-11 packet writes receipt schema 8: its ledger, its `headBranch`, and the
evidence of the patch its reviewer read, the patch identity (`patchIdentitySha256`, its file headers and +/- lines
with hunk positions and context dropped) and the paths it changes as binaries. A review of a schema-8, 9 or 10 packet
writes receipt schema 7, the same shape with no branch, naming that packet schema as its `preparationSchemaVersion`,
carrying nothing and saying why (`packet schema N records no head branch; prepare it again to carry`). A schema-6
receipt (a schema-8 packet's, without the patch evidence) and a schema-7 one still read, and still open the exact write
they reviewed; neither is ever a unit source. A review of any older packet writes receipt schema 5, with no ledger.
Receipts 5 through 8 all carry the [comment history](description-review-history.md) case.
