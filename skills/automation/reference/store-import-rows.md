# The nightly store import rows

Two declared rows copy fleet state into the store before the 03:00 backup dumps it. Both are `read-write` on
`local-atlas`, `onMissed: "backfill"`. Their place among the other declared rows: [declared rows](declared-rows.md).

## The whole-fleet import

`store-import-fleet-nightly` (`30 2 * * *`) runs `store import-fleet` in the tick, every leg, half an hour before the
03:00 backup dumps the store. It is what makes a restore on another machine bring back last night's board, run
journals, boot files and Claude auto-memory rather than whatever was last imported by hand
([new machine](../../../docs/store/new-machine.md)). A file the memory or authored leg refuses as a credential makes
the run exit 1 while every other row still lands; that is recorded against the row, and a row that keeps running is
not `recipe-stopped`'s card. The row never carries `--adopt-unmatched-door-lines`: a door line appended after the
import marker is a one-shot operator repair, `store import-fleet --only door --adopt-unmatched-door-lines`, never a
schedule ([why](../../../docs/store/fleet-state-and-measurements.md)).

## The memory-only import

`store-import-memory-nightly` (`0 2 * * *`) is declared OFF and runs `store import-fleet --only memory`: the
auto-memory mirror and the `memory-deindexed-*` directories into the store, and no other directory — the leg lists
the home's top level and never enters `talk/`. It is how memory reaches the nightly backup while the whole-fleet row
is off; an install turns it on with `automation enable`. Its 02:00 slot is half an hour before the whole-fleet row,
so the two never run together, and with both on the memory files are read twice a night into the same
content-addressed rows, writing nothing the second time.
