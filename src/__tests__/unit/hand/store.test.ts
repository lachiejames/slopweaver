/**
 * The hand-step register's read and write contract, through the port a test keeps in its home's files.
 *
 * The torn-tail and register-lock cases went with the file register: a store transaction cannot tear.
 * deleted-with-code: findTailMend, unreadBesideTornTail, handRegisterPath
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { donePressSettle } from "../../../hand/donePress.js";
import { HandStepErrors } from "../../../hand/errors.js";
import { handHomeFilePaths } from "../../../hand/registerHomeFiles.js";
import { buildSettledRow, openHandSteps, parseHandLine } from "../../../hand/row.js";
import { buildHandStep, DID_CAP, type HandStep, type HandStepDraft } from "../../../hand/step.js";
import { appendHandRow, readOpenHandSteps } from "../../../hand/store.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { fileHandRegister, unavailableHandRegister } from "../../handRegisterFixture.js";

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

describe("the register round trip", () => {
  it("writes one line per row and reads back the identical step", async () => {
    const posted = step({ literal: 'echo "});"' });
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: posted } }));
    const open = unwrap(await readOpenHandSteps({ register: fileHandRegister(), home }));
    expect(open.steps).toEqual([posted]);
    expect(open.unparsed).toEqual([]);
    expect(readFileSync(registerPath(), "utf8").trimEnd().split("\n").length).toBe(1);
  });

  it("is IDEMPOTENT on an identical re-post, so a retry writes nothing", async () => {
    const row = { kind: "posted", step: step() } as const;
    expect(unwrap(await appendHandRow({ register: fileHandRegister(), home, row })).appended).toBe(true);
    expect(unwrap(await appendHandRow({ register: fileHandRegister(), home, row })).appended).toBe(false);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.length).toBe(1);
  });

  it("refuses a second posting of one id that DISAGREES, naming the field", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ what: "Sign in somewhere else" }) },
      }),
    );
    expect(error.code).toBe("STEP_ID_CONFLICT");
    expect(error.message).toContain("disagree about what");
  });

  it("settles a step, and it stops being open", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { bySession: "workspace:129", did: "signed in", id: "gcloud-signin", kind: "settled", settledIso: NOW },
      }),
    );
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([]);
  });

  it("refuses a settling of an id nothing open carries, INSIDE the store", async () => {
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { bySession: "x", did: "done", id: "never-posted", kind: "settled", settledIso: NOW },
      }),
    );
    expect(error).toEqual(HandStepErrors.unknownStep({ id: "never-posted" }));
  });

  it("reports an install with no register as empty, never as a failure", async () => {
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([]);
  });

  it("REPORTS a line it cannot parse and still reads the rest, naming the line", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const good = readFileSync(registerPath(), "utf8").trimEnd();
    writeFileSync(registerPath(), `{not json}\n${good}\n`);
    const read = unwrap(await readOpenHandSteps({ register: fileHandRegister(), home }));
    expect(read.steps.map((s) => s.id)).toEqual(["gcloud-signin"]);
    expect(read.unparsed.length).toBe(1);
    expect(read.unparsed[0]!.code).toBe("CORRUPT_ROW");
    expect(read.unparsed[0]!.message).toBe("line 1 of the hand-step register is not a complete row: it is not JSON");
  });

  it("REFUSES a register whose store it cannot reach, never reporting it empty", async () => {
    const error = unwrapErr(await readOpenHandSteps({ register: unavailableHandRegister(), home }));
    expect(error.code).toBe("REGISTER_STORE_UNAVAILABLE");
    expect(error).toEqual(
      HandStepErrors.registerStoreUnavailable({ doing: "be opened", reason: "the test store is down" }),
    );
  });

  it("refuses an append over a store it cannot reach, and never reads that as an empty register", async () => {
    const error = unwrapErr(
      await appendHandRow({ register: unavailableHandRegister(), home, row: { kind: "posted", step: step() } }),
    );
    expect(error.code).toBe("REGISTER_STORE_UNAVAILABLE");
    expect(error).toEqual(
      HandStepErrors.registerStoreUnavailable({ doing: "be opened", reason: "the test store is down" }),
    );
  });

  it("reads back an account the length of the one that bricked the live register", async () => {
    const account = `NOBODY DID IT — the step was wrong and is withdrawn. ${"x".repeat(430)}`;
    expect(account.length).toBe(483);
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { bySession: "s", did: account, id: "gcloud-signin", kind: "settled", settledIso: NOW },
      }),
    );
    const read = unwrap(await readOpenHandSteps({ register: fileHandRegister(), home }));
    expect(read.unparsed).toEqual([]);
    expect(read.steps).toEqual([]);
  });

  it("REFUSES to write a row its own reader could not read back, and writes nothing", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const before = readFileSync(registerPath(), "utf8");
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { bySession: "s", did: "x".repeat(DID_CAP + 1), id: "gcloud-signin", kind: "settled", settledIso: NOW },
      }),
    );
    expect(error.code).toBe("UNWRITABLE_ROW");
    expect(error.message).toContain("could not read it back");
    expect(error.message).toContain("2001 characters and the cap is 2000");
    expect(readFileSync(registerPath(), "utf8")).toBe(before);
  });

  it("carries the unparseable lines out on an APPEND receipt too", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const good = readFileSync(registerPath(), "utf8").trimEnd();
    writeFileSync(registerPath(), `${good}\n{not json}\n`);
    const receipt = unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ id: "second-step" }) },
      }),
    );
    expect(receipt.appended).toBe(true);
    expect(receipt.unparsed.map((problem) => problem.code)).toEqual(["CORRUPT_ROW"]);
  });

  it("treats adding a context to a held step as a CONFLICT, never as an amendment", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ context: "work" }) },
      }),
    );
    expect(error.code).toBe("STEP_ID_CONFLICT");
    expect(error.message).toContain("disagree about context");
  });

  it("carries a stated context back off the wire, so the console reads a field and not the prose", () => {
    const line =
      '{"kind":"posted","step":{"id":"policy-pack","what":"Give your word on the policy pack","unblocks":"x",' +
      '"witness":"y","postedIso":"i","postedBy":"b","context":"work"}}';
    const row = unwrap(parseHandLine({ line, lineNumber: 1 }));
    expect(row.kind).toBe("posted");
    expect(openHandSteps({ rows: [row] })[0]!.context).toBe("work");
  });

  it("reads a line with no unaddressed of its own as absent, whatever the prototype carries", () => {
    const line =
      '{"kind":"posted","step":{"id":"policy-pack","what":"Give your word on the policy pack","unblocks":"x",' +
      '"witness":"y","postedIso":"i","postedBy":"b"}}';
    const prototype: Record<string, unknown> = Object.prototype as Record<string, unknown>;
    prototype["unaddressed"] = 7;
    try {
      const row = unwrap(parseHandLine({ line, lineNumber: 1 }));
      expect(openHandSteps({ rows: [row] }).map((open) => [open.id, Object.hasOwn(open, "unaddressed")])).toEqual([
        ["policy-pack", false],
      ]);
    } finally {
      delete prototype["unaddressed"];
    }
  });

  it("refuses a line whose context is a third value, rather than reading it as absence", () => {
    const line =
      '{"kind":"posted","step":{"id":"policy-pack","what":"Give your word","unblocks":"x","witness":"y",' +
      '"postedIso":"i","postedBy":"b","context":"acme"}}';
    const error = unwrapErr(parseHandLine({ line, lineNumber: 7 }));
    expect(error.code).toBe("CORRUPT_ROW");
    expect(error.message).toContain("line 7");
    expect(error.message).toContain("context is `slopweaver` or `work`");
  });

  it("carries a check-in back off the wire, so every surface can rank it last", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ checkIn: true }) },
      }),
    );
    const read = readFileSync(registerPath(), "utf8").trimEnd();
    const row = unwrap(parseHandLine({ line: read, lineNumber: 1 }));
    expect(openHandSteps({ rows: [row] })[0]!.checkIn).toBe(true);
  });

  it("carries a step's details back off the wire, line for line", async () => {
    const details = [
      "NEW   atlas-hex — 12:00Z, 2× in 24h: exit 1",
      "STILL resync-corpus-slack — 10:00Z, once: died mid-run",
    ];
    unwrap(
      await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step({ details }) } }),
    );
    expect(
      unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((open) => open.details),
    ).toEqual([details]);
  });

  it("treats changing a held step's details as a CONFLICT, never as an amendment", async () => {
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ details: ["NEW   a"] }) },
      }),
    );
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ details: ["NEW   b"] }) },
      }),
    );
    expect(error.code).toBe("STEP_ID_CONFLICT");
    expect(error.message).toContain("disagree about details");
  });

  it("refuses a line whose details break the schema's cap, rather than reading a cut list", () => {
    const line =
      '{"kind":"posted","step":{"id":"fleet","what":"Check fleet health","unblocks":"x","witness":"y",' +
      `"postedIso":"i","postedBy":"b","details":${JSON.stringify(Array.from({ length: 13 }, () => "x"))}}}`;
    const error = unwrapErr(parseHandLine({ line, lineNumber: 4 }));
    expect(error.code).toBe("CORRUPT_ROW");
    expect(error.message).toContain("details carries 13 lines and the cap is 12");
  });

  it("treats marking a held step a check-in as a CONFLICT, never as an amendment", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ checkIn: true }) },
      }),
    );
    expect(error.code).toBe("STEP_ID_CONFLICT");
    expect(error.message).toContain("disagree about checkIn");
  });

  it("refuses a line whose checkIn is anything but true, rather than reading it as absence", () => {
    const line =
      '{"kind":"posted","step":{"id":"try-now-page","what":"Try the Now page","unblocks":"x","witness":"y",' +
      '"postedIso":"i","postedBy":"b","checkIn":false}}';
    const error = unwrapErr(parseHandLine({ line, lineNumber: 3 }));
    expect(error.code).toBe("CORRUPT_ROW");
    expect(error.message).toContain("checkIn is `true` or absent");
  });

  it("re-validates on READ, so a hand-written row breaking a rule is refused", () => {
    const shoutingId =
      '{"kind":"posted","step":{"id":"NOT A SLUG","what":"Sign in","unblocks":"x","witness":"y","postedIso":"i","postedBy":"b"}}';
    const error = unwrapErr(parseHandLine({ line: shoutingId, lineNumber: 4 }));
    expect(error.code).toBe("CORRUPT_ROW");
    expect(error.message).toContain("line 4");
    expect(error.message).toContain("is not a step id");
  });
});

describe("openHandSteps — oldest first, by no other key", () => {
  it("orders by postedIso and by nothing else", () => {
    const later = step({ id: "later-one", postedIso: "2026-09-19T09:00:00.000Z" });
    const earlier = step({ id: "earlier-one", postedIso: "2026-09-19T01:00:00.000Z" });
    const open = openHandSteps({
      rows: [
        { kind: "posted", step: later },
        { kind: "posted", step: earlier },
      ],
    });
    expect(open.map((s) => s.id)).toEqual(["earlier-one", "later-one"]);
  });
});

describe("donePressSettle — a Done settles at the owner's press, not at the reconcile", () => {
  it("stamps the settle at the press instant the marker carries", () => {
    expect(
      unwrap(
        donePressSettle({ nowIso: NOW, stamp: "2026-09-19T04:00:00.000Z", writtenIso: "2026-09-19T04:30:00.000Z" }),
      ),
    ).toEqual({
      did: "the owner pressed Done on the note (2026-09-19T04:00:00.000Z)",
      settledIso: "2026-09-19T04:00:00.000Z",
    });
  });

  it("settles at the marker's write time when its stamp is no date or none", () => {
    expect(unwrap(donePressSettle({ nowIso: NOW, stamp: "stamp", writtenIso: "2026-09-19T04:30:00.000Z" }))).toEqual({
      did: "the owner pressed Done on the note (stamp)",
      settledIso: "2026-09-19T04:30:00.000Z",
    });
    expect(unwrap(donePressSettle({ nowIso: NOW, stamp: "", writtenIso: "2026-09-19T04:30:00.000Z" }))).toEqual({
      did: "the owner pressed Done on the note",
      settledIso: "2026-09-19T04:30:00.000Z",
    });
  });

  it("refuses rather than settling at now when neither instant reads, or both are later than now", () => {
    expect(unwrapErr(donePressSettle({ nowIso: NOW, stamp: "stamp", writtenIso: null })).code).toBe("INVALID_FIELD");
    expect(
      unwrapErr(
        donePressSettle({ nowIso: NOW, stamp: "2026-09-20T00:00:00.000Z", writtenIso: "2026-09-20T00:00:00.000Z" }),
      ).message,
    ).toContain("a Done marker's press instant reads from neither");
  });
});

describe("a settling the register could not read back is refused at the WRITE", () => {
  it("refuses an empty `did` by name, not as 'empty or past its cap'", () => {
    const error = unwrapErr(buildSettledRow({ draft: { bySession: "s", did: "   ", id: "x", settledIso: NOW } }));
    expect(error.code).toBe("INVALID_FIELD");
    expect(error.message).toBe("did is required and was empty");
  });

  it("refuses an over-cap `did` by name, quoting both numbers", () => {
    const error = unwrapErr(
      buildSettledRow({ draft: { bySession: "s", did: "x".repeat(DID_CAP + 1), id: "x", settledIso: NOW } }),
    );
    expect(error.code).toBe("INVALID_FIELD");
    expect(error.message).toContain("is 2001 characters and the cap is 2000");
  });

  it("accepts a paragraph, which is what the field is for", () => {
    const row = unwrap(
      buildSettledRow({ draft: { bySession: "s", did: "  signed in, twice.  ", id: "x", settledIso: NOW } }),
    );
    expect(row.did).toBe("signed in, twice.");
  });
});

describe("a register line written before board rows reads back as it always printed", () => {
  it("keeps cites before context, the order `hand list --json` has always shown", async () => {
    const line = JSON.stringify({
      kind: "posted",
      step: {
        ...step({ id: "legacy-step" }),
        cites: ["https://github.com/lachiejames/slopweaver/pull/1420"],
        context: "work",
      },
    });
    mkdirSync(dirname(registerPath()), { recursive: true });
    writeFileSync(registerPath(), `${line}\n`);
    expect(JSON.stringify(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps[0])).toContain(
      '"cites":["https://github.com/lachiejames/slopweaver/pull/1420"],"context":"work"',
    );
  });
});

describe("the posting form is fenced at the store, so no writer can skip it", () => {
  it("refuses a directly appended decision that opens and carries nothing, and writes no bytes", async () => {
    const decision = step({
      id: "mon-recipe-store-backup-daily",
      unaddressed: "the backup runs on this machine and has no page",
      url: undefined,
      what: "Choose restart, repair, or retire for store-backup-daily — stopped firing",
    });

    const error = unwrapErr(
      await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: decision } }),
    );

    expect(error.code).toBe("DECISION_WITHOUT_ASK");
    expect(existsSync(registerPath())).toBe(false);
  });

  it("checks the line it RECORDS, so a step rewritten on its way to the file is refused", async () => {
    const plain = step({ unaddressed: "the backup runs on this machine and has no page", url: undefined });
    const disguised = {
      ...plain,
      toJSON: () => ({ ...plain, what: "Choose restart, repair, or retire for backup — stopped firing" }),
    };

    const error = unwrapErr(
      await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: disguised } }),
    );

    expect(error.code).toBe("DECISION_WITHOUT_ASK");
    expect(existsSync(registerPath())).toBe(false);
  });

  it("round-trips a step that carries its decision", async () => {
    const carried = step({
      decision: {
        lean: "Repair, then restart.",
        options: [
          { letter: "A", option: "Restart it now", tradeoff: "output returns first, may stop again" },
          { letter: "B", option: "Repair, then restart it", tradeoff: "promise holds, output absent meanwhile" },
        ],
        problem: "store-backup-daily stopped firing.",
        stakes: { blastRadius: "store-backup-daily", risk: "It stays silent.", stillReal: "This pass read it." },
      },
      id: "mon-recipe-store-backup-daily",
      url: "http://localhost:3000/queue?open=hand%3Amon-recipe-store-backup-daily",
      what: "Choose restart, repair, or retire for store-backup-daily — stopped firing",
    });
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: carried } }));

    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps).toEqual([carried]);
  });

  it.each([
    [
      "a go-ahead carrying nothing to weigh",
      { unaddressed: "said on the call", url: undefined, what: "Say the word if you want the stale lease cleared" },
      "go-ahead",
    ],
    [
      "a step saying nowhere it happens",
      { url: undefined, what: "Tell Sadie the cutover moved to Monday" },
      "say where",
    ],
  ])("refuses %s appended directly, and writes no bytes", async (_shape, over, fragment) => {
    const error = unwrapErr(
      await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step(over) } }),
    );

    expect(error.message).toContain(fragment);
    expect(existsSync(registerPath())).toBe(false);
  });

  it("treats a changed reason for having no address as a CONFLICT, never as an amendment", async () => {
    const why = { url: undefined, what: "Tell Sadie the cutover moved to Monday, so she can plan" } as const;
    unwrap(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ ...why, unaddressed: "said on the call" }) },
      }),
    );
    const error = unwrapErr(
      await appendHandRow({
        register: fileHandRegister(),
        home,
        row: { kind: "posted", step: step({ ...why, unaddressed: "said in person" }) },
      }),
    );
    expect(error.code).toBe("STEP_ID_CONFLICT");
    expect(error.message).toContain("disagree about unaddressed");
  });
});
