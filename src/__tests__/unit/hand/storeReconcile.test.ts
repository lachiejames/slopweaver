import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { laterLedgerDir, laterPressed } from "../../../hand/laterPresses.js";
import { dismissHandNote, markerPaths } from "../../../hand/note/markers.js";
import { reconcileHandSteps } from "../../../hand/reconcile.js";
import { handHomeFilePaths } from "../../../hand/registerHomeFiles.js";
import { buildHandStep, DID_CAP, type HandStep, type HandStepDraft } from "../../../hand/step.js";
import { appendHandRow, readOpenHandSteps } from "../../../hand/store.js";
import { unwrap } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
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

/**
 * Write one marker exactly where the panel writes it, creating the directory the note would have made, its
 * file dated at `NOW` so the fixture clock can read the press.
 *
 * @param id the step the marker answers for
 * @param answer `done` or `later`
 * @param stamp the bytes the panel wrote, which the reconcile quotes back
 */
function marker({ id, answer, stamp }: { id: string; answer: "done" | "later"; stamp: string }): void {
  const markerDir = stateHomePaths({ home }).handNoteDismiss;
  mkdirSync(markerDir, { recursive: true });
  const path = join(markerDir, `${id}.${answer}`);
  writeFileSync(path, stamp);
  utimesSync(path, new Date(NOW), new Date(NOW));
}

const ROW = "store-backup-daily-stopped-firing-the-pass-643";

/** A board doc for `slug` under this home, with a journal closing it when `closed`. */
function boardRow({ slug, closed }: { slug: string; closed: boolean }): void {
  const paths = stateHomePaths({ home });
  mkdirSync(paths.handovers, { recursive: true });
  mkdirSync(paths.runs, { recursive: true });
  writeFileSync(join(paths.handovers, `${slug}.md`), `---\nslug: ${slug}\nstatus: ready\n---\n# doc\n`);
  if (closed) {
    writeFileSync(
      join(paths.runs, `${slug}.jsonl`),
      `${JSON.stringify({ atIso: "2026-09-27T05:04:35.000Z", kind: "closed", residue: [], summary: "merged as #1398" })}\n`,
    );
  }
}

/** Every line the register holds, in order. */
function registerLines(): readonly string[] {
  return readFileSync(registerPath(), "utf8").trim().split("\n");
}

describe("reconcileHandSteps — the owner's click becomes a row", () => {
  it("settles a step on a `done` marker, quoting the marker's own stamp", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    marker({ answer: "done", id: "gcloud-signin", stamp: "2026-09-19 04:54:19 +0000\n" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:129", home, nowIso: NOW }),
    );
    expect(outcome.settled).toEqual(["gcloud-signin"]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([]);
    expect(readFileSync(registerPath(), "utf8")).toContain(
      '"did":"the owner pressed Done on the note (2026-09-19 04:54:19 +0000)"',
    );
    expect(readFileSync(registerPath(), "utf8")).toContain('"settledIso":"2026-09-19T04:54:19.000Z"');
  });

  it("CONSUMES a `later` marker and records nothing — a closed window is not finished work", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    unwrap(dismissHandNote({ home, id: "gcloud-signin", nowIso: NOW }));
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:129", home, nowIso: NOW }),
    );
    expect(outcome.deferred).toEqual(["gcloud-signin"]);
    expect(outcome.settled).toEqual([]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "gcloud-signin",
    ]);
  });

  it("remembers a consumed Later in the ledger while the step is open, and drops it once the step settles", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    unwrap(dismissHandNote({ home, id: "gcloud-signin", nowIso: NOW }));
    unwrap(await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }));
    expect([...unwrap(laterPressed({ home }))]).toEqual(["gcloud-signin"]);
    marker({ answer: "done", id: "gcloud-signin", stamp: "stamp\n" });
    unwrap(await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }));
    unwrap(await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }));
    expect([...unwrap(laterPressed({ home }))]).toEqual([]);
  });

  it("keeps the `later` marker when the ledger will not take it, and names the failure once", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    unwrap(dismissHandNote({ home, id: "gcloud-signin", nowIso: NOW }));
    writeFileSync(laterLedgerDir({ home }), "not a directory");
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.unrecordedLaters.map((problem) => problem.code)).toEqual(["LATER_LEDGER"]);
    expect(existsSync(join(stateHomePaths({ home }).handNoteDismiss, "gcloud-signin.later"))).toBe(true);
  });

  it("consumes each marker, so a second reconcile is a no-op", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    unwrap(dismissHandNote({ home, id: "gcloud-signin", nowIso: NOW }));
    unwrap(await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:129", home, nowIso: NOW }));
    const again = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:129", home, nowIso: NOW }),
    );
    expect(again.deferred).toEqual([]);
    expect(again.settled).toEqual([]);
  });

  it("skips a `done` marker naming a step already settled in a terminal", async () => {
    marker({ answer: "done", id: "never-posted", stamp: "stamp\n" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:129", home, nowIso: NOW }),
    );
    expect(outcome.settled).toEqual([]);
    expect(outcome.deferred).toEqual([]);
  });

  it("names every one of one step's marker paths, snoozes and kind answers included, so a raise can clear a stale one", () => {
    const suffixes = ["done", "later", "snooze-1h", "snooze-3h", "snooze-tomorrow", "mute-kind", "when-worse"];
    expect(markerPaths({ id: "gcloud-signin", markerDir: "/tmp/m" })).toEqual(
      suffixes.map((suffix) => `/tmp/m/gcloud-signin.${suffix}`),
    );
  });

  it("writes a `later` and never a `done` when a verb takes the note down", () => {
    const path = unwrap(dismissHandNote({ home, id: "gcloud-signin", nowIso: NOW }));
    expect(path).toBe(join(stateHomePaths({ home }).handNoteDismiss, "gcloud-signin.later"));
    expect(readFileSync(path, "utf8")).toBe(`${NOW}\n`);
  });

  it("reports no markers on an install where the note has never run", async () => {
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:129", home, nowIso: NOW }),
    );
    expect(outcome.settled).toEqual([]);
    expect(outcome.deferred).toEqual([]);
  });
});

describe("a done marker is HELD, never thrown away, while the register has a line it cannot read", () => {
  it("leaves the marker on disk and names the id it held", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const good = readFileSync(registerPath(), "utf8").trimEnd();
    writeFileSync(registerPath(), `{not json}\n${good}\n`);
    marker({ answer: "done", id: "not-readable-yet", stamp: "stamp\n" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.held).toEqual(["not-readable-yet"]);
    expect(outcome.settled).toEqual([]);
    expect(existsSync(join(stateHomePaths({ home }).handNoteDismiss, "not-readable-yet.done"))).toBe(true);
  });

  it("CONSUMES the same marker once the register reads clean, because then the id really is absent", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    marker({ answer: "done", id: "not-readable-yet", stamp: "stamp\n" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.held).toEqual([]);
    expect(existsSync(join(stateHomePaths({ home }).handNoteDismiss, "not-readable-yet.done"))).toBe(false);
  });
});

describe("one Done press that will not record never stops the others", () => {
  it("settles the good press, keeps the bad marker and names it", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "a-step" }) },
      }),
    );
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "z-step" }) },
      }),
    );
    marker({ answer: "done", id: "a-step", stamp: "stamp\n" });
    marker({ answer: "done", id: "z-step", stamp: `${"x".repeat(DID_CAP)}\n` });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.settled).toEqual(["a-step"]);
    expect(outcome.unsettledMarkers.map((entry) => [entry.id, entry.problem.code])).toEqual([
      ["z-step", "INVALID_FIELD"],
    ]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "z-step",
    ]);
    expect(existsSync(join(stateHomePaths({ home }).handNoteDismiss, "a-step.done"))).toBe(false);
    expect(existsSync(join(stateHomePaths({ home }).handNoteDismiss, "z-step.done"))).toBe(true);
  });
});

describe("a marker that will not come off disk", () => {
  it("is reported beside the pass, never thrown out of it", async () => {
    mkdirSync(join(stateHomePaths({ home }).handNoteDismiss, "not-a-file.later"), { recursive: true });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.unremovedMarkers.map((problem) => problem.code)).toEqual(["STORE_UNREADABLE"]);
  });
});

describe("reconcileHandSteps — a card whose row finished leaves on evidence", () => {
  it("settles a step whose row closed, with no marker directory at all, and tells its note to close", async () => {
    boardRow({ closed: true, slug: ROW });
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "store-backup-lease", row: ROW }) },
      }),
    );
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:374", home, nowIso: NOW }),
    );
    expect(outcome.evidenceSettled).toEqual(["store-backup-lease"]);
    expect(outcome.evidenceProblems).toEqual([]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([]);
    expect(JSON.parse(registerLines()[1]!).did).toBe(`retracted by evidence — row ${ROW} is done, no hand touched it`);
    expect(existsSync(join(stateHomePaths({ home }).handNoteDismiss, "store-backup-lease.later"))).toBe(true);
  });

  it("takes down both halves of a re-cut cut short before its settling, once the row they name finishes", async () => {
    boardRow({ closed: false, slug: ROW });
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "iso-drafts", row: ROW }) },
      }),
    );
    // The posting half of an interrupted `--supersedes` append, written as the torn append left it.
    const posting = JSON.stringify({ kind: "posted", step: step({ id: "iso-reply", row: ROW }) });
    writeFileSync(registerPath(), `${readFileSync(registerPath(), "utf8")}${posting}\n`);
    boardRow({ closed: true, slug: ROW });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "workspace:374", home, nowIso: NOW }),
    );
    expect(outcome.evidenceSettled).toEqual(["iso-drafts", "iso-reply"]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([]);
  });

  it("keeps a step whose row is still open, and one that names no row", async () => {
    boardRow({ closed: false, slug: ROW });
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
        row: { kind: "posted", step: step({ id: "standalone-card" }) },
      }),
    );
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.evidenceSettled).toEqual([]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "row-card",
      "standalone-card",
    ]);
  });

  it("keeps a step whose row is missing and reports the row, never reading absence as done", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "row-card", row: ROW }) },
      }),
    );
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.evidenceSettled).toEqual([]);
    expect(outcome.evidenceProblems.map((problem) => problem.code)).toEqual(["ROW_MISSING"]);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "row-card",
    ]);
  });

  it("is a no-op on the second pass", async () => {
    boardRow({ closed: true, slug: ROW });
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "row-card", row: ROW }) },
      }),
    );
    unwrap(await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }));
    const lines = registerLines().length;
    expect(
      unwrap(await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }))
        .evidenceSettled,
    ).toEqual([]);
    expect(registerLines().length).toBe(lines);
  });

  it("settles a Done press and a finished row in the same pass, each once", async () => {
    boardRow({ closed: true, slug: ROW });
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "pressed", row: ROW }) },
      }),
    );
    marker({ answer: "done", id: "pressed", stamp: "stamp\n" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: NOW }),
    );
    expect(outcome.settled).toEqual(["pressed"]);
    expect(outcome.evidenceSettled).toEqual([]);
    expect(registerLines().length).toBe(2);
  });
});
