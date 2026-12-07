/*
 * The proof home's pure half: which home each half of a call run takes, and whether a worktree console's run record
 * proves it records into the proof home. The live-store refusal itself is the console gate's, untouched
 * (`src/__tests__/unit/cli/commands/talk/consoleOrigin.test.ts`).
 */
import { describe, expect, it } from "vitest";

import type { ConsoleRunRecord } from "../../../checkouts/consoleBuild.js";
import {
  callRunHomes,
  callStoreHomesToWatch,
  proofConsoleRecordVerdict,
  proofProcessStands,
  sameConsoleRecord,
} from "../../../desktop/e2eCallHomes.js";
import { DesktopE2eErrors } from "../../../desktop/e2eErrors.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const MAIN = "/repo/slopweaver";
const OTHER = "/repo/clone-b";
const WORKTREE = "/repo/slopweaver/.claude/worktrees.noindex/leg";
const OWNER_HOME = "/Users/acme/.slopweaver";
const PROOF = "/tmp/proof-home";

describe("callRunHomes", () => {
  it("keeps every role on the owner's home for a call on the owner's console, however it is spelled", () => {
    const homes = callRunHomes({
      calling: true,
      checkout: `${MAIN}/`,
      declared: [OTHER, MAIN],
      ownerHome: OWNER_HOME,
      proofHome: undefined,
    });
    expect(unwrap(homes)).toEqual({ callStoreHome: OWNER_HOME, ownerHome: OWNER_HOME, proofHome: undefined });
  });

  it("records a worktree's calls in its proof home while the owner's home keeps the safety reads", () => {
    const homes = callRunHomes({
      calling: true,
      checkout: WORKTREE,
      declared: [MAIN],
      ownerHome: OWNER_HOME,
      proofHome: PROOF,
    });
    expect(unwrap(homes)).toEqual({ callStoreHome: PROOF, ownerHome: OWNER_HOME, proofHome: PROOF });
  });

  it("refuses a worktree's call leg with no proof home, before anything launches", () => {
    const refused = unwrapErr(
      callRunHomes({
        calling: true,
        checkout: WORKTREE,
        declared: [MAIN, OTHER],
        ownerHome: OWNER_HOME,
        proofHome: undefined,
      }),
    );
    expect(refused).toEqual(DesktopE2eErrors.callProofHomeRequired({ checkout: WORKTREE, declared: [MAIN, OTHER] }));
    expect(refused.message).toContain("pass --proof-home <empty dir>");
  });

  it("says none are declared when the owner's profile declares no checkout", () => {
    const refused = unwrapErr(
      callRunHomes({ calling: true, checkout: MAIN, declared: [], ownerHome: OWNER_HOME, proofHome: undefined }),
    );
    expect(refused.message).toContain("(none declared)");
  });

  it("refuses a proof home on the owner's own console", () => {
    const refused = unwrapErr(
      callRunHomes({ calling: true, checkout: MAIN, declared: [MAIN], ownerHome: OWNER_HOME, proofHome: PROOF }),
    );
    expect(refused).toEqual(DesktopE2eErrors.callProofHomeUnwanted({ why: "owner-console" }));
  });

  it("refuses a proof home on a run that places no call", () => {
    const refused = unwrapErr(
      callRunHomes({ calling: false, checkout: WORKTREE, declared: [MAIN], ownerHome: OWNER_HOME, proofHome: PROOF }),
    );
    expect(refused).toEqual(DesktopE2eErrors.callProofHomeUnwanted({ why: "no-call" }));
  });

  it("takes a worktree for a walk with no call, on the owner's home", () => {
    const homes = callRunHomes({
      calling: false,
      checkout: WORKTREE,
      declared: [MAIN],
      ownerHome: OWNER_HOME,
      proofHome: undefined,
    });
    expect(unwrap(homes).callStoreHome).toBe(OWNER_HOME);
  });
});

/** A worktree console's record, started on the proof home. */
const RECORD: ConsoleRunRecord = {
  home: PROOF,
  pid: 4242,
  port: 3001,
  production: undefined,
  startedIso: "2026-12-07T12:00:00Z",
  worktree: WORKTREE,
};

describe("proofConsoleRecordVerdict", () => {
  it("takes a record for this checkout started on the proof home", () => {
    expect(unwrap(proofConsoleRecordVerdict({ checkout: WORKTREE, proofHome: `${PROOF}/`, record: RECORD }))).toEqual(
      RECORD,
    );
  });

  it("refuses when no record was written", () => {
    const refused = unwrapErr(proofConsoleRecordVerdict({ checkout: WORKTREE, proofHome: PROOF, record: undefined }));
    expect([refused.code, refused.message]).toEqual([
      "CALL_CONSOLE_HOME_UNPROVEN",
      DesktopE2eErrors.callConsoleHomeUnproven({ checkout: WORKTREE, detail: "no console run record was written" })
        .message,
    ]);
  });

  it("refuses a record from before the home field rather than assume the default home", () => {
    const refused = unwrapErr(
      proofConsoleRecordVerdict({ checkout: WORKTREE, proofHome: PROOF, record: { ...RECORD, home: undefined } }),
    );
    expect(refused.message).toContain("carries no home");
  });

  it("refuses a console serving on any other home, the owner's live one included", () => {
    const refused = unwrapErr(
      proofConsoleRecordVerdict({ checkout: WORKTREE, proofHome: PROOF, record: { ...RECORD, home: OWNER_HOME } }),
    );
    expect(refused.message).toContain(`it serves on ${OWNER_HOME}, not the proof home ${PROOF}`);
  });

  it("refuses a record naming another checkout", () => {
    const refused = unwrapErr(
      proofConsoleRecordVerdict({ checkout: WORKTREE, proofHome: PROOF, record: { ...RECORD, worktree: MAIN } }),
    );
    expect(refused.message).toContain(`the run record names ${MAIN}, not this checkout`);
  });
});

describe("sameConsoleRecord", () => {
  it("takes the very record the run proved", () => {
    expect(sameConsoleRecord({ now: { ...RECORD }, proved: RECORD })).toBe(true);
  });

  it("refuses a server swapped in since, or a record gone", () => {
    expect([
      sameConsoleRecord({ now: { ...RECORD, pid: 4243 }, proved: RECORD }),
      sameConsoleRecord({ now: { ...RECORD, startedIso: "2026-12-07T12:05:00Z" }, proved: RECORD }),
      sameConsoleRecord({ now: { ...RECORD, home: OWNER_HOME }, proved: RECORD }),
      sameConsoleRecord({ now: undefined, proved: RECORD }),
    ]).toEqual([false, false, false, false]);
  });

  // Codex review pass 2 (proof-console-pid-reuse): every other field matching once let a rewritten record pass.
  it("refuses a record rewritten as a production server, or onto another build", () => {
    const built = { sha: "a".repeat(40), slot: ".next-serve-a" };
    expect([
      sameConsoleRecord({ now: { ...RECORD, production: built }, proved: RECORD }),
      sameConsoleRecord({
        now: { ...RECORD, production: { ...built, slot: ".next-serve-b" } },
        proved: { ...RECORD, production: built },
      }),
      sameConsoleRecord({ now: { ...RECORD, production: { ...built } }, proved: { ...RECORD, production: built } }),
    ]).toEqual([false, false, true]);
  });
});

describe("proofProcessStands", () => {
  const STAMP = "Mon Dec  7 13:30:00 2026";

  it("stands while the same live process holds the pid", () => {
    expect(proofProcessStands({ identity: { running: true, start: STAMP, zombie: false }, provedStart: STAMP })).toBe(
      true,
    );
  });

  // The review's counterexample: the proved server died leaving its record, and its pid went to another console.
  it("refuses a reused pid, a zombie, a stamp ps could not give, and a gone process", () => {
    expect([
      proofProcessStands({
        identity: { running: true, start: "Mon Dec  7 13:41:09 2026", zombie: false },
        provedStart: STAMP,
      }),
      proofProcessStands({ identity: { running: true, start: STAMP, zombie: true }, provedStart: STAMP }),
      proofProcessStands({ identity: { running: true, start: undefined, zombie: false }, provedStart: STAMP }),
      proofProcessStands({ identity: { running: false, start: undefined, zombie: false }, provedStart: STAMP }),
    ]).toEqual([false, false, false, false]);
  });
});

describe("callStoreHomesToWatch", () => {
  it("watches the proof home and the owner's live store on a proof run", () => {
    expect(callStoreHomesToWatch({ homes: { callStoreHome: PROOF, ownerHome: OWNER_HOME } })).toEqual([
      PROOF,
      OWNER_HOME,
    ]);
  });

  it("watches the owner's store once when it is the call store", () => {
    expect(callStoreHomesToWatch({ homes: { callStoreHome: OWNER_HOME, ownerHome: `${OWNER_HOME}/` } })).toEqual([
      OWNER_HOME,
    ]);
  });
});
