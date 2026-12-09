/*
 * Where a Codex pass's scratch and stream log live: under the home's runtime directory, never the home, and short
 * enough that a socket a pass's tools bind in its shell temp still fits darwin's limit.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { codexPassRuntimePaths, codexPassRuntimePathsUnder, passScratchPath } from "../../../codex/passRuntimePaths.js";
import { passTempDirectory } from "../../../codex/passWorkspace.js";
import { unwrap } from "../../../lib/result.js";
import { homeRuntimeDir } from "../../../stateRuntime.js";

const minted: string[] = [];

afterEach(() => {
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * darwin's `sun_path` is 104 bytes with its terminating NUL, so 103 characters is the longest socket path that
 * binds. `tsx` puts its IPC pipe at `<tmp>/tsx-<uid>/<pid>.pipe`.
 */
const DARWIN_SOCKET_PATH_MAX = 103;

describe("codexPassRuntimePathsUnder", () => {
  it("puts the scratch root and the stream root directly under the runtime directory", () => {
    expect(codexPassRuntimePathsUnder({ directory: "/r/key" })).toEqual({
      scratchRoot: "/r/key/cp",
      streamRoot: "/r/key/codex-stream",
    });
  });
});

describe("passScratchPath", () => {
  it("names the scratch by the first ten hex characters of the id's SHA-256", () => {
    expect(passScratchPath({ artifactId: "abc", scratchRoot: "/r/cp" })).toBe("/r/cp/ba7816bf8f");
  });

  it("gives two ids two scratches", () => {
    const one = passScratchPath({ artifactId: "pass-1", scratchRoot: "/r/cp" });
    const two = passScratchPath({ artifactId: "pass-2", scratchRoot: "/r/cp" });
    expect(one === two).toBe(false);
  });

  it("keeps tsx's socket in the pass's shell temp inside darwin's limit, at a five-digit uid and pid", () => {
    // `/tmp` is `/private/tmp` on darwin, and a socket path is measured in its real spelling.
    const runtime = join("/private/tmp", "slopweaver-99999", "0".repeat(32));
    const { scratchRoot } = codexPassRuntimePathsUnder({ directory: runtime });
    const scratch = passScratchPath({ artifactId: "0ecde111-848a-4ccd-82f8-d061f7ca8077", scratchRoot });
    const socket = join(passTempDirectory({ workingDirectory: scratch }), "tsx-99999", "99999.pipe");
    expect(socket.length).toBeLessThanOrEqual(DARWIN_SOCKET_PATH_MAX);
  });
});

describe("codexPassRuntimePaths", () => {
  it("resolves under the home's runtime directory, outside the home", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-runtime-home-"));
    minted.push(home);
    const runtime = unwrap(homeRuntimeDir({ home }));
    const paths = unwrap(codexPassRuntimePaths({ home }));
    expect(paths).toEqual({ scratchRoot: join(runtime, "cp"), streamRoot: join(runtime, "codex-stream") });
    expect(paths.scratchRoot.startsWith(home)).toBe(false);
  });

  it("refuses a home with no real path rather than inventing a directory for it", () => {
    const missing = join(tmpdir(), "codex-runtime-no-such-home");
    const paths = codexPassRuntimePaths({ home: missing });
    expect(paths.isErr()).toBe(true);
    expect(paths._unsafeUnwrapErr().code).toBe("RUNTIME_DIRECTORY_UNAVAILABLE");
  });
});
