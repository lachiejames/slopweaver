/**
 * The guard-phase check's pure half: the declared trigger registry, the fingerprint, the findings, the receipt
 * statements, and the parse of a landed fingerprint literal.
 */
import { describe, expect, it } from "vitest";

import { declaredEnums } from "../../../store/declared.js";
import {
  clearGuardReceiptStatement,
  declaredGuardTriggers,
  guardPhaseFindings,
  guardPhaseFingerprint,
  type LiveGuardTrigger,
  parseLandedGuardFingerprint,
  recordGuardReceiptStatement,
} from "../../../store/guardPhase.js";
import { LANDED_GUARD_PHASE_FINGERPRINT } from "../../../store/guardPhaseFingerprint.js";
import { postMigrationStatements } from "../../../store/migrate.js";
import { IMPORT_STAGING_TRIGGERS } from "../../../store/schema/importStaging.js";
import { QUEUE_CHANGE_TRIGGERS } from "../../../store/schema/queueChangeNotify.js";
import { SOURCE_ROW_PRESENCE_TRIGGER } from "../../../store/schema/sourceRows.js";
import { STEER_MEASUREMENT_TRIGGERS } from "../../../store/schema/steerMeasurements.js";

const FINGERPRINT = guardPhaseFingerprint({ statements: postMigrationStatements() });

/** Every declared trigger, live in the mode it is declared to fire in. */
function allLive(): LiveGuardTrigger[] {
  return declaredGuardTriggers().map((trigger) => ({
    enabled: trigger.mode === "always" ? "A" : "O",
    name: trigger.name,
    table: trigger.table,
  }));
}

describe("the declared guard triggers", () => {
  it("holds every trigger each guard module installs, once each", () => {
    const declared = declaredGuardTriggers();
    expect(declared.length).toBeGreaterThan(0);
    const keys = declared.map((trigger) => `${trigger.table}.${trigger.name}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(declared.length).toBe(
      1 + IMPORT_STAGING_TRIGGERS.length + STEER_MEASUREMENT_TRIGGERS.length + QUEUE_CHANGE_TRIGGERS.length,
    );
    expect(keys).toContain(`content.${SOURCE_ROW_PRESENCE_TRIGGER}`);
    expect(QUEUE_CHANGE_TRIGGERS.every((trigger) => keys.includes(`${trigger.table}.${trigger.name}`))).toBe(true);
  });

  it("declares only the deferred source-row trigger in origin mode, every other one always", () => {
    const enabled = declaredGuardTriggers().filter((trigger) => trigger.mode === "enabled");
    expect(enabled).toEqual([{ mode: "enabled", name: SOURCE_ROW_PRESENCE_TRIGGER, table: "content" }]);
  });
});

describe("guardPhaseFingerprint", () => {
  it("is the committed literal, so a change to a guard statement changes a line a landing shows", () => {
    expect(LANDED_GUARD_PHASE_FINGERPRINT).toBe(FINGERPRINT);
  });

  it("is the same on every call over the same statements", () => {
    expect(guardPhaseFingerprint({ statements: postMigrationStatements() })).toBe(FINGERPRINT);
  });

  it("reads the enums sorted by name, so the shipped CLI and this runner agree on the statements", () => {
    // Native ESM lists a namespace's exports alphabetically and vitest's runner in source order; only a sort agrees.
    const names = declaredEnums().map((enumeration) => enumeration.enumName);
    expect(names.length).toBeGreaterThan(1);
    expect(names).toEqual(names.toSorted());
  });

  it("changes when a statement's text, the order, or a statement boundary changes", () => {
    const base = guardPhaseFingerprint({ statements: ["ab", "c"] });
    expect(guardPhaseFingerprint({ statements: ["a", "bc"] })).not.toBe(base);
    expect(guardPhaseFingerprint({ statements: ["c", "ab"] })).not.toBe(base);
    expect(guardPhaseFingerprint({ statements: ["ab", "d"] })).not.toBe(base);
    expect(base).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });
});

describe("guardPhaseFindings", () => {
  const declared = declaredGuardTriggers();

  it("finds nothing when the receipt matches and every trigger fires as declared", () => {
    expect(
      guardPhaseFindings({
        declared,
        expectedFingerprint: FINGERPRINT,
        live: { fingerprint: FINGERPRINT, triggers: allLive() },
      }),
    ).toEqual([]);
  });

  it("names a store with no receipt, as one is after a landing that changed only the guard phase", () => {
    expect(
      guardPhaseFindings({
        declared,
        expectedFingerprint: FINGERPRINT,
        live: { fingerprint: undefined, triggers: allLive() },
      }),
    ).toEqual([
      {
        kind: "guard",
        message:
          "the guard phase has no receipt, so this store's guard triggers, functions and grants may predate this code; `slopweaver store push` applies them",
      },
    ]);
  });

  it("names a receipt from other statements by its prefix", () => {
    const other = guardPhaseFingerprint({ statements: ["select 1"] });
    const findings = guardPhaseFindings({
      declared,
      expectedFingerprint: FINGERPRINT,
      live: { fingerprint: other, triggers: allLive() },
    });
    expect(findings).toEqual([
      {
        kind: "guard",
        message: `the guard phase was last applied from other statements (receipt ${other.slice(0, 19)}…), so this code's guard triggers, functions and grants are owed; \`slopweaver store push\` applies them`,
      },
    ]);
  });

  it("names every Queue notify trigger a store lacks, even beside a matching receipt", () => {
    const queue = new Set(QUEUE_CHANGE_TRIGGERS.map((trigger) => trigger.name));
    const triggers = allLive().filter((trigger) => !queue.has(trigger.name));
    const findings = guardPhaseFindings({
      declared,
      expectedFingerprint: FINGERPRINT,
      live: { fingerprint: FINGERPRINT, triggers },
    });
    expect(findings.length).toBe(QUEUE_CHANGE_TRIGGERS.length);
    expect(findings[0]).toEqual({
      kind: "trigger",
      message: `trigger "${QUEUE_CHANGE_TRIGGERS[0]!.name}" on "${QUEUE_CHANGE_TRIGGERS[0]!.table}" is declared and absent; \`slopweaver store push\` installs it`,
    });
  });

  it("names a trigger declared always that fires in origin mode only, and one disabled", () => {
    const steer = STEER_MEASUREMENT_TRIGGERS[0]!;
    const triggers = allLive().map((trigger) => {
      if (trigger.name === steer.name) {
        return { ...trigger, enabled: "O" };
      }
      return trigger.name === SOURCE_ROW_PRESENCE_TRIGGER ? { ...trigger, enabled: "D" } : trigger;
    });
    expect(
      guardPhaseFindings({ declared, expectedFingerprint: FINGERPRINT, live: { fingerprint: FINGERPRINT, triggers } }),
    ).toEqual([
      {
        kind: "trigger",
        message: `trigger "${SOURCE_ROW_PRESENCE_TRIGGER}" on "content" fires never (disabled), declared to fire in origin mode or always; \`slopweaver store push\` resets it`,
      },
      {
        kind: "trigger",
        message: `trigger "${steer.name}" on "${steer.table}" fires in origin mode only, declared to fire always; \`slopweaver store push\` resets it`,
      },
    ]);
  });

  it("accepts the source-row trigger enabled always, and ignores a live trigger nothing declares", () => {
    const triggers = [
      ...allLive().map((trigger) => ({ ...trigger, enabled: "A" })),
      { enabled: "D", name: "trg_retired", table: "content" },
    ];
    expect(
      guardPhaseFindings({ declared, expectedFingerprint: FINGERPRINT, live: { fingerprint: FINGERPRINT, triggers } }),
    ).toEqual([]);
  });

  it("says an unknown tgenabled in its own letter", () => {
    const steer = STEER_MEASUREMENT_TRIGGERS[0]!;
    const triggers = allLive().map((trigger) => (trigger.name === steer.name ? { ...trigger, enabled: "X" } : trigger));
    const findings = guardPhaseFindings({
      declared,
      expectedFingerprint: FINGERPRINT,
      live: { fingerprint: FINGERPRINT, triggers },
    });
    expect(findings.map((finding) => finding.message)).toEqual([
      `trigger "${steer.name}" on "${steer.table}" fires with tgenabled 'X', declared to fire always; \`slopweaver store push\` resets it`,
    ]);
  });
});

describe("the receipt statements", () => {
  it("clears and records the one post-migration row, and neither is a guard statement", () => {
    expect(clearGuardReceiptStatement()).toBe("delete from public.store_guard_phase where phase = 'post-migration'");
    const record = recordGuardReceiptStatement({ fingerprint: FINGERPRINT });
    expect(record).toContain(`values ('post-migration', '${FINGERPRINT}')`);
    const receiptWrites = postMigrationStatements().filter(
      (statement) =>
        statement === clearGuardReceiptStatement() || statement.startsWith("insert into public.store_guard_phase"),
    );
    expect(receiptWrites).toEqual([]);
  });

  it("refuses to splice a fingerprint of any other shape into SQL", () => {
    expect(() => recordGuardReceiptStatement({ fingerprint: "sha256:x'); drop table content; --" })).toThrow(
      "a guard-phase fingerprint is sha256:<64 lowercase hex>",
    );
  });
});

describe("parseLandedGuardFingerprint", () => {
  const line = `export const LANDED_GUARD_PHASE_FINGERPRINT = "${FINGERPRINT}";`;

  it("reads the one literal a landed copy declares", () => {
    expect(parseLandedGuardFingerprint({ text: `/** doc */\n${line}\n` })).toBe(FINGERPRINT);
  });

  it("reads nothing from a file with no literal, two literals, or a malformed one", () => {
    expect(parseLandedGuardFingerprint({ text: "export const OTHER = 1;\n" })).toBeUndefined();
    expect(parseLandedGuardFingerprint({ text: `${line}\n${line}\n` })).toBeUndefined();
    expect(
      parseLandedGuardFingerprint({ text: 'export const LANDED_GUARD_PHASE_FINGERPRINT = "sha256:ABC";\n' }),
    ).toBeUndefined();
  });
});
