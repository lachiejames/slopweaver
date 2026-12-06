/**
 * `fleet chair` through its body (`fleetChair`) over a scripted verdict, so what is under test is the flag handling,
 * the one line printed and the exit code: every reading exits 0, and only `--json` prints the document.
 */
import { describe, expect, it } from "vitest";

import { collectOutput } from "#lib/outputCollect.js";

import { type FleetChairDeps, fleetChair } from "../../../../../cli/commands/fleet/chairRun.js";
import { EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import type { RecoveryChairVerdict } from "../../../../../fleet/recoveryChairReading.js";

/** The argv the verb receives. */
function argvOf({ rest }: { rest: readonly string[] }): readonly string[] {
  return ["node", "slopweaver", "fleet", "chair", ...rest];
}

/** A read that answers one verdict, recording the home it was asked about. */
function verdictOf({ verdict, homes }: { verdict: RecoveryChairVerdict; homes: string[] }): FleetChairDeps {
  return {
    verdict: async ({ home }) => {
      homes.push(home);
      return verdict;
    },
  };
}

describe("fleetChair", () => {
  it("prints a down app chair as one JSON line carrying its outage key, and exits 0", async () => {
    const homes: string[] = [];
    const deps = verdictOf({
      homes,
      verdict: {
        kind: "down",
        target: { appSessionId: "old-chair", kind: "app" },
        why: "the desktop app no longer runs the supervisor on app:old-chair",
      },
    });
    const printed = await collectOutput({
      keepErrChars: 0,
      run: async () => fleetChair({ argv: argvOf({ rest: ["--home", "/h", "--json"] }), deps }),
    });
    expect(printed.value).toBe(EXIT_OK);
    expect(homes).toEqual(["/h"]);
    expect(printed.out).toBe(
      `${JSON.stringify({
        kind: "down",
        outageKey: "app:old-chair",
        schemaVersion: 1,
        why: "the desktop app no longer runs the supervisor on app:old-chair",
      })}\n`,
    );
  });

  it("prints an unknown reading and still exits 0, the document being the signal", async () => {
    const deps = verdictOf({ homes: [], verdict: { kind: "unknown", why: "the desktop app could not be asked" } });
    const printed = await collectOutput({
      keepErrChars: 0,
      run: async () => fleetChair({ argv: argvOf({ rest: ["--home", "/h", "--json"] }), deps }),
    });
    expect(printed.value).toBe(EXIT_OK);
    expect(printed.out).toBe(
      `${JSON.stringify({ kind: "unknown", schemaVersion: 1, why: "the desktop app could not be asked" })}\n`,
    );
  });

  it("prints one line for a person without --json", async () => {
    const deps = verdictOf({ homes: [], verdict: { kind: "down", why: "no supervisor is pinned" } });
    const printed = await collectOutput({
      keepErrChars: 0,
      run: async () => fleetChair({ argv: argvOf({ rest: ["--home", "/h"] }), deps }),
    });
    expect(printed.value).toBe(EXIT_OK);
    expect(printed.out).toBe("supervisor down (no-pin): no supervisor is pinned\n");
  });

  it("refuses a positional before reading anything", async () => {
    const homes: string[] = [];
    const deps = verdictOf({ homes, verdict: { kind: "live", label: "app:x" } });
    const printed = await collectOutput({
      keepErrChars: 4096,
      run: async () => fleetChair({ argv: argvOf({ rest: ["stray"] }), deps }),
    });
    expect(printed.value).toBe(EXIT_USAGE);
    expect(homes).toEqual([]);
    expect(printed.err).toContain("fleet chair: takes no positional argument (got stray)");
  });
});
