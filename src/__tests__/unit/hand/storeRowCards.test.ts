import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HandStepErrors } from "../../../hand/errors.js";
import { appendHandPost, appendHandSettlements } from "../../../hand/multiAppend.js";
import { handHomeFilePaths } from "../../../hand/registerHomeFiles.js";
import { buildSettledRow, parseHandLine } from "../../../hand/row.js";
import { buildHandStep, type HandStep, type HandStepDraft } from "../../../hand/step.js";
import { appendHandRow, readOpenHandSteps } from "../../../hand/store.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { fileHandRegister } from "../../handRegisterFixture.js";

const NOW = "2026-09-19T05:01:07.803Z";
const LATER = "2026-09-19T05:09:41.216Z";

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

describe("one open card per board row", () => {
  it("refuses a second open step naming the same row, writing nothing", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "first-card", row: ROW }) },
      }),
    );
    const before = registerLines();
    const refused = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "second-card", row: ROW }) },
      }),
    );
    expect(refused).toEqual(HandStepErrors.rowAlreadyOpen({ existingId: "first-card", row: ROW }));
    expect(registerLines()).toEqual(before);
  });

  it("keeps an exact re-post of the same step the idempotent no-op it was", async () => {
    const posted = step({ id: "first-card", row: ROW });
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: posted } }));
    expect(
      unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: posted } }))
        .appended,
    ).toBe(false);
  });

  it("reads a register row naming a row back byte for byte, and one naming none with no row key", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "with-row", row: ROW }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "no-row" }) },
      }),
    );
    const open = unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps;
    expect(open.map((s) => s.row)).toEqual([ROW, undefined]);
    expect(registerLines()[1]!.includes('"row"')).toBe(false);
  });

  it("refuses a row that is not a board slug, on read as on write", () => {
    expect(
      unwrapErr(parseHandLine({ line: JSON.stringify({ kind: "posted", step: { ...step(), row: 7 } }), lineNumber: 3 }))
        .code,
    ).toBe("CORRUPT_ROW");
  });

  it("refuses a row-naming post while the register holds a line it could not read", async () => {
    unwrap(
      await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step({ id: "other" }) } }),
    );
    writeFileSync(registerPath(), `${readFileSync(registerPath(), "utf8")}{torn\n`);
    expect(
      unwrapErr(
        await appendHandRow({
          register: fileHandRegister(),
          home,
          row: { kind: "posted", step: step({ id: "row-card", row: ROW }) },
        }),
      ),
    ).toEqual(HandStepErrors.registerIncomplete({ lineNumbers: [2] }));
  });
});

describe("appendHandSettlements — what another writer settled first is skipped, never a refusal of the rest", () => {
  const settling = ({ id }: { id: string }) =>
    unwrap(buildSettledRow({ draft: { bySession: "s", did: "done", id, settledIso: NOW } }));

  it("writes the open ids and names the one no longer open", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "open-one" }) },
      }),
    );
    const receipt = unwrap(
      await appendHandSettlements({
        register: fileHandRegister(),
        home,
        rows: [settling({ id: "settled-first" }), settling({ id: "open-one" })],
      }),
    );
    expect([receipt.ids, receipt.skipped]).toEqual([["open-one"], ["settled-first"]]);
    expect(registerLines().length).toBe(2);
  });

  it("writes one settling of an id offered twice", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "open-one" }) },
      }),
    );
    const receipt = unwrap(
      await appendHandSettlements({
        register: fileHandRegister(),
        home,
        rows: [settling({ id: "open-one" }), settling({ id: "open-one" })],
      }),
    );
    expect([receipt.ids, receipt.skipped]).toEqual([["open-one"], ["open-one"]]);
    expect(registerLines().length).toBe(2);
  });

  it("writes no bytes when every id was already settled", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "open-one" }) },
      }),
    );
    const receipt = unwrap(
      await appendHandSettlements({ register: fileHandRegister(), home, rows: [settling({ id: "gone" })] }),
    );
    expect([receipt.ids, receipt.skipped]).toEqual([[], ["gone"]]);
    expect(registerLines().length).toBe(1);
  });
});

describe("a re-cut against what the register already holds", () => {
  it("refuses to adopt a posting that already re-cut a different step, and writes nothing", async () => {
    for (const id of ["old-a", "old-b"]) {
      unwrap(await appendHandRow({ home, register: fileHandRegister(), row: { kind: "posted", step: step({ id }) } }));
    }
    unwrap(
      await appendHandPost({
        home,
        nowIso: NOW,
        register: fileHandRegister(),
        step: step({ id: "new" }),
        supersedes: "old-b",
      }),
    );
    const before = readFileSync(registerPath(), "utf8");
    const refused = unwrapErr(
      await appendHandPost({
        home,
        nowIso: LATER,
        register: fileHandRegister(),
        step: step({ id: "new" }),
        supersedes: "old-a",
      }),
    );
    expect([refused.code, readFileSync(registerPath(), "utf8")]).toEqual(["STEP_ID_CONFLICT", before]);
    expect(unwrap(await readOpenHandSteps({ home, register: fileHandRegister() })).steps.map((s) => s.id)).toEqual([
      "old-a",
      "new",
    ]);
  });

  it("reads an equal posting beside an old step closed for another reason as no re-cut, and writes nothing", async () => {
    unwrap(
      await appendHandRow({ home, register: fileHandRegister(), row: { kind: "posted", step: step({ id: "old" }) } }),
    );
    unwrap(
      await appendHandRow({
        home,
        register: fileHandRegister(),
        row: { bySession: "s", did: "done", id: "old", kind: "settled", settledIso: NOW },
      }),
    );
    unwrap(
      await appendHandRow({ home, register: fileHandRegister(), row: { kind: "posted", step: step({ id: "new" }) } }),
    );
    const before = readFileSync(registerPath(), "utf8");
    const refused = unwrapErr(
      await appendHandPost({
        home,
        nowIso: LATER,
        register: fileHandRegister(),
        step: step({ id: "new" }),
        supersedes: "old",
      }),
    );
    expect([refused.code, readFileSync(registerPath(), "utf8")]).toEqual(["UNKNOWN_STEP", before]);
  });

  it("still refuses a re-cut beside an unread line", async () => {
    unwrap(
      await appendHandRow({
        home,
        register: fileHandRegister(),
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    appendFileSync(registerPath(), "not json\n");
    expect(
      unwrapErr(
        await appendHandPost({
          home,
          nowIso: NOW,
          register: fileHandRegister(),
          step: step({ id: "iso-reply", row: ROW }),
          supersedes: "iso-drafts",
        }),
      ),
    ).toEqual(HandStepErrors.registerIncomplete({ lineNumbers: [2] }));
  });

  it("refuses a re-cut once its row has finished, leaving the old card for evidence to take down", async () => {
    unwrap(
      await appendHandRow({
        home,
        register: fileHandRegister(),
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    const finished = (): string => "--row gone: that row is already done";
    const retried = await appendHandPost({
      admitRow: finished,
      home,
      nowIso: NOW,
      register: fileHandRegister(),
      step: step({ id: "iso-reply", row: ROW }),
      supersedes: "iso-drafts",
    });
    expect(unwrapErr(retried)).toEqual(
      HandStepErrors.rowNotNameable({ row: ROW, why: "--row gone: that row is already done" }),
    );
    expect(unwrap(await readOpenHandSteps({ home, register: fileHandRegister() })).steps.map((s) => s.id)).toEqual([
      "iso-drafts",
    ]);
  });

  it("asks the row only of a write that opens the new card, so an earlier build's torn re-cut still completes", async () => {
    unwrap(
      await appendHandRow({
        home,
        register: fileHandRegister(),
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    // The posting half of a two-line re-cut an earlier build wrote, torn before its settling.
    appendFileSync(
      registerPath(),
      `${JSON.stringify({ kind: "posted", step: step({ id: "iso-reply", row: ROW }) })}\n`,
    );
    const finished = (): string => "--row gone: that row is already done";
    const retried = await appendHandPost({
      admitRow: finished,
      home,
      nowIso: NOW,
      register: fileHandRegister(),
      step: step({ id: "iso-reply", row: ROW }),
      supersedes: "iso-drafts",
    });
    expect(unwrap(retried).appended).toBe(false);
    expect(unwrap(await readOpenHandSteps({ home, register: fileHandRegister() })).steps.map((s) => s.id)).toEqual([
      "iso-reply",
    ]);
    const fresh = await appendHandPost({
      admitRow: finished,
      home,
      nowIso: NOW,
      register: fileHandRegister(),
      step: step({ id: "iso-next", row: ROW }),
      supersedes: "iso-reply",
    });
    expect(unwrapErr(fresh)).toEqual(
      HandStepErrors.rowNotNameable({ row: ROW, why: "--row gone: that row is already done" }),
    );
    expect(registerLines().length).toBe(3);
  });
});
