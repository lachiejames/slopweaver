# The disk floor — `HOLD on disk`

## Two disk limits, calculated from each machine

The fleet judges the volume holding `$SLOPWEAVER_HOME` by two limits in `df`-available GB, **calculated from that
volume's size on every reading** (`src/live/machine/diskLimits.ts`), as the owner ruled — never asked
at setup, adjustable later:

- **The seat HOLD**: the smaller of 8% of the volume and a **5.6 GB seat tree each for the 6-seat boots burst and
  the next seat** (7 × 5.6 = 39.2 GB), rounded up, never under one seat tree. 40 GB on the 494.4 GB volume and on
  anything larger; 21 GB on a 256 GB one, where the clause says a full burst is not reserved.
- **The RECLAIM floor**: 15% of the volume, rounded up, never under the hold. 75 GB on the 494.4 GB volume, 150 GB
  on 1 TB. The gap before the hold — 35 GB here, room for six seat trees — is where the prune runs before seating
  stops.

`slopweaver machine disk-limits` prints both with the arithmetic behind each. `machine disk-limits set --hold-gb <n>
--reclaim-gb <n>` records the owner's own two numbers for THIS volume, and `clear` removes them. A setting read on a
volume of another size — a state home carried to a new Mac — is kept, reported and NOT applied, so a limit chosen for
one disk never governs another. A setting file that will not read resolves NO limits rather than calculated ones: no
hold, no threshold prune, no unrelieved verdict, and every surface says why.

```text
HOLD on disk (disk 39.9 GB free (df, Finder shows at least this), hold below 40 GB — room for a 5.6 GB seat tree each for the 6-seat boots burst and the next (39.2 GB, within 8% of this 494.4 GB volume), rounded up; run slopweaver worktree prune --apply)
```

A unit test reddens if a larger seat tree or boots hold ever makes the calculated hold too small for the seven trees
its clause claims.

## Why it reserves only what has not grown yet, and why it should never fire

A disk 85% full with 150 GB free in Finder is no reason to hold. The question the hold answers is "would the next
seats bring the disk dangerously close to full? if so, do not spawn them until the cleanup has finished",
so the floor reserves only growth that has not happened yet. **A live session's tree is already inside `df`'s
used space**, so it is never reserved again: the floor that did reserve one per live session held 53 sessions at
308 GB with 262.5 GB free. What can still grow fast is the seats about to start, and the `boots` hold
(`src/live/machine/recentBoots.ts`) stops seating after six inside its window, so a burst is six trees; the next
seat makes seven. The seat tree is the largest measured (`du -sk`: acme-admin trees at 4.5, 5.3 and 5.5 GB, a built
tree of this repository at 3.1 GB, an unbuilt one at 0.28 GB).

**The residue, stated:** a live tree that has not installed yet can still grow by up to 5.6 GB later, and this
floor does not model that. Noticing disk falling from ANY cause, and investigating what is eating it, is the
second layer below, not this number.

The `worktree-prune` triggers ([operations](../../../docs/worktree-prune/operations.md#two-triggers-and-neither-waits-for-a-supervisor-pass))
are what keep the volume from ever getting near it, so the fleet should never hold on disk. **Free disk is never
under the reclaim floor for long.** Any production disk read under the reclaim floor backgrounds
`worktree prune --apply --if-idle` the moment it is read (except on an UNRELIEVED disk still at or above this hold,
below), and the first tool call of each hour fires the hourly row, neither waiting for a chair's tick. The prune
floor is the higher of the reclaim floor and this hold (`src/worktree/pruneFloor.ts`), so a disk this floor holds is
always one the prune is already reclaiming. Crossing the reclaim floor starts a prune, unless the disk reads
unrelieved, and holds nothing. Every surface says the free GB and the floor, never a percentage: the verdict clause,
the Fleet page's hold line, the Capacity tile and the briefing's disk clause all read `diskHoldFreeGb` off
`machine capacity --json`, beside `diskReclaimFloorGb` and the structured `diskLimits`; a reading with no limits
carries neither number.

## Why `df`, never Finder

Finder's free figure is `df`'s available PLUS the APFS purgeable space, which macOS may never actually free.
So `df` is the floor a seat can count on, and Finder always shows at least as much: the hold fires no later
than Finder reaching the floor. Repro: `df -k "$SLOPWEAVER_HOME"`.

## What it stops, and what it does not

- **It stops** the chair's discretionary spawns that tick, the same as any hold
  ([sweep-contract.md](sweep-contract.md) step 8: `hold: true` holds every spawn), so the fleet never boots
  more seats into a disk that is filling. A `cmux spawn`, waited or not, meets the fleet spawn backoff, which never reads this floor
  ([machine-capacity.md](machine-capacity.md)).
- **It does not stop a `--wait`.** `machine capacity --wait` settles on a hold on `disk` alone (`holdBlocksWait`,
  `src/live/machine/recentBoots.ts`), and `cmux spawn … --wait` never reads the disk, because waiting frees no bytes.
- **The HOLD seats no investigation.** A hold on `disk` alone publishes no `capacity-hold`, opens no dispatch row
  and needs no `hold-rationale` ([load-dispatch.md](load-dispatch.md)), exactly as `boots` alone does
  (`NOT_STANDING`, `src/live/machine/capacityVerdict.ts`). An UNRELIEVED disk does, held or not — next section.

## The second layer — a disk the prune has not relieved seats an investigation

The owner's steer: two layers. The first is the deterministic prune above, which runs by itself. The second is
judgement: when the disk stays low anyway, something is wrong with the pruning, or something else is eating the
disk that the prune cannot see, and a visible session goes and looks. MEASURED, the gap it closes: five hours at
60–72 GB free, under a 100 GB reclaim floor, with a threshold prune relaunching every ~25 minutes, removing 0–2
trees a pass with 30 owed (pre-cut trees its salvage correctly refuses to publish), and nothing escalating.

`machine capacity --json` carries **`diskUnrelieved`**: free disk under the reading's reclaim floor now, AND the
prune log (`worktree-bundles/auto-prune.log`) holds a threshold launch, then a COMPLETE pass, then a later threshold
launch — the prune had its whole chance and the disk was still under the floor after it
(`src/worktree/pruneChance.ts`). No new number: the floor is the reclaim floor above. It is **never a hold**:
`holdSubjects` never carries it. On it, `machine watch --once` writes a `disk-unrelieved` dispatch and
seats ONE visible session whose brief leads with any-cause investigation; the signature is constant, so the
backoff doubles rather than reseating every reading, and a seat on that signature (`dispatch.diskUnrelievedCovering`)
is the only coverage that answers it — a CPU investigation is not looking at the disk. **The same reading stands
the threshold launch down** while free space is at or above the seat hold: another pass would re-scan the same
kept trees, so only the hourly row reclaims, and under the hold the threshold launches again
([operations](../../../docs/worktree-prune/operations.md#two-triggers-and-neither-waits-for-a-supervisor-pass)). The seat routes anything
needing the owner through the supervisor, the one session that files a floating note. **Its residue:** the log
records no reading above the floor, so a disk that recovered for a day and dipped again can witness off an old
launch on its first new one — one seat, which finds a prune already running.

## The remedy

Usually already running by the time a tick sees the hold: the tick's own `machine capacity` read launched it
(a disk under this hold launches even when unrelieved), and a second launch steps aside at the apply lock. `slopweaver worktree prune --apply`, run by the chair on the tick
that saw the hold, is the manual form, and it WAITS for a running apply rather than being refused by it —
[sweep-contract.md](sweep-contract.md) step 8 says how. What it removes, and why a cold tree on an open pull
request goes, is [the worktree-prune classes](../../../docs/worktree-prune/classes.md). It paces itself: one
tree at a time, at background priority, holding on a hot fseventsd and stopping at its budget, so running it
on a loaded tick is safe ([pacing](../../../docs/worktree-prune/decision-mechanics.md#paced-so-a-reclaim-never-takes-the-machine-down)).

Space outside the worktrees comes back only through [`machine free-disk`](free-disk.md): the owner's one-off
ruling on package caches, Docker's data file, the pre-setup copy and one unused app, each a
closed target with a dry run first. It is never the routine remedy for this hold; `worktree prune` is. Anything
outside those rules still needs the owner's yes before it is deleted.
