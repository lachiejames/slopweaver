/**
 * `discoverAppContinuation`: a slug's torn ledger row STOPS a spawn on either harness, before the app is ever asked,
 * rather than reading as "no session" and opening a second one beside it.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { err } from "#lib/result.js";
import { discoverAppContinuation } from "../../../../../cli/commands/cmux/spawnAppContinuation.js";
import { EXIT_ERROR } from "../../../../../cli/exitCodes.js";
import type { AppHarnessRequest } from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransport } from "../../../../../sessionHarness/appSocketTransport.js";
import { sessionLogPath } from "../../../../../sessions/sessionStore.js";

/** A `spawned` app row for `a-doc`, torn before its closing brace as a crashed append leaves it. */
const TORN_A_DOC =
  '{"schemaVersion":1,"kind":"spawned","slug":"a-doc","sessionKey":"a-doc","harness":"app","sessionId":"id-1"';

/** A transport recording every request and answering none, so a test can prove the app was never asked. */
function recordingTransport(): { transport: AppTransport; asked: AppHarnessRequest[] } {
  const asked: AppHarnessRequest[] = [];
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    return err({ causeCode: "ECONNREFUSED", kind: "unreachable", message: "no app in a unit test" });
  };
  return { asked, transport };
}

describe("discoverAppContinuation", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "spawn-continuation-"));
    homes.push(home);
    return home;
  };
  const homeWithTornRow = (): string => {
    const home = freshHome();
    const path = sessionLogPath({ home });
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${TORN_A_DOC}\n`);
    return home;
  };

  it("continues nothing for a home that never tracked a session, without asking the app", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: freshHome(),
      slug: "a-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(asked).toEqual([]);
  });

  it("refuses an app spawn over the slug's torn row rather than opening a second session", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithTornRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
    expect(asked).toEqual([]);
  });

  it("refuses a cmux spawn over the slug's torn row too, since its newest app session may still run", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "cmux",
      home: homeWithTornRow(),
      slug: "a-doc",
      transport,
    });
    expect(found).toBe(EXIT_ERROR);
    expect(asked).toEqual([]);
  });

  it("opens fresh for another slug beside a torn row that is not its own", async () => {
    const { asked, transport } = recordingTransport();
    const found = await discoverAppContinuation({
      driver: "claude",
      harness: "app",
      home: homeWithTornRow(),
      slug: "b-doc",
      transport,
    });
    expect(found).toEqual({ kind: "none" });
    expect(asked).toEqual([]);
  });
});
