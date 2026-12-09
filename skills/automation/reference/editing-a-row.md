# Editing a definition row — `automation edit`, never a file

A definition is a row in the store's `recipe-definitions` register. The retired `live/recipe/definitions/<id>.json`
was imported once and an edit to it changes nothing, so every change a hand edit of that file used to make is one verb:

```bash
slopweaver automation edit <id> --set 'params.question="<the rewritten question>"' --dry-run
slopweaver automation edit <id> --set 'cadence="0 9 * * 1-5"' --set params.shots=true
slopweaver automation edit <id> --unset params.postTo
slopweaver automation edit <id> --set 'hold={"reason":"<why>","askedIso":"<when>","clearedBy":null,"placedBy":{"anchor":"talk:<turnId>","words":"<their words>"}}'
```

`--set <field.path>=<json>` writes one field, creating a missing parent object; the value is JSON, so a string is
quoted. `--unset <field.path>` removes one. Both repeat. The row is read, every change applied to its RAW document (a
field this build does not know is kept), the WHOLE row checked by the reader the store's import runs, the changed
fields printed before and after, and then written by ONE compare-and-set on the revision read. `--dry-run` stops at
the print and takes no lock.

## What a generic edit refuses, and where each goes

| Field                       | Written by                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `enabled`                   | `automation enable` or `disable`, on the owner's words checked against their record                          |
| `channelApprovals`          | `--approve-channel <c>` on an anchor, `--revoke-channel <c>` ([the DM page](the-owners-dm-not-a-channel.md)) |
| `hold.clearedBy`            | `--clear-hold` on an anchor ([holds](holds.md#lifting-one))                                                  |
| `hold.finding`              | the store, when a firing fails; it lifts when the finding settles                                            |
| `recipeId`, `schemaVersion` | nothing: the row's key and the build's version                                                               |

The anchor is `--run-slug <the row the owner answered>` or `--dm-channel <their bot DM> --ts <the message ts>`, the
same two arms the stored field takes, each strict and each field non-blank — an anchor, not an authentication. A
generic edit may still place a hold, reword one or write its `placedBy`: each only ever holds a row. It may not drop
a hold that stands.

## Refusals

An edit the reader refuses names the field (`cadence: …`, `channelApprovals.0.runSlug: …`). Another write landing
between the read and the write is `REVISION_CONFLICT`, never retried: run the edit again to judge the row as it
stands. A store that does not answer is `STORE_UNAVAILABLE`, with no file read in its place. An edit asking for what
the row already says prints `already reads as asked` and writes nothing.
