/**
 * The fleet domain's error factory: each variant carries its own code, the fields a caller branches on, and a
 * message a verb can print as it is.
 */
import { describe, expect, it } from "vitest";

import { FleetErrors } from "../../../fleet/errors.js";

describe("FleetErrors", () => {
  it("names the file and the rewrite command when a configuration is invalid", () => {
    const error = FleetErrors.configInvalid({ path: "/h/fleet/config.json", why: "not an object" });
    expect(error.code).toBe("CONFIG_INVALID");
    expect(error.message).toBe(
      "/h/fleet/config.json is not a valid fleet configuration (not an object) — fix it, rewrite it with `slopweaver fleet configure --capacity <n>`, or remove it with `--clear`",
    );
  });

  it("carries the path and an Error's own message for an I/O failure", () => {
    const error = FleetErrors.io({ cause: new Error("EACCES"), path: "/h/fleet/resume.jsonl" });
    expect(error).toEqual({
      code: "IO_FAILED",
      message: "/h/fleet/resume.jsonl: EACCES",
      path: "/h/fleet/resume.jsonl",
    });
  });

  it("stringifies a thrown non-Error for an I/O failure", () => {
    const error = FleetErrors.io({ cause: "disk full", path: "/h/x" });
    expect(error.message).toBe("/h/x: disk full");
  });

  it("names the pid holding the lock", () => {
    const error = FleetErrors.lockHeld({ detail: "held by pid 4242" });
    expect(error).toEqual({
      code: "LOCK_HELD",
      detail: "held by pid 4242",
      message:
        "the recovery lock was not free, so this pass touched nothing — its progress is on the sessions page (held by pid 4242)",
    });
  });

  it("names the linked hop a Recovery check would not follow", () => {
    expect(FleetErrors.scratchLinked({ path: "/h/sessions" })).toEqual({
      code: "SCRATCH_LINKED",
      message: "/h/sessions is a link, so the Recovery check neither made nor removed anything through it",
      path: "/h/sessions",
    });
  });

  it("names the request and the reply kind when the desktop app answers something else", () => {
    expect(FleetErrors.appAnswerUnexpected({ kind: "closed", request: "list" })).toEqual({
      code: "APP_ANSWER_UNEXPECTED",
      kind: "closed",
      message: "the desktop app answered list with closed, so what it holds was not read",
    });
  });

  it("names the doc whose board row a Recovery pass could not close, and the row write's refusal", () => {
    expect(
      FleetErrors.chairRetireFailed({ detail: "the journal could not be written", slug: "acme-successor-doc" }),
    ).toEqual({
      code: "CHAIR_RETIRE_FAILED",
      detail: "the journal could not be written",
      message: "acme-successor-doc's board row could not be closed: the journal could not be written",
      slug: "acme-successor-doc",
    });
  });

  it("names the chair whose card could not be proven closed, and says no next plan was tried", () => {
    expect(
      FleetErrors.chairCloseFailed({ detail: "the app timed out", sessionId: "chair-7", slug: "acme-successor-doc" }),
    ).toEqual({
      code: "CHAIR_CLOSE_FAILED",
      detail: "the app timed out",
      message:
        "acme-successor-doc's chair (app:chair-7) ended its run without the pin, and its card could not be proven closed, so no next plan was tried: the app timed out",
      sessionId: "chair-7",
      slug: "acme-successor-doc",
    });
  });

  it("names the guard's reason and what it named when a forced close is held", () => {
    expect(FleetErrors.closeHeld({ detail: "acme/widgets#7 is open", reason: "open-pull-request" })).toEqual({
      code: "CLOSE_HELD",
      detail: "acme/widgets#7 is open",
      message: "the close was held and the session is still open (open-pull-request): acme/widgets#7 is open",
      reason: "open-pull-request",
    });
  });

  it("names only the guard's reason when a held close names nothing", () => {
    expect(FleetErrors.closeHeld({ detail: undefined, reason: "open-pull-request" }).message).toBe(
      "the close was held and the session is still open (open-pull-request)",
    );
  });

  it("prefixes a refused reorientation with the verb that was refused", () => {
    const error = FleetErrors.reorientationRefused({ why: "not the awaited chair" });
    expect(error).toEqual({
      code: "REORIENTATION_REFUSED",
      message: "supervisor reoriented: not the awaited chair",
    });
  });
});
