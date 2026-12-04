import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import { wakeReseatArgv, wakeReseatArgvFor } from "../../../cli/commands/handover/wakeRun.js";
import { foldSessions, type SessionEvent } from "../../../sessions/session.js";
import {
  newestAppSessionForSlug,
  openAppSessionForSlug,
  recordedHarnessForSlug,
} from "../../../sessions/sessionRow.js";
import { appendSessionEvent, sessionLogPath } from "../../../sessions/sessionStore.js";

describe("openAppSessionForSlug", () => {
  const appRow = ({
    n,
    slug,
    harness,
  }: {
    n: number;
    slug: string;
    harness: string;
  }): Extract<SessionEvent, { kind: "spawned" }> => ({
    branch: slug,
    cwd: `/tmp/wt-${String(n)}`,
    harness,
    kind: "spawned",
    sessionId: `id-${String(n)}`,
    sessionKey: slug,
    slug,
    surfaceRef: `surface:${String(n)}`,
    tsIso: `2026-11-10T0${String(n)}:00:00.000Z`,
    workspaceRef: `app:${String(n)}`,
  });

  it("names the newest open app row for the slug, past a closed one, a cmux one and another slug's", () => {
    const items = foldSessions({
      events: [
        appRow({ harness: "app", n: 1, slug: "a-doc" }),
        appRow({ harness: "app", n: 2, slug: "a-doc" }),
        appRow({ harness: "cmux", n: 3, slug: "a-doc" }),
        appRow({ harness: "app", n: 4, slug: "b-doc" }),
        appRow({ harness: "app", n: 5, slug: "a-doc" }),
        { kind: "closed", sessionId: "id-5", sessionKey: "a-doc", tsIso: "2026-11-10T06:00:00.000Z" },
      ],
    });
    expect(openAppSessionForSlug({ items, slug: "a-doc" })).toBe("id-2");
  });

  it("names none when the newest open app row recorded no id, never an older row's", () => {
    const idless: SessionEvent = {
      branch: "a-doc",
      cwd: "/tmp/wt-2",
      harness: "app",
      kind: "spawned",
      sessionKey: "a-doc",
      slug: "a-doc",
      surfaceRef: "surface:2",
      tsIso: "2026-11-10T02:00:00.000Z",
      workspaceRef: "app:2",
    };
    const items = foldSessions({ events: [appRow({ harness: "app", n: 1, slug: "a-doc" }), idless] });
    expect(openAppSessionForSlug({ items, slug: "a-doc" })).toBeUndefined();
  });

  it("names none when the newest open app row recorded an empty id, which no resume could name", () => {
    const emptyId: SessionEvent = {
      branch: "a-doc",
      cwd: "/tmp/wt-2",
      harness: "app",
      kind: "spawned",
      sessionId: "",
      sessionKey: "a-doc",
      slug: "a-doc",
      surfaceRef: "surface:2",
      tsIso: "2026-11-10T02:00:00.000Z",
      workspaceRef: "app:2",
    };
    const items = foldSessions({ events: [appRow({ harness: "app", n: 1, slug: "a-doc" }), emptyId] });
    expect(openAppSessionForSlug({ items, slug: "a-doc" })).toBeUndefined();
  });

  it("names the row written last though a clock set back stamped it earlier", () => {
    const items = foldSessions({
      events: [appRow({ harness: "app", n: 2, slug: "a-doc" }), appRow({ harness: "app", n: 1, slug: "a-doc" })],
    });
    expect(openAppSessionForSlug({ items, slug: "a-doc" })).toBe("id-1");
  });

  it("passes over an open app row for the slug kept under another key, which a resumed event would not reopen", () => {
    const items = foldSessions({
      events: [
        appRow({ harness: "app", n: 1, slug: "a-doc" }),
        { ...appRow({ harness: "app", n: 2, slug: "a-doc" }), sessionKey: "legacy-key" },
      ],
    });
    expect(openAppSessionForSlug({ items, slug: "a-doc" })).toBe("id-1");
  });

  it("names none when the slug holds no open app row", () => {
    const items = foldSessions({ events: [appRow({ harness: "cmux", n: 1, slug: "a-doc" })] });
    expect(openAppSessionForSlug({ items, slug: "a-doc" })).toBeUndefined();
  });
});

describe("recordedHarnessForSlug", () => {
  const row = ({ n, slug, harness }: { n: number; slug: string; harness: string | undefined }): SessionEvent => ({
    branch: slug,
    cwd: `/tmp/wt-${String(n)}`,
    ...(harness === undefined ? {} : { harness }),
    kind: "spawned",
    sessionId: `id-${String(n)}`,
    sessionKey: slug,
    slug,
    surfaceRef: `surface:${String(n)}`,
    tsIso: `2026-11-10T0${String(n)}:00:00.000Z`,
    workspaceRef: `ref:${String(n)}`,
  });

  it("reads the newest row for the slug, a parked (closed) app row included", () => {
    const items = foldSessions({
      events: [
        row({ harness: "cmux", n: 1, slug: "a-doc" }),
        row({ harness: "app", n: 2, slug: "a-doc" }),
        row({ harness: "cmux", n: 3, slug: "b-doc" }),
        { kind: "closed", sessionId: "id-2", sessionKey: "a-doc", tsIso: "2026-11-10T04:00:00.000Z" },
      ],
    });
    expect(recordedHarnessForSlug({ items, slug: "a-doc" })).toBe("app");
    expect(recordedHarnessForSlug({ items, slug: "b-doc" })).toBe("cmux");
  });

  it("reads cmux for a newest row on cmux, a row no harness wrote, or no row at all", () => {
    const movedBack = foldSessions({
      events: [row({ harness: "app", n: 1, slug: "a-doc" }), row({ harness: "cmux", n: 2, slug: "a-doc" })],
    });
    expect(recordedHarnessForSlug({ items: movedBack, slug: "a-doc" })).toBe("cmux");
    const unrecorded = foldSessions({ events: [row({ harness: undefined, n: 1, slug: "a-doc" })] });
    expect(recordedHarnessForSlug({ items: unrecorded, slug: "a-doc" })).toBe("cmux");
    expect(recordedHarnessForSlug({ items: [], slug: "a-doc" })).toBe("cmux");
  });

  it("names the newest app row's session, a parked (closed) one included, and none behind a cmux row", () => {
    const parked = foldSessions({
      events: [
        row({ harness: "app", n: 1, slug: "a-doc" }),
        row({ harness: "app", n: 2, slug: "a-doc" }),
        { kind: "closed", sessionId: "id-2", sessionKey: "a-doc", tsIso: "2026-11-10T04:00:00.000Z" },
      ],
    });
    const movedBack = foldSessions({
      events: [row({ harness: "app", n: 1, slug: "a-doc" }), row({ harness: "cmux", n: 2, slug: "a-doc" })],
    });
    expect([
      newestAppSessionForSlug({ items: parked, slug: "a-doc" }),
      newestAppSessionForSlug({ items: movedBack, slug: "a-doc" }),
      newestAppSessionForSlug({ items: [], slug: "a-doc" }),
    ]).toEqual(["id-2", undefined, undefined]);
  });
});

describe("wakeReseatArgvFor", () => {
  it("reseats each seat on the harness it was recorded on, naming it rather than leaning on the spawn's default", () => {
    const spawn = ["cmux", "spawn", "a-doc", "--model", "opus", "--home", "/h"];
    expect(wakeReseatArgvFor({ harness: "app", home: "/h", slug: "a-doc" })).toEqual([...spawn, "--harness", "app"]);
    expect(wakeReseatArgvFor({ harness: "cmux", home: "/h", slug: "a-doc" })).toEqual([...spawn, "--harness", "cmux"]);
  });
});

describe("wakeReseatArgv", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const freshHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "wake-argv-"));
    homes.push(home);
    return home;
  };

  it("reseats an app seat on the app off a ledger that reads", () => {
    const home = freshHome();
    appendSessionEvent({
      event: {
        branch: "a-doc",
        cwd: "/tmp/wt-1",
        harness: "app",
        kind: "spawned",
        sessionId: "id-1",
        sessionKey: "a-doc",
        slug: "a-doc",
        surfaceRef: "surface:1",
        tsIso: "2026-11-10T01:00:00.000Z",
        workspaceRef: "app:1",
      },
      home,
    });
    expect(unwrap(wakeReseatArgv({ home, slug: "a-doc" }))).toEqual([
      "cmux",
      "spawn",
      "a-doc",
      "--model",
      "opus",
      "--home",
      home,
      "--harness",
      "app",
    ]);
  });

  it("refuses a ledger that exists and will not read, rather than reseating the seat on cmux", () => {
    const home = freshHome();
    mkdirSync(sessionLogPath({ home }), { recursive: true });
    const refusal = unwrapErr(wakeReseatArgv({ home, slug: "a-doc" }));
    expect(refusal).toHaveLength(1);
    expect(refusal[0]).toContain("the session ledger did not read");
    expect(refusal[0]).toContain("EISDIR");
  });

  it("refuses over the slug's own torn row, rather than reading it as no row and reseating on cmux", () => {
    const home = freshHome();
    mkdirSync(join(sessionLogPath({ home }), ".."), { recursive: true });
    appendFileSync(sessionLogPath({ home }), '{"schemaVersion":1,"kind":"spawned","slug":"a-doc","harness":"app"\n');
    expect(unwrapErr(wakeReseatArgv({ home, slug: "a-doc" }))).toEqual([
      "session ledger line 1 will not read and may be a-doc's, so which harness a-doc was seated on is unknown — " +
        "repair or remove that line of sessions/sessions.jsonl under the state home",
    ]);
  });
});
