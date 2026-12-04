/**
 * `fleet health`'s chair evidence comes from the supervisor pin record alone: a pin that will not read names no chair
 * and says so, while the chain journal is history — a chain line carrying both session shapes beside a valid Claude pin
 * casts no doubt on the pin's session.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { chairEvidenceOf } from "../../../fleet/readChair.js";
import type { CodexThreadObserver } from "../../../measurement/codexSessions.js";
import { supervisorPinPath } from "../../../sessions/supervisorPinStore.js";
import { stateHomePaths } from "../../../stateHome.js";

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const CLAUDE_ID = "a0000013-0000-4000-8000-000000000014";
const CODEX_ID = "019a1a98-9b15-7482-8000-000000000001";

/** Every thread Codex was asked about across one test — unresolved records must ask about none. */
let asked: string[] = [];

/** An observer recording each question, so a test can say Codex was never consulted. */
const codexThread: CodexThreadObserver = ({ threadId }) => {
  asked.push(threadId);
  return { kind: "not-observed", why: "never consulted" };
};

beforeEach(() => {
  asked = [];
});

/**
 * A throwaway home whose supervisor pin file holds the given record verbatim.
 *
 * @param pin the record written to the pin file, valid or not
 * @returns the home
 */
function homeWithPin({ pin }: { pin: Record<string, unknown> }): string {
  const home = mkdtempSync(join(tmpdir(), "fleet-chair-"));
  homes.push(home);
  const path = supervisorPinPath({ home });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(pin), "utf8");
  return home;
}

const CLAUDE_PIN = {
  pinnedAtIso: "2026-11-05T01:00:00.000Z",
  session: { host: "claude-code", id: CLAUDE_ID },
  workspaceId: "W",
  workspaceRef: "workspace:1",
};

/** A record carrying BOTH the canonical Codex session and a legacy Claude id — the shape no writer produces. */
const MIXED = {
  claudeSessionId: CLAUDE_ID,
  pinnedAtIso: "2026-11-05T04:00:00.000Z",
  session: { host: "codex", id: CODEX_ID },
  workspaceId: "W",
  workspaceRef: "workspace:1",
};

describe("chairEvidenceOf", () => {
  it("names no chair, and says the record would not read, when the pin itself carries both session shapes", () => {
    const problems: string[] = [];

    const evidence = chairEvidenceOf({ codexThread, home: homeWithPin({ pin: MIXED }), problems });

    expect(evidence.chairSessionId).toBe(undefined);
    expect(evidence.chairCodex).toBe(undefined);
    expect(asked).toEqual([]);
    expect(evidence.chairUnresolved).toBe("the supervisor pin does not parse as one record shape");
    expect(problems).toStrictEqual([
      "which session holds the chair could not be read: the supervisor pin does not parse as one record shape",
    ]);
  });

  it("names the pin's Claude session beside a chain line carrying both session shapes: the chain is history", () => {
    const home = homeWithPin({ pin: CLAUDE_PIN });
    const chainPath = stateHomePaths({ home }).supervisorChainJsonl;
    mkdirSync(dirname(chainPath), { recursive: true });
    appendFileSync(chainPath, `${JSON.stringify({ ...MIXED, source: "pin" })}\n`, "utf8");
    const problems: string[] = [];

    const evidence = chairEvidenceOf({ codexThread, home, problems });

    expect(evidence.chairSessionId).toBe(CLAUDE_ID);
    expect(evidence.chairUnresolved).toBe(undefined);
    expect(problems).toStrictEqual([]);
  });

  it("names the pin's Claude session when every record reads", () => {
    const problems: string[] = [];

    const evidence = chairEvidenceOf({ codexThread, home: homeWithPin({ pin: CLAUDE_PIN }), problems });

    expect(evidence.chairSessionId).toBe(CLAUDE_ID);
    expect(evidence.chairUnresolved).toBe(undefined);
  });
});
