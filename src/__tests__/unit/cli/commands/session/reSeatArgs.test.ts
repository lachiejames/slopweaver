/**
 * `session re-seat`'s flags, read once at the verb boundary: every flag it takes, the defaults it falls back to, and
 * the exit codes help and a bad flag settle before the pass runs. The pass itself is `./reSeat.test.ts`'s.
 */
import { describe, expect, it } from "vitest";

import { reSeatArgs } from "../../../../../cli/commands/session/reSeatArgs.js";
import { EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { slopweaverHome } from "../../../../../config.js";
import { DEFAULT_WAIT_TIMEOUT_SECONDS } from "../../../../../wait/loop.js";

/** Build an argv the router would hand the verb: `[node, cli, session, re-seat, …rest]`. */
function argv({ rest }: { rest: readonly string[] }): readonly string[] {
  return ["node", "slopweaver", "session", "re-seat", ...rest];
}

describe("reSeatArgs", () => {
  it("reads every flag it takes", () => {
    const rest = ["--dry-run", "--json", "--home", "/h", "--timeout-seconds", "30"];
    expect(reSeatArgs({ argv: argv({ rest }) })).toStrictEqual({
      dryRun: true,
      home: "/h",
      json: true,
      kind: "run",
      namedHome: "/h",
      timeoutSeconds: 30,
    });
  });

  it("falls back to the resolved home and the default wait when neither is named", () => {
    expect(reSeatArgs({ argv: argv({ rest: [] }) })).toStrictEqual({
      dryRun: false,
      home: slopweaverHome(),
      json: false,
      kind: "run",
      namedHome: undefined,
      timeoutSeconds: DEFAULT_WAIT_TIMEOUT_SECONDS,
    });
  });

  it("settles help as a clean exit and a bad timeout as a usage error, before any pass", () => {
    expect([
      reSeatArgs({ argv: argv({ rest: ["--help"] }) }),
      reSeatArgs({ argv: argv({ rest: ["--timeout-seconds", "soon"] }) }),
    ]).toStrictEqual([
      { code: EXIT_OK, kind: "exit" },
      { code: EXIT_USAGE, kind: "exit" },
    ]);
  });
});
