/**
 * The door's guard step on the arms that never reach a store: a guard phase already current, one behind with the
 * `stale-store` hatch open, and one the probe could not read. Each opens the door — none is a refusal — and the last
 * two say so in one line. The arms that re-apply are proven over a real Postgres in
 * `../../subprocess/store/guardPhase.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { err, ok } from "../../../lib/result.js";
import { StoreErrors } from "../../../store/errors.js";
import { guardPhaseOrSay } from "../../../store/guardCatchUp.js";
import { declaredGuardTriggers, guardPhaseFingerprint } from "../../../store/guardPhase.js";
import { postMigrationStatements } from "../../../store/migrate.js";

/** A URL nothing listens on: an arm that connected would fail, so a clean outcome proves it did not. */
const NOWHERE = "postgresql://nobody:nothing@127.0.0.1:1/none";

describe("guardPhaseOrSay", () => {
  it("does nothing for a guard phase that matches this code, receipt and every declared trigger", async () => {
    const triggers = declaredGuardTriggers();
    expect(triggers.length).toBeGreaterThan(0);
    const outcome = await guardPhaseOrSay({
      applied: 49,
      catchUp: true,
      cwd: "/nonexistent",
      guard: ok({
        fingerprint: guardPhaseFingerprint({ statements: postMigrationStatements() }),
        triggers: triggers.map((trigger) => ({ enabled: "A", name: trigger.name, table: trigger.table })),
      }),
      held: false,
      url: NOWHERE,
    });
    expect(outcome).toEqual({ kind: "current" });
  });

  it("names a behind guard phase with the stale-store hatch open — re-applying nothing, but never silent", async () => {
    const declared = declaredGuardTriggers().length;
    expect(declared).toBeGreaterThan(0);
    const outcome = await guardPhaseOrSay({
      applied: 49,
      catchUp: true,
      cwd: "/nonexistent",
      guard: ok({ fingerprint: undefined, triggers: [] }),
      held: true,
      url: NOWHERE,
    });
    expect(outcome).toEqual({
      kind: "owed",
      line: `store: the guard phase is behind this code (${String(declared + 1)} finding(s), first: the guard phase has no receipt, so this store's guard triggers, functions and grants may predate this code; \`slopweaver store push\` applies them) and was not re-applied, because the stale-store hatch is open, which opens the store unchanged; run \`slopweaver store push\``,
    });
  });

  it("says a guard phase it could not read is unknown, naming store verify, and never refuses", async () => {
    const outcome = await guardPhaseOrSay({
      applied: 49,
      catchUp: true,
      cwd: "/nonexistent",
      guard: err(
        StoreErrors.lifecycleReadFailed({ detail: "permission denied for table pg_trigger", subject: "guard-phase" }),
      ),
      held: false,
      url: NOWHERE,
    });
    expect(outcome).toEqual({
      kind: "failed",
      line: "store: could not read the guard phase: permission denied for table pg_trigger, so whether the guard phase is behind this code is unknown; `slopweaver store verify` reads it",
    });
  });
});
