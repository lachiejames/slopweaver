import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HandStepErrors } from "../../../hand/errors.js";
import { appendHandPost } from "../../../hand/multiAppend.js";
import { handHomeFilePaths } from "../../../hand/registerHomeFiles.js";
import { buildSettledRow, openHandSteps, parseHandLine } from "../../../hand/row.js";
import { buildHandStep, type HandStep, type HandStepDraft } from "../../../hand/step.js";
import { appendHandRow, readOpenHandSteps } from "../../../hand/store.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { fileHandRegister } from "../../handRegisterFixture.js";

const NOW = "2026-09-19T05:01:07.803Z";

let home = "";

/** The file the test port (`fileHandRegister`) keeps this home's register in. */
function registerPath(): string {
  return handHomeFilePaths({ home }).register;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "hand-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

function step(over: Partial<HandStepDraft> = {}): HandStep {
  return unwrap(
    buildHandStep({
      draft: {
        id: "gcloud-signin",
        postedBy: "workspace:129",
        postedIso: "2026-09-19T04:35:44.113Z",
        unblocks: "handover run datadog-monitor-deploy",
        url: "https://console.cloud.google.com/",
        what: "Sign in to Google Cloud so the monitor deploy can finish",
        witness: "slopweaver hand done gcloud-signin",
        ...over,
      },
    }),
  );
}

const ROW = "store-backup-daily-stopped-firing-the-pass-643";

/** Every line the register holds, in order. */
function registerLines(): readonly string[] {
  return readFileSync(registerPath(), "utf8").trim().split("\n");
}

describe("appendHandPost --supersedes — a re-cut replaces the card it supersedes", () => {
  it("writes the new posting carrying the old step's settling as ONE line, then that settling plain", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    const receipt = unwrap(
      await appendHandPost({
        register: fileHandRegister(),
        home,
        nowIso: NOW,
        step: step({ id: "iso-reply", row: ROW }),
        supersedes: "iso-drafts",
      }),
    );
    expect(receipt.superseded).toBe("iso-drafts");
    const lines = registerLines();
    const settling = {
      bySession: "workspace:129",
      did: "superseded by iso-reply",
      id: "iso-drafts",
      kind: "settled",
      settledIso: NOW,
    };
    expect(lines.length).toBe(3);
    expect(JSON.parse(lines[1]!).step.id).toBe("iso-reply");
    expect(JSON.parse(lines[1]!).settles).toEqual(settling);
    expect(JSON.parse(lines[2]!)).toEqual(settling);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "iso-reply",
    ]);
  });

  it("refuses to supersede a step that is not open, and posts nothing", async () => {
    expect(
      unwrapErr(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: step({ id: "iso-reply" }),
          supersedes: "gone",
        }),
      ),
    ).toEqual(HandStepErrors.unknownStep({ id: "gone" }));
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([]);
  });

  it("reads as replaced to a reader built before `settles`, which folds one row per line and ignores the field", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts" }) },
      }),
    );
    unwrap(
      await appendHandPost({
        register: fileHandRegister(),
        home,
        nowIso: NOW,
        step: step({ id: "iso-reply" }),
        supersedes: "iso-drafts",
      }),
    );
    const olderRows = registerLines().map((line) => {
      const { settles: _ignored, ...rest } = JSON.parse(line) as Record<string, unknown>;
      return unwrap(parseHandLine({ line: JSON.stringify(rest), lineNumber: 0 }));
    });
    expect(openHandSteps({ rows: olderRows }).map((s) => s.id)).toEqual(["iso-reply"]);
  });

  it("refuses a re-cut that drops the row the old card named", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    const refused = unwrapErr(
      await appendHandPost({
        register: fileHandRegister(),
        home,
        nowIso: NOW,
        step: step({ id: "iso-reply" }),
        supersedes: "iso-drafts",
      }),
    );
    expect(refused.code).toBe("INVALID_FIELD");
    expect(refused.message).toContain(`must stay ${ROW}`);
    expect(registerLines().length).toBe(1);
  });

  it("refuses a re-cut that ADDS a row, so neither half is left where evidence cannot reach it", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "row-card", row: ROW }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "unrelated" }) },
      }),
    );
    const refused = unwrapErr(
      await appendHandPost({
        register: fileHandRegister(),
        home,
        nowIso: NOW,
        step: step({ id: "iso-reply", row: ROW }),
        supersedes: "unrelated",
      }),
    );
    expect(refused.code).toBe("INVALID_FIELD");
    expect(refused.message).toContain("must stay --standalone, as unrelated has it");
    expect(registerLines().length).toBe(2);
  });

  it("does not let superseding an UNRELATED step on the same row bypass that row's own open card", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "row-card", row: ROW }) },
      }),
    );
    expect(
      unwrapErr(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: step({ id: "iso-reply", row: "another-row" }),
          supersedes: "row-card",
        }),
      ).message,
    ).toContain(`must stay ${ROW}`);
  });

  it("refuses a re-cut onto an id already posted and settled, rather than reading it as a cut-short retry", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-reply", row: ROW }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: unwrap(buildSettledRow({ draft: { bySession: "s", did: "done", id: "iso-reply", settledIso: NOW } })),
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    expect(
      unwrapErr(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: step({ id: "iso-reply", row: ROW }),
          supersedes: "iso-drafts",
        }),
      ),
    ).toEqual(
      HandStepErrors.invalidField({
        field: "id",
        why: "iso-reply was posted and settled before — a re-cut needs a fresh id",
      }),
    );
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "iso-drafts",
    ]);
  });

  it("refuses a re-cut onto an id the register holds a settling for with no posting of it", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    const settled = unwrap(
      buildSettledRow({ draft: { bySession: "s", did: "done", id: "iso-reply", settledIso: NOW } }),
    );
    appendFileSync(registerPath(), `${JSON.stringify(settled)}\n`);
    expect(
      unwrapErr(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: step({ id: "iso-reply", row: ROW }),
          supersedes: "iso-drafts",
        }),
      ).message,
    ).toContain("iso-reply was posted and settled before");
    expect(registerLines().length).toBe(2);
  });

  it("completes a two-line re-cut an earlier build tore between its lines, on the same retry", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts" }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-reply" }) },
      }),
    );
    const receipt = unwrap(
      await appendHandPost({
        register: fileHandRegister(),
        home,
        nowIso: NOW,
        step: step({ id: "iso-reply" }),
        supersedes: "iso-drafts",
      }),
    );
    expect(receipt.appended).toBe(false);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "iso-reply",
    ]);
  });

  it("refuses a re-cut retry when a later posting under the new id disagrees with the one it matches", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    const landed = { kind: "posted", step: step({ id: "iso-reply", row: ROW }) };
    const raced = { kind: "posted", step: step({ id: "iso-reply", row: ROW, what: "A raced second posting" }) };
    appendFileSync(registerPath(), `${JSON.stringify(landed)}\n${JSON.stringify(raced)}\n`);
    expect(
      unwrapErr(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: step({ id: "iso-reply", row: ROW }),
          supersedes: "iso-drafts",
        }),
      ),
    ).toEqual(HandStepErrors.stepIdConflict({ field: "what", id: "iso-reply" }));
    expect(registerLines().length).toBe(3);
  });

  it("completes that re-cut when the retry stamps a fresh posting instant, as hand post does by default", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts" }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-reply" }) },
      }),
    );
    const again = step({ id: "iso-reply", postedIso: "2026-09-19T05:01:08.803Z" });
    const receipt = unwrap(
      await appendHandPost({ register: fileHandRegister(), home, nowIso: NOW, step: again, supersedes: "iso-drafts" }),
    );
    expect(receipt.appended).toBe(false);
    expect(registerLines().length).toBe(3);
    expect(
      unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => [s.id, s.postedIso]),
    ).toEqual([["iso-reply", step().postedIso]]);
  });

  it("still refuses a different step reusing the landed posting's id", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts" }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-reply" }) },
      }),
    );
    const other = step({ id: "iso-reply", postedIso: "2026-09-19T05:01:08.803Z", what: "Something else entirely" });
    expect(
      unwrapErr(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: other,
          supersedes: "iso-drafts",
        }),
      ),
    ).toEqual(HandStepErrors.stepIdConflict({ field: "what", id: "iso-reply" }));
    expect(registerLines().length).toBe(2);
  });

  it("is an idempotent no-op when retried after it landed whole", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts" }) },
      }),
    );
    unwrap(
      await appendHandPost({
        register: fileHandRegister(),
        home,
        nowIso: NOW,
        step: step({ id: "iso-reply" }),
        supersedes: "iso-drafts",
      }),
    );
    expect(
      unwrap(
        await appendHandPost({
          register: fileHandRegister(),
          home,
          nowIso: NOW,
          step: step({ id: "iso-reply" }),
          supersedes: "iso-drafts",
        }),
      ).appended,
    ).toBe(false);
    expect(registerLines().length).toBe(3);
  });

  it("refuses, as a corrupt line, a posting whose settling settles the posting itself", () => {
    const settles = unwrap(buildSettledRow({ draft: { bySession: "s", did: "x", id: "iso-reply", settledIso: NOW } }));
    const line = JSON.stringify({ kind: "posted", settles, step: step({ id: "iso-reply" }) });
    expect(unwrapErr(parseHandLine({ line, lineNumber: 4 }))).toEqual(
      HandStepErrors.corruptRow({ lineNumber: 4, why: "a posting of iso-reply cannot settle itself" }),
    );
  });
});
