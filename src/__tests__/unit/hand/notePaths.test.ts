/**
 * Where one home's floating-note files sit: the runtime directory for the liveness files, markers and triage pair, the
 * cache for the bundles, both keyed by the home's real path, and a typed refusal — never the home — when either
 * cannot be named.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handNoteAppsDir } from "../../../hand/note/noteAppsDir.js";
import { handNoteDismissDir, handNotePaths, handNoteRuntime } from "../../../hand/note/notePaths.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { handRuntimePaths } from "../../../stateRuntime.js";

let scratch = "";
let home = "";

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "note-paths-"));
  home = join(scratch, "home");
  mkdirSync(home);
});

afterEach(() => {
  rmSync(scratch, { force: true, recursive: true });
});

describe("handNotePaths", () => {
  it("resolves the runtime and cache halves together, the same for a symlinked spelling of the home", () => {
    const runtime = unwrap(handRuntimePaths({ home }));
    const expected = {
      appsDir: unwrap(handNoteAppsDir({ home })),
      dismissDir: runtime.dismissDir,
      liveDir: runtime.liveDir,
      triage: { commandsDir: runtime.triageCommandsDir, statePath: runtime.triageStateJson },
    };
    const link = join(scratch, "link");
    symlinkSync(home, link);
    expect(unwrap(handNotePaths({ home }))).toEqual(expected);
    expect(unwrap(handNotePaths({ home: link }))).toEqual(expected);
  });

  it("refuses a home with no real path as a hand-step failure, naming nothing inside it", () => {
    const missing = join(scratch, "absent");
    const refused = unwrapErr(handNotePaths({ home: missing }));
    expect(refused.code).toBe("NOTE_FILES_UNAVAILABLE");
    expect(refused.message).toContain(`the runtime directory is unavailable: the home ${missing} has no real path`);
    expect(unwrapErr(handNoteRuntime({ home: missing })).code).toBe("NOTE_FILES_UNAVAILABLE");
  });
});

describe("handNoteDismissDir", () => {
  it("is the runtime's dismiss directory", () => {
    expect(unwrap(handNoteDismissDir({ home }))).toBe(unwrap(handRuntimePaths({ home })).dismissDir);
  });

  it("refuses rather than naming a directory in the home", () => {
    expect(unwrapErr(handNoteDismissDir({ home: join(scratch, "absent") })).code).toBe("NOTE_FILES_UNAVAILABLE");
  });
});
