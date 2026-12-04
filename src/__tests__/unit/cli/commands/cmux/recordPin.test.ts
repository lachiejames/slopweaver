/**
 * Writing the supervisor pin record — a real round trip against a temp state home. The record names only the caller's
 * own session at its own location; a write that fails is a returned error the pin rolls back on, never a logged
 * aside; and a re-record's chain link names the session it replaced.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  type ActiveSupervisorDetection,
  forgetUnpinnedSupervisor,
  recordAppSupervisorPin,
  recordSupervisorPin,
} from "../../../../../cli/commands/cmux/recordPin.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { type CmuxSupervisorPinRecord, pinnedCmuxWorkspaceId } from "../../../../../sessions/supervisorPin.js";
import { readSupervisorPin, supervisorPinPath } from "../../../../../sessions/supervisorPinStore.js";
import { readSupervisorChain } from "../../../../../supervisor/chainStore.js";
import { recordedChairCodexHome } from "../../../../../supervisor/codexChairRead.js";
import { pinAsLink } from "../../../../../supervisor/intakeScope.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh, empty state home. */
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-pin-home-"));
  fixtureDirs.push(dir);
  return dir;
}

/** A detected visible session — Claude Code unless a case names Codex. */
function active({
  id,
  host = "claude-code",
}: {
  id: string;
  host?: "claude-code" | "codex";
}): ActiveSupervisorDetection {
  return { kind: "active", session: { host, id } };
}

describe("recordSupervisorPin", () => {
  it("records a Codex thread as the holder", () => {
    const dir = home();
    const wrote = recordSupervisorPin({
      detection: active({ host: "codex", id: "thread-1" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    expect(unwrap(wrote)).toBeUndefined();
    expect(readSupervisorPin({ home: dir })!.session).toStrictEqual({ host: "codex", id: "thread-1" });
    expect(readSupervisorChain({ home: dir }).map((link) => link.session)).toStrictEqual([
      { host: "codex", id: "thread-1" },
    ]);
  });

  it("records a Codex chair's CODEX_HOME on its pin and its chain link, so its rollout is read from that home", () => {
    const dir = home();
    const codexHome = join(dir, "codex-home");
    const detection: ActiveSupervisorDetection = {
      codexHome,
      kind: "active",
      session: { host: "codex", id: "thread-1" },
    };

    expect(
      recordSupervisorPin({
        detection,
        home: dir,
        nowIso: "2026-09-02T04:47:00.000Z",
        workspaceId: "ws-1",
        workspaceRef: "workspace:936",
      }).isOk(),
    ).toBe(true);
    expect(readSupervisorPin({ home: dir })!.codexHome).toBe(codexHome);
    expect(readSupervisorChain({ home: dir }).map((link) => link.codexHome)).toStrictEqual([codexHome]);
  });

  it("records the caller's own session at its own workspace, and links it with no re-record field", () => {
    const dir = home();
    const wrote = recordSupervisorPin({
      detection: active({ id: "sess-super" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    expect(wrote.isOk()).toBe(true);
    expect(readSupervisorPin({ home: dir })).toStrictEqual({
      session: { host: "claude-code", id: "sess-super" },
      pinnedAtIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    expect(readSupervisorChain({ home: dir }).map((link) => link.rerecordedFrom)).toStrictEqual([undefined]);
  });

  it("replaces the predecessor's record rather than appending to it", () => {
    const dir = home();
    recordSupervisorPin({
      detection: active({ id: "sess-predecessor" }),
      home: dir,
      nowIso: "2026-09-02T03:00:00.000Z",
      workspaceId: "ws-old",
      workspaceRef: "workspace:900",
    });
    recordSupervisorPin({
      detection: active({ id: "sess-super" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    expect(readSupervisorPin({ home: dir })!.session.id).toBe("sess-super");
    expect(readSupervisorChain({ home: dir }).map((link) => link.session.id)).toStrictEqual([
      "sess-predecessor",
      "sess-super",
    ]);
  });

  it("links a re-record with the session it replaced, both hosts kept, at the same workspace", () => {
    const dir = home();
    recordSupervisorPin({
      detection: active({ host: "codex", id: "thread-1" }),
      home: dir,
      nowIso: "2026-09-02T03:00:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    const wrote = recordSupervisorPin({
      detection: active({ id: "sess-super" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      rerecordedFrom: { host: "codex", id: "thread-1" },
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    expect(wrote.isOk()).toBe(true);
    const latest = readSupervisorChain({ home: dir }).at(-1)!;
    expect(latest.session).toStrictEqual({ host: "claude-code", id: "sess-super" });
    expect(latest.rerecordedFrom).toStrictEqual({ host: "codex", id: "thread-1" });
    expect(readSupervisorPin({ home: dir })!.session).toStrictEqual({ host: "claude-code", id: "sess-super" });
  });

  it("returns why when the record will not write, leaving the old record and the chain untouched", () => {
    const dir = home();
    recordSupervisorPin({
      detection: active({ id: "sess-predecessor" }),
      home: dir,
      nowIso: "2026-09-02T03:00:00.000Z",
      workspaceId: "ws-old",
      workspaceRef: "workspace:900",
    });
    const sessions = dirname(supervisorPinPath({ home: dir }));
    chmodSync(sessions, 0o500);
    try {
      const refused = unwrapErr(
        recordSupervisorPin({
          detection: active({ id: "sess-super" }),
          home: dir,
          nowIso: "2026-09-02T04:47:00.000Z",
          workspaceId: "ws-1",
          workspaceRef: "workspace:936",
        }),
      );
      // The fs boundary's own message: the cause and the path it failed on, which the caller prefixes with its context.
      expect(refused).toContain(`EACCES: permission denied, open '${supervisorPinPath({ home: dir })}`);
      expect(readSupervisorPin({ home: dir })!.session.id).toBe("sess-predecessor");
    } finally {
      chmodSync(sessions, 0o700);
    }
    expect(readSupervisorChain({ home: dir }).map((link) => link.session.id)).toStrictEqual(["sess-predecessor"]);
  });

  it("reads back nothing from a home that has never recorded one", () => {
    expect(readSupervisorPin({ home: home() })).toBeUndefined();
  });
});

describe("recordAppSupervisorPin", () => {
  const APP_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";

  it("writes the app arm and appends an app link to the chain", () => {
    const dir = home();
    const wrote = recordAppSupervisorPin({
      appSessionId: APP_ID,
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      session: { host: "codex", id: "thread-1" },
    });

    expect(unwrap(wrote)).toBeUndefined();
    expect(readSupervisorPin({ home: dir })).toStrictEqual({
      appSessionId: APP_ID,
      pinnedAtIso: "2026-09-02T04:47:00.000Z",
      session: { host: "codex", id: "thread-1" },
    });
    expect(readSupervisorChain({ home: dir })).toStrictEqual([
      {
        appSessionId: APP_ID,
        pinnedAtIso: "2026-09-02T04:47:00.000Z",
        session: { host: "codex", id: "thread-1" },
        source: "pin",
      },
    ]);
    // The app-hosted Codex chair records no home, so its owner turns read as UNRECORDED rather than a guessed home.
    expect(
      unwrapErr(
        recordedChairCodexHome({
          links: [...readSupervisorChain({ home: dir }), ...pinAsLink({ home: dir })],
          session: { host: "codex", id: "thread-1" },
        }),
      ).code,
    ).toBe("CODEX_HOME_UNRECORDED");
  });

  it("links an app re-record with the session it replaced", () => {
    const dir = home();
    const wrote = recordAppSupervisorPin({
      appSessionId: APP_ID,
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      rerecordedFrom: { host: "claude-code", id: "sess-before-clear" },
      session: { host: "claude-code", id: "sess-after-clear" },
    });
    expect(wrote.isOk()).toBe(true);
    expect(readSupervisorChain({ home: dir })).toStrictEqual([
      {
        appSessionId: APP_ID,
        pinnedAtIso: "2026-09-02T04:47:00.000Z",
        rerecordedFrom: { host: "claude-code", id: "sess-before-clear" },
        session: { host: "claude-code", id: "sess-after-clear" },
        source: "pin",
      },
    ]);
  });

  it("returns why when the app record will not write, and extends no chain", () => {
    const dir = home();
    recordAppSupervisorPin({
      appSessionId: APP_ID,
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      session: { host: "claude-code", id: "sess-super" },
    });
    const sessions = dirname(supervisorPinPath({ home: dir }));
    chmodSync(sessions, 0o500);
    try {
      expect(
        unwrapErr(
          recordAppSupervisorPin({
            appSessionId: APP_ID,
            home: dir,
            nowIso: "2026-09-02T05:00:00.000Z",
            session: { host: "claude-code", id: "sess-other" },
          }),
        ),
      ).toContain(`EACCES: permission denied, open '${supervisorPinPath({ home: dir })}`);
    } finally {
      chmodSync(sessions, 0o700);
    }
    expect(readSupervisorChain({ home: dir }).map((link) => link.session.id)).toStrictEqual(["sess-super"]);
  });

  it("is never forgotten by a cmux unpin that decided on a cmux record", () => {
    const dir = home();
    recordAppSupervisorPin({
      appSessionId: APP_ID,
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      session: { host: "claude-code", id: "sess-super" },
    });

    expect(forgetUnpinnedSupervisor({ decided: CMUX_DECIDED, home: dir })).toBe("absent");
    expect(readSupervisorPin({ home: dir })!.session.id).toBe("sess-super");
  });
});

/** The cmux record an unpin's strict read decided to forget, as `recordSupervisorPin` writes it for `sess-super`. */
const CMUX_DECIDED: CmuxSupervisorPinRecord = {
  pinnedAtIso: "2026-09-02T04:47:00.000Z",
  session: { host: "claude-code", id: "sess-super" },
  workspaceId: "ws-1",
  workspaceRef: "workspace:936",
};

describe("forgetUnpinnedSupervisor", () => {
  it("removes exactly the decided record, and leaves a record that differs from it", () => {
    const dir = home();
    recordSupervisorPin({
      detection: active({ id: "sess-super" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });

    expect(forgetUnpinnedSupervisor({ decided: { ...CMUX_DECIDED, workspaceId: "ws-2" }, home: dir })).toBe("absent");
    expect(readSupervisorPin({ home: dir })!.session.id).toBe("sess-super");
    expect(forgetUnpinnedSupervisor({ decided: CMUX_DECIDED, home: dir })).toBe("removed");
    expect(existsSync(supervisorPinPath({ home: dir }))).toBe(false);
  });

  it("is a no-op on a home with no record", () => {
    expect(forgetUnpinnedSupervisor({ decided: CMUX_DECIDED, home: home() })).toBe("absent");
  });

  it("never removes a record that will not read, whatever was decided", () => {
    const dir = home();
    recordSupervisorPin({
      detection: active({ id: "sess-super" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    const unreadable = '{"session":{"host":"claude-code","id":"sess-super"},"workspaceId":"ws-1"';
    writeFileSync(supervisorPinPath({ home: dir }), unreadable);

    expect(forgetUnpinnedSupervisor({ decided: CMUX_DECIDED, home: dir })).toBe("absent");
    expect(readFileSync(supervisorPinPath({ home: dir }), "utf8")).toBe(unreadable);
  });

  it("reports failed, never absent, when the stale record will not go", () => {
    const dir = home();
    recordSupervisorPin({
      detection: active({ id: "sess-super" }),
      home: dir,
      nowIso: "2026-09-02T04:47:00.000Z",
      workspaceId: "ws-1",
      workspaceRef: "workspace:936",
    });
    const sessions = dirname(supervisorPinPath({ home: dir }));
    chmodSync(sessions, 0o500);
    try {
      expect(forgetUnpinnedSupervisor({ decided: CMUX_DECIDED, home: dir })).toBe("failed");
      expect(pinnedCmuxWorkspaceId({ pin: readSupervisorPin({ home: dir }) })).toBe("ws-1");
    } finally {
      chmodSync(sessions, 0o700);
    }
  });
});
