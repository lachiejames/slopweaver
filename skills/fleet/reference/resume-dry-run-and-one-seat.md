# `fleet resume --dry-run` and `fleet resume <seat>`

A bare `fleet resume` reseats every resumable seat at once. Two narrower shapes exist so nobody has to run that to
find out what it would do, or to bring back just one seat.

```bash
slopweaver fleet resume --dry-run            # what a whole pass would reseat, hold and refuse — acting on nothing
slopweaver fleet resume --dry-run <seat>     # the same, narrowed to one seat
slopweaver fleet resume <seat>               # a real pass that reaches ONLY that seat
```

Both run inside a cmux tab, as the whole pass does: cmux refuses any client it did not start.

## What a seat name is

A name picks exactly one seat out of the preview's chair and workers:

- `supervisor` — the chair, whether its pin is a cmux tab or an app session;
- a cmux worker's board slug (the handover doc its ledger row pairs to), or its exact `workspace:N` ref;
- an app worker's board slug.

A name that matches no seat exits `3` and lists every seat that could have been named. A name that matches more
than one (two tabs on one board row) exits `3` and lists the matches, each with its `workspace:N` ref to name
instead. A bare shell the pass would only NAME to the chair is not a seat and cannot be named.

## `--dry-run`

Reads what the pass reads, in the pass's order — the recovery journal (for crash loops), the plan register, the
console, the supervisor pin, the cmux list, the session ledger, the app's lifecycle, each tab's screen and process
tree — and prints, per seat, what the pass would do: stand, relaunch past a wall, resume a cold tab on its saved
session, resume an app seat with the exact `cmux spawn` argv, leave a live app seat, hold a crash loop, or refuse
with the code it would record. A pass-level refusal (`STORE_REFUSED`, `CMUX_ACCESS_DENIED`, `NO_CHAIR_PIN`,
`CHAIR_ON_CODEX`, `APP_CHAIR_UNMATCHED`) is printed as one, never as a failed read. `--json` prints the whole
preview as one document (`src/fleet/resumePreview.ts`).

It takes no lock, journals nothing, stops no pid, types no line, spawns nothing, and routes no credential. That
is structural, not careful: the preview's cmux client, reseat deps and fleet store are wrapped (`src/cli/commands/fleet/resumeReadDeps.ts`)
so every action — a store row write included — records its name and refuses, and a preview whose read reached ANY
action prints nothing and exits `1`, naming what was reached. A home whose recovery journal the store never imported
is one: reading it would import it, so the dry run exits `1` there until a real pass has imported it. Neither the
fleet store nor the plan register (read through `readOnlyPlanRegisterPort`) is caught up when it is behind. Exit `0` otherwise, even when the forecast is full of refusals — the preview worked.

**What a preview cannot know**, printed with every one: the real pass rereads each seat under its locks, so a
wall, a tab or the chair can change first; no credential is routed, so a plan's sign-in and usage are judged only
by the real pass; a cold chair is read once, where the pass gives a reopened tab a minute to come up; and a relaunch
that fails after its stop holds every later worker, which nothing can know beforehand.

## `<seat>` — one seat, for real

Opens and finishes an attempt exactly as the whole pass does: the fleet lock, the journal's start and finish, the
plan register refused before anything. Then it reaches ONLY the seat named:

- **no console**, and no other seat — the chair included, unless the chair is the seat;
- the seat is chosen off a preview, then **re-found under the lock by its stable key** (the same workspace id AND
  ref, the same app session AND slug, or for `supervisor` the same session on the pin) and re-judged walled or
  cold. A seat gone by then ends the attempt refused
  `HELD`, and one no longer walled or cold is held with the reason; neither ever falls through to another seat;
- a **crash-looping worker is held** (`CRASH_LOOP`) and the line says no supervisor was asked to investigate, since
  asking would reach a second seat;
- `supervisor` runs the chair's whole half — relaunch when walled, resume on its pin when cold, the catch-up nudge,
  and the bounded wait for its `reoriented` line. An app chair is resumed through the app, as in the whole pass.

The exit codes are the whole pass's: `0` healthy, `3` a step only the owner can take, `4` deferred or another pass
holding the lock, `1` failed.

## `--episode` is refused beside either

`--episode` is the desktop's launch of the WHOLE pass, the one that closes its own tab once the finish is
journalled. Beside a seat or `--dry-run` it is a usage error (exit `2`), never a second meaning; so is naming more
than one seat. Neither narrow shape ever closes its tab.
