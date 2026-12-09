# `console-sync-failed`: one card keyed by the last failure to arrive, across the store and one file

A refresh the console started that failed lands in the store's `console-sync-failures` ledger, or, when the store
refuses the row (none selected, one off this machine, or one not answering), in the home-root fallback file
`console-sync-failure-append-failures.jsonl` with the error it refused with. The console writes both itself
(`site/lib/consoleSyncFailureAppend.ts`, the insert in `site/lib/consoleSyncFailureStore.ts`), because the failure can
be a verb that would not start; the monitor reads both (`src/live/consoleSyncFailureStore.ts`,
`src/monitor/consoleSyncFailed.ts`). The fallback file is the record of a refusal, never a read fallback: a ledger the
store will not read is the reading's blind spot, and the retired `live/console-sync-failures.jsonl` is imported once by
the first read and never read again.

- **One subject** covers every failure inside 24 hours, keyed by the last to ARRIVE across both records, so each new
  failure re-cuts the card. A refused failure cards exactly as a kept one, its refusal named on the first detail line.
- **A damaged line is counted, never fatal**, and an unreadable record is the reading's blind spot while the other
  still holds a recent failure. With no recent failure and damage or an unreadable record, the reading is
  `unmeasurable`.

## Ordering the two records

Each record is in arrival order on its own: the ledger in `seq` order, the file in line order. Across the two, the
order is the console's clock — start plus run time, a tie taking the refused row as the later — because a store ledger
and a file share no position a row could record for the other.

**The residue, stated.** A clock stepped back between two failures can misorder those two across the records. A row
the console inserts before the CLI's first read takes a lower `seq` than the history that read imports.
