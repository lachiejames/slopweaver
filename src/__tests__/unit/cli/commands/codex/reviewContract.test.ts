/*
 * The unit-ledger contract on `codex review` and `review-fallback prepare`: its two flags, the units file it reads,
 * the attempt the fallback claims, and the fields a fallback request freezes.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CodexCommandErrors } from "../../../../../cli/commands/codex/errors.js";
import {
  claimFallbackAttempt,
  fallbackLedgerFields,
  type LedgerAttempt,
  readEvidenceContract,
} from "../../../../../cli/commands/codex/reviewContract.js";
import { reviewContractOptionsOf } from "../../../../../cli/commands/codex/reviewContractFlags.js";
import { fallbackContractFields, fallbackRequestContract } from "../../../../../codex/fallbackEvidenceContract.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import {
  DESCRIPTION_REVIEW_PROPERTY,
  EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
  OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
  SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY,
  SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY,
  UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY,
} from "../../../../../outbound/github/descriptionReviewTypes.js";
import { memoryReviewAttemptPort } from "../../../../codexPassFixture.js";

const UNITS_TEXT = 'title:1\t"fix: a title"\nbody:1\t"Counts once."\n';

describe("reviewContractOptionsOf", () => {
  it("reads both flags for one inline property", () => {
    const values = { "evidence-units-file": "/p/units.txt", "retry-after-incomplete": "A_1" };
    expect(reviewContractOptionsOf({ inline: true, values })).toStrictEqual({
      errors: [],
      options: { evidenceUnitsFile: "/p/units.txt", retryAfterIncomplete: "A_1" },
    });
  });

  it("refuses a units file beside a properties file, and a retry with no units file", () => {
    expect(
      reviewContractOptionsOf({ inline: false, values: { "evidence-units-file": "/p/units.txt" } }).errors,
    ).toStrictEqual([
      "--evidence-units-file holds ONE inline property to its ledger; it cannot ride a --properties-file",
    ]);
    expect(reviewContractOptionsOf({ inline: true, values: { "retry-after-incomplete": "A_1" } }).errors).toStrictEqual(
      ["--retry-after-incomplete retries a ledger review, so it needs the same --evidence-units-file"],
    );
  });
});

describe("readEvidenceContract and claimFallbackAttempt", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sw-contract-"));
  });

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it("holds an ordinary property to nothing", () => {
    expect(unwrap(readEvidenceContract({ evidenceUnitsFile: undefined, statements: ["a property"] }))).toBe(undefined);
  });

  it("refuses the description property with no units file, or beside another property", () => {
    const expected = CodexCommandErrors.ledgerUncontracted();
    const units = join(dir, "units.txt");
    expect(
      unwrapErr(readEvidenceContract({ evidenceUnitsFile: undefined, statements: [DESCRIPTION_REVIEW_PROPERTY] })),
    ).toStrictEqual(expected);
    expect(
      unwrapErr(readEvidenceContract({ evidenceUnitsFile: units, statements: [DESCRIPTION_REVIEW_PROPERTY, "b"] })),
    ).toStrictEqual(expected);
    expect(expected.message).toContain("this property owes an evidence ledger, so it runs alone");
  });

  it("reads the units a ledger must name, and names a file it cannot read", () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, UNITS_TEXT);
    expect(unwrap(readEvidenceContract({ evidenceUnitsFile: units, statements: ["a property"] }))).toStrictEqual({
      kind: "unit-ledger",
      lineShape: "per-check-v2",
      units: [{ id: "title:1" }, { id: "body:1" }],
    });
    const missing = join(dir, "absent.txt");
    const unreadable = unwrapErr(readEvidenceContract({ evidenceUnitsFile: missing, statements: ["a property"] }));
    expect(unreadable.code).toBe("EVIDENCE_UNITS_UNREADABLE");
    expect(unreadable.message).toContain(`could not read --evidence-units-file ${missing}`);
  });

  it("claims the fallback's initial slot, freezes it with the unit ids, and refuses a second prepare", async () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, UNITS_TEXT);
    const args = {
      base: "abc",
      contract: { evidenceUnitsFile: units, retryAfterIncomplete: undefined },
      maxDiffBytes: 5000,
      pass: "r1" as const,
      property: { id: "description-review", statement: DESCRIPTION_REVIEW_PROPERTY },
    };
    const attemptPort = memoryReviewAttemptPort();
    const claim = () =>
      claimFallbackAttempt({
        args,
        attemptPort,
        diffSha256: "d".repeat(64),
        home: dir,
        nowIso: "2026-11-30T00:00:00Z",
      });
    const ledger = (await claim()) as LedgerAttempt;
    expect(fallbackLedgerFields({ ledger })).toStrictEqual({
      attemptSlot: "initial",
      evidenceLedgerShape: "per-check-v2",
      evidenceUnitIds: ["title:1", "body:1"],
    });
    expect(await claim()).toBe(1);
  });

  it("holds the schema-5 description property to one verdict per unit, and the schema-6 one to every check", () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, UNITS_TEXT);
    const shapeOf = ({ statement }: { statement: string }) =>
      unwrap(readEvidenceContract({ evidenceUnitsFile: units, statements: [statement] }))!.lineShape;
    expect(shapeOf({ statement: UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY })).toBe("unit-verdict-v1");
    expect(shapeOf({ statement: DESCRIPTION_REVIEW_PROPERTY })).toBe("per-check-v2");
    expect(
      unwrapErr(
        readEvidenceContract({ evidenceUnitsFile: undefined, statements: [UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY] }),
      ),
    ).toStrictEqual(CodexCommandErrors.ledgerUncontracted());
  });

  it("holds the schema-7 description property to every check, and refuses it with no units file", () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, UNITS_TEXT);
    expect(
      unwrap(
        readEvidenceContract({ evidenceUnitsFile: units, statements: [OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY] }),
      )!.lineShape,
    ).toBe("per-check-v2");
    expect(
      unwrapErr(
        readEvidenceContract({
          evidenceUnitsFile: undefined,
          statements: [OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY],
        }),
      ),
    ).toStrictEqual(CodexCommandErrors.ledgerUncontracted());
  });

  it("holds the schema-8 description property to six checks, and refuses it with no units file", () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, UNITS_TEXT);
    expect(
      unwrap(readEvidenceContract({ evidenceUnitsFile: units, statements: [SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY] }))!
        .lineShape,
    ).toBe("six-check-v3");
    expect(
      unwrapErr(
        readEvidenceContract({ evidenceUnitsFile: undefined, statements: [SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY] }),
      ),
    ).toStrictEqual(CodexCommandErrors.ledgerUncontracted());
  });

  it("holds the schema-9 exact-address property to six checks, and refuses it with no units file", () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, UNITS_TEXT);
    const statements = [EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY];
    expect(unwrap(readEvidenceContract({ evidenceUnitsFile: units, statements }))!.lineShape).toBe("six-check-v3");
    expect(unwrapErr(readEvidenceContract({ evidenceUnitsFile: undefined, statements }))).toStrictEqual(
      CodexCommandErrors.ledgerUncontracted(),
    );
  });

  it("holds the schema-10 sentence-audit property to the sentence ledger, its sentence ids among the units", () => {
    const units = join(dir, "units.txt");
    writeFileSync(units, `${UNITS_TEXT}title:1#1\t"A title."\n`);
    const statements = [SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY];
    const contract = unwrap(readEvidenceContract({ evidenceUnitsFile: units, statements }))!;
    expect([contract.lineShape, contract.units.some((unit) => unit.id === "title:1#1")]).toEqual([
      "sentence-audit-v4",
      true,
    ]);
    expect(unwrapErr(readEvidenceContract({ evidenceUnitsFile: undefined, statements }))).toStrictEqual(
      CodexCommandErrors.ledgerUncontracted(),
    );
  });

  it("freezes a sentence-audit-v4 request back into the same contract", () => {
    const field = fallbackContractFields({
      value: {
        attemptSlot: "initial",
        evidenceLedgerShape: "sentence-audit-v4",
        evidenceUnitIds: ["title:1", "title:1#1"],
      },
    });
    expect(fallbackRequestContract({ request: field.field })).toStrictEqual({
      kind: "unit-ledger",
      lineShape: "sentence-audit-v4",
      units: [{ id: "title:1" }, { id: "title:1#1" }],
    });
  });

  it("freezes nothing for an ordinary review", () => {
    expect(fallbackLedgerFields({ ledger: { contract: undefined, held: undefined } })).toStrictEqual({});
  });
});

describe("fallbackContractFields and fallbackRequestContract", () => {
  it("reads both fields, or neither, and refuses one without the other", () => {
    const both = fallbackContractFields({ value: { attemptSlot: "initial", evidenceUnitIds: ["title:1"] } });
    expect(both).toStrictEqual({ field: { attemptSlot: "initial", evidenceUnitIds: ["title:1"] }, problems: [] });
    expect(fallbackRequestContract({ request: both.field })).toStrictEqual({
      kind: "unit-ledger",
      lineShape: "unit-verdict-v1",
      units: [{ id: "title:1" }],
    });
    const neither = fallbackContractFields({ value: {} });
    expect(neither).toStrictEqual({ field: {}, problems: [] });
    expect(fallbackRequestContract({ request: neither.field })).toBe(undefined);
    const expected = [
      "evidenceUnitIds (a non-empty list of distinct unit ids) and attemptSlot (initial or incomplete-retry) are present together or not at all, and evidenceLedgerShape (unit-verdict-v1, per-check-v2, six-check-v3 or sentence-audit-v4) appears only beside them",
    ];
    expect(fallbackContractFields({ value: { evidenceUnitIds: ["title:1"] } }).problems).toStrictEqual(expected);
    expect(
      fallbackContractFields({ value: { attemptSlot: "initial", evidenceUnitIds: ["title:1", "title:1"] } }).problems,
    ).toStrictEqual(expected);
    expect(fallbackContractFields({ value: { evidenceLedgerShape: "per-check-v2" } }).problems).toStrictEqual(expected);
    expect(
      fallbackContractFields({
        value: { attemptSlot: "initial", evidenceLedgerShape: "per-check-v3", evidenceUnitIds: ["title:1"] },
      }).problems,
    ).toStrictEqual(expected);
  });

  it("reads a request's frozen line shape back as its contract's", () => {
    const fields = fallbackContractFields({
      value: { attemptSlot: "initial", evidenceLedgerShape: "per-check-v2", evidenceUnitIds: ["title:1"] },
    });
    expect(fields.problems).toStrictEqual([]);
    expect(fallbackRequestContract({ request: fields.field })).toStrictEqual({
      kind: "unit-ledger",
      lineShape: "per-check-v2",
      units: [{ id: "title:1" }],
    });
  });

  it("reads a frozen six-check shape back as its contract's", () => {
    const fields = fallbackContractFields({
      value: { attemptSlot: "initial", evidenceLedgerShape: "six-check-v3", evidenceUnitIds: ["title:1"] },
    });
    expect([fields.problems, fallbackRequestContract({ request: fields.field })]).toStrictEqual([
      [],
      { kind: "unit-ledger", lineShape: "six-check-v3", units: [{ id: "title:1" }] },
    ]);
  });
});
