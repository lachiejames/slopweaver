/**
 * `planDefinitionEdit` and its spec parsers: every editable field kind is written onto the raw document and nothing
 * else moves, the anchored fields refuse a generic edit and take their own flags on the reader's own anchor shape, and
 * an edit the store's reader refuses is refused naming the field. Pure: no store, no home.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  changedFields,
  type DefinitionEdit,
  parseSetSpec,
  parseUnsetSpec,
  planDefinitionEdit,
} from "../../../../live/automation/definitionEdit.js";
import { DefinitionEditErrors } from "../../../../live/automation/definitionEditErrors.js";

const RECIPE = "acme-digest";
const NOW = "2026-12-09T10:00:00.000Z";

/** A runnable row, with one key this build does not know, which an edit must carry through untouched. */
function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cadence: "0 9 * * *",
    destination: { kind: "slack" },
    effect: "read",
    enabled: true,
    futureField: { kept: true },
    kind: "verb-run",
    params: { argv: ["slack", "read"], question: "what changed?" },
    recipeId: RECIPE,
    schemaVersion: 1,
    ...over,
  };
}

/** A standing owner hold. */
const OWNER_HOLD = { askedIso: "2026-12-01T00:00:00.000Z", clearedBy: null, reason: "owner: off until approved" };

/** The edits a list of `--set` specs parse to. */
function sets(...specs: string[]): DefinitionEdit[] {
  return specs.map((spec) => unwrap(parseSetSpec({ spec })));
}

/** Plan over the default row unless a test names another. */
function plan({ edits, document = row() }: { edits: readonly DefinitionEdit[]; document?: unknown }) {
  return planDefinitionEdit({ document, edits, nowIso: NOW, recipeId: RECIPE });
}

describe("parseSetSpec and parseUnsetSpec", () => {
  it("reads a dotted path and a JSON value", () => {
    expect(unwrap(parseSetSpec({ spec: 'params.question="why?"' }))).toEqual({
      kind: "set",
      path: ["params", "question"],
      value: "why?",
    });
    expect(unwrap(parseUnsetSpec({ spec: "params.postTo" }))).toEqual({ kind: "unset", path: ["params", "postTo"] });
  });

  it("refuses a bare word, which is not JSON, telling the reader to quote it", () => {
    expect(unwrapErr(parseSetSpec({ spec: "cadence=0 9 * * *" })).message).toBe(
      "`cadence=0 9 * * *` carries a value that is not JSON — quote a string as JSON; nothing was written",
    );
  });

  it("refuses a spec with no field, an empty segment, or a prototype segment", () => {
    expect(unwrapErr(parseSetSpec({ spec: "=1" })).code).toBe("EDIT_SPEC_INVALID");
    expect(unwrapErr(parseSetSpec({ spec: "params..x=1" })).message).toBe(
      "`params..x=1` names no field: a path is dot-separated field names; nothing was written",
    );
    expect(unwrapErr(parseUnsetSpec({ spec: "__proto__.x" })).code).toBe("EDIT_SPEC_INVALID");
  });
});

describe("planDefinitionEdit — the generic fields", () => {
  it("writes params, cadence, destination, onMissed and names, carrying every other key as stored", () => {
    const edits = sets(
      'params.question="what broke overnight?"',
      'cadence="30 8 * * 1-5"',
      'destination={"kind":"local-page"}',
      'onMissed="skip"',
      'names=["acme digest"]',
    );
    const planned = unwrap(plan({ edits }));
    expect(planned.document).toEqual(
      row({
        cadence: "30 8 * * 1-5",
        destination: { kind: "local-page" },
        names: ["acme digest"],
        onMissed: "skip",
        params: { argv: ["slack", "read"], question: "what broke overnight?" },
      }),
    );
    expect(planned.changes.map((change) => change.path)).toEqual([
      "cadence",
      "destination.kind",
      "names",
      "onMissed",
      "params.question",
    ]);
  });

  it("creates a missing parent object, and an unset removes one field", () => {
    const planned = unwrap(
      plan({ edits: [...sets("params.extra.depth=2"), unwrap(parseUnsetSpec({ spec: "params.argv" }))] }),
    );
    expect(planned.document["params"]).toEqual({ extra: { depth: 2 }, question: "what changed?" });
    expect(planned.changes).toEqual([
      { after: undefined, before: ["slack", "read"], path: "params.argv" },
      { after: { depth: 2 }, before: undefined, path: "params.extra" },
    ]);
  });

  it("reports no change when the row already reads as asked", () => {
    expect(unwrap(plan({ edits: sets('cadence="0 9 * * *"') })).changes).toEqual([]);
  });

  it("refuses an unset of a field the row does not carry, and a path through a non-object", () => {
    expect(unwrapErr(plan({ edits: [unwrap(parseUnsetSpec({ spec: "params.postTo" }))] })).message).toBe(
      "`params.postTo` is not on the row, so there is nothing to unset; nothing was written",
    );
    expect(unwrapErr(plan({ edits: sets("cadence.minute=1") })).message).toBe(
      "`cadence` is not a JSON object; nothing was written",
    );
  });

  it("refuses an edit the store's reader refuses, naming the field", () => {
    const refused = unwrapErr(plan({ edits: sets('effect="everything"') }));
    expect(refused.code).toBe("DEFINITION_INVALID");
    expect(refused.message).toBe(
      "the edit leaves recipe 'acme-digest' a definition this build refuses — effect: Invalid option: expected one " +
        'of "read"|"write"|"read-write"; nothing was written',
    );
  });

  it("refuses a kind this build does not register, with the reader's own sentence", () => {
    const refused = unwrapErr(plan({ edits: sets('kind="no-such-kind"') }));
    expect(refused.code).toBe("DEFINITION_INVALID");
    expect(refused.message).toContain("names kind 'no-such-kind', which this build does not register");
  });

  it("refuses a row that is not a JSON object", () => {
    expect(unwrapErr(plan({ document: [1], edits: sets("cadence=1") }))).toEqual(
      DefinitionEditErrors.rowNotObject({ recipeId: RECIPE }),
    );
  });
});

describe("planDefinitionEdit — the anchored fields", () => {
  it("refuses a generic edit of enabled, channelApprovals, recipeId and schemaVersion, naming the route", () => {
    expect(unwrapErr(plan({ edits: sets("enabled=false") })).message).toBe(
      "`enabled` is not written by a generic edit: `slopweaver automation enable` or `disable` switches it, on the " +
        "owner's words checked against their record; nothing was written",
    );
    expect(unwrapErr(plan({ edits: sets("channelApprovals=[]") })).code).toBe("FIELD_PROTECTED");
    expect(unwrapErr(plan({ edits: sets('recipeId="other"') })).code).toBe("FIELD_PROTECTED");
    expect(unwrapErr(plan({ edits: [unwrap(parseUnsetSpec({ spec: "schemaVersion" }))] })).code).toBe(
      "FIELD_PROTECTED",
    );
  });

  it("records a channel approval on a Queue answer, stamped with the moment it records", () => {
    const edits: DefinitionEdit[] = [
      { anchor: { runSlug: "approve-acme-channel" }, channel: "C0TEAM", kind: "approve-channel" },
    ];
    expect(unwrap(plan({ edits })).document["channelApprovals"]).toEqual([
      { atIso: NOW, channel: "C0TEAM", runSlug: "approve-acme-channel" },
    ]);
  });

  it("refuses an approval whose anchor is blank, exactly as the reader refuses a stored one", () => {
    const edits: DefinitionEdit[] = [
      { anchor: { dmChannel: "D0OWNER", ts: " " }, channel: "C0TEAM", kind: "approve-channel" },
    ];
    expect(unwrapErr(plan({ edits })).message).toBe(
      "the edit leaves recipe 'acme-digest' a definition this build refuses — channelApprovals.0.ts: must carry a " +
        "non-whitespace character; nothing was written",
    );
  });

  it("refuses a second approval for one channel, and revokes the last one by removing the field", () => {
    const approved = row({ channelApprovals: [{ atIso: NOW, channel: "C0TEAM", runSlug: "approve-acme-channel" }] });
    const again: DefinitionEdit[] = [{ anchor: { runSlug: "again" }, channel: "C0TEAM", kind: "approve-channel" }];
    expect(unwrapErr(plan({ document: approved, edits: again })).code).toBe("APPROVAL_REFUSED");
    const revoked = unwrap(plan({ document: approved, edits: [{ channel: "C0TEAM", kind: "revoke-channel" }] }));
    expect(Object.hasOwn(revoked.document, "channelApprovals")).toBe(false);
    expect(unwrapErr(plan({ edits: [{ channel: "C0TEAM", kind: "revoke-channel" }] })).message).toBe(
      "`channelApprovals` carries no approval for C0TEAM; nothing was written",
    );
  });

  it("lifts a standing hold on a DM anchor, and refuses a row with no hold or one already lifted", () => {
    const edits: DefinitionEdit[] = [{ anchor: { dmChannel: "D0OWNER", ts: "1765270800.000100" }, kind: "clear-hold" }];
    expect(unwrap(plan({ document: row({ hold: OWNER_HOLD }), edits })).document["hold"]).toEqual({
      ...OWNER_HOLD,
      clearedBy: { atIso: NOW, dmChannel: "D0OWNER", ts: "1765270800.000100" },
    });
    expect(unwrapErr(plan({ edits })).message).toBe(
      "--clear-hold: recipe 'acme-digest' carries no hold; nothing was written",
    );
    const lifted = row({ hold: { ...OWNER_HOLD, clearedBy: { atIso: NOW, runSlug: "lift-it" } } });
    expect(unwrapErr(plan({ document: lifted, edits })).code).toBe("HOLD_NOT_CLEARABLE");
  });

  it("refuses a generic edit that would lift, pre-lift, drop or re-find a hold", () => {
    const held = row({ hold: { ...OWNER_HOLD, finding: "recipe-failing-acme" } });
    expect(
      unwrapErr(plan({ document: held, edits: sets('hold.clearedBy={"atIso":"' + NOW + '","runSlug":"x"}') })).code,
    ).toBe("HOLD_GUARDED");
    expect(unwrapErr(plan({ document: held, edits: sets('hold.finding="recipe-failing-other"') })).message).toContain(
      "`hold.finding` would move",
    );
    expect(unwrapErr(plan({ document: held, edits: [unwrap(parseUnsetSpec({ spec: "hold" }))] })).message).toContain(
      "`hold` stands, and an edit may not drop it",
    );
    const preLifted = `hold={"reason":"r","askedIso":"${NOW}","clearedBy":{"atIso":"${NOW}","runSlug":"x"}}`;
    expect(unwrapErr(plan({ edits: sets(preLifted) })).code).toBe("HOLD_GUARDED");
  });

  it("places an owner hold and writes its placedBy, which only ever hold a row", () => {
    const placed = unwrap(plan({ edits: sets(`hold=${JSON.stringify(OWNER_HOLD)}`) }));
    expect(placed.document["hold"]).toEqual(OWNER_HOLD);
    const owned = unwrap(
      plan({
        document: row({ hold: OWNER_HOLD }),
        edits: sets('hold.placedBy={"anchor":"talk:acme-1","words":"pause the acme-digest"}'),
      }),
    );
    expect(owned.changes).toEqual([
      { after: { anchor: "talk:acme-1", words: "pause the acme-digest" }, before: undefined, path: "hold.placedBy" },
    ]);
  });
});

describe("changedFields", () => {
  it("walks objects key by key and compares anything else whole", () => {
    expect(changedFields({ after: { a: { b: 1, c: [1, 2] } }, before: { a: { b: 1, c: [1] } } })).toEqual([
      { after: [1, 2], before: [1], path: "a.c" },
    ]);
  });
});
