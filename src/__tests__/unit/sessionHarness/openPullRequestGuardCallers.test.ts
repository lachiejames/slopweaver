/**
 * The structural half of the open-pull-request tripwire (`../../../sessionHarness/openPullRequestGuard.ts`): a
 * decorator guards only the harnesses it is composed over, so every file that closes or parks a session through the
 * seam must be one this table names — with the file that composes the guard for it, or the reason it needs none. A
 * new call site fails here until someone decides which, rather than closing unguarded by default.
 *
 * The criterion is a `.close({`, `.park({` or `.pressStop({` (a card Stop ends the session whatever its close verb
 * answers) whose first field is `target` or `mode`, the harness's own argument shape, read over each source file whole
 * so a call wrapped across lines still counts. `src/sessionHarness/` is outside it: the decorators there ARE the seam,
 * each passing a call on to the harness it wraps.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/** The repository's root, three directories above this test's own. */
const ROOT = join(import.meta.dirname, "..", "..", "..", "..");

/** A harness close or park call, its arguments opening on the seam's own field names. */
const CALL = /\.(?:close|park|pressStop)\(\{\s*(?:target|mode)\b/;

/** Each caller, and the file composing `guardedSessionHarness` over the harness it calls — or why it needs none. */
const CALLERS: Readonly<Record<string, { readonly guardedIn: string } | { readonly exempt: string }>> = {
  "src/cli/commands/cmux/close.ts": { guardedIn: "src/cli/commands/cmux/close.ts" },
  "src/cli/commands/cmux/takeoverClose.ts": {
    exempt: "a takeover moves the seat to the successor that is taking it, so the run's landing is not dropped",
  },
  "src/cli/commands/handover/parkAppSeat.ts": { guardedIn: "src/cli/commands/handover/parkAppSeat.ts" },
  "src/cli/commands/handover/parkCloseSeat.ts": { guardedIn: "src/cli/commands/handover/parkCloseSeat.ts" },
  "src/cli/commands/session/closeDoneApp.ts": { guardedIn: "src/cli/commands/session/closeDoneApp.ts" },
  "src/cli/commands/turn/sessionClose.ts": { guardedIn: "src/cli/commands/turn/sessionClose.ts" },
  "src/fleet/recoveryHost.ts": { guardedIn: "src/fleet/recoveryHost.ts" },
  "src/live/witness/close.ts": { guardedIn: "src/cli/commands/witness/deps.ts" },
};

/** Every `.ts` file under `src/`, test trees and `src/sessionHarness/` excluded, repository-relative. */
function sourceFiles(): readonly string[] {
  const src = join(ROOT, "src");
  return readdirSync(src, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith("src/__tests__/") && !path.startsWith("src/sessionHarness/"));
}

describe("every harness close and park is guarded, or named as needing no guard", () => {
  const callers = sourceFiles().filter((path) => CALL.test(readFileSync(join(ROOT, path), "utf8")));

  it("finds the callers it guards", () => {
    expect(callers.length).toBeGreaterThan(0);
  });

  it("names exactly the files that call one", () => {
    expect(callers.toSorted()).toEqual(Object.keys(CALLERS).toSorted());
  });

  it("composes the guard in each file the table says it is composed in", () => {
    const unguarded = Object.values(CALLERS)
      .flatMap((entry) => ("guardedIn" in entry ? [entry.guardedIn] : []))
      .filter((path) => !readFileSync(join(ROOT, path), "utf8").includes("guardedSessionHarness("));
    expect(unguarded).toEqual([]);
  });
});
