/**
 * `talk list`'s and `talk list-remove`'s verb shells and the list's human reading: who an item is from, the lines
 * printed, and the exits a list that is missing, broken or asked for wrongly gives. The list's own rules are `src/talk/runningList.ts`'s and the
 * store's are `runningListStore.ts`'s, each tested beside it; `list-add` reads stdin, so its shell is driven from
 * the subprocess lane rather than here.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CONSOLE_CHILD_ENV } from "../../../../../builtCli/consoleRebuildWait.js";
import { parseListArgs, parseListRemoveArgs } from "../../../../../cli/commands/talk/listArgs.js";
import {
  runningListLines,
  runningListWho,
  runTalkList,
  runTalkListRemove,
} from "../../../../../cli/commands/talk/listRun.js";
import {
  TALK_LIST_ADD_USAGE,
  TALK_LIST_REMOVE_USAGE,
  TALK_LIST_USAGE,
} from "../../../../../cli/commands/talk/listUsage.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { RunningListErrors } from "../../../../../talk/runningListErrors.js";
import { appendRunningList, readRunningList, readRunningListRemovals } from "../../../../../talk/runningListStore.js";

/** The argv a verb sees before its own flags. */
const PREFIX = ["node", "slopweaver", "talk", "list"] as const;

const homes: string[] = [];

/** A fresh home, removed after the test. */
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "talk-list-"));
  homes.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("runningListWho", () => {
  it("names each origin, a fleet item by its session", () => {
    expect([
      runningListWho({ item: { origin: "owner" } }),
      runningListWho({ item: { origin: "voice" } }),
      runningListWho({ item: { from: "the-chair", origin: "fleet" } }),
      runningListWho({ item: { origin: "fleet" } }),
    ]).toEqual(["you", "the voice", "fleet · the-chair", "fleet"]);
  });
});

describe("runningListLines", () => {
  it("says the list is empty rather than printing nothing", () => {
    expect(runningListLines({ items: [] })).toEqual(["the running list is empty"]);
  });

  it("prints a heading, the exact text and a gap per item, the label after the time", () => {
    expect(
      runningListLines({
        items: [
          { atIso: "2026-10-12T09:00:00.000Z", id: "a", label: "reply", origin: "voice", seq: 4, text: "*on it*\n" },
          { atIso: "2026-10-12T08:00:00.000Z", id: "b", origin: "owner", seq: 2, text: "call Ari" },
        ],
      }),
    ).toEqual([
      "#4 · the voice · 2026-10-12T09:00:00.000Z · reply",
      "*on it*\n",
      "",
      "#2 · you · 2026-10-12T08:00:00.000Z",
      "call Ari",
      "",
    ]);
  });
});

describe("runTalkList", () => {
  it("prints its usage for --help", () => {
    expect(runTalkList([...PREFIX, "--help"])).toBe(EXIT_OK);
  });

  it("refuses an unknown flag as a usage error", () => {
    expect(runTalkList([...PREFIX, "--nope", "--home", home()])).toBe(EXIT_USAGE);
  });

  it("reads a home that never held a list as the empty list", () => {
    expect(runTalkList([...PREFIX, "--json", "--home", home()])).toBe(EXIT_OK);
  });

  it("fails on a list file that will not decode, rather than reading it as empty", () => {
    const dir = home();
    mkdirSync(join(dir, "talk"), { recursive: true });
    writeFileSync(join(dir, "talk", "running-list.json"), "{ not json");
    expect(runTalkList([...PREFIX, "--json", "--home", dir])).toBe(EXIT_ERROR);
  });
});

describe("parseListArgs", () => {
  it("leaves --since unset when absent, and takes zero and the largest safe number", () => {
    expect([
      unwrap(parseListArgs({ rest: [] })).since,
      unwrap(parseListArgs({ rest: ["--since", "0"] })).since,
      unwrap(parseListArgs({ rest: ["--since", "9007199254740991"] })).since,
    ]).toEqual([undefined, 0, 9007199254740991]);
  });

  it("refuses a --since that is negative, fractional, words or past a safe number", () => {
    expect([
      unwrapErr(parseListArgs({ rest: ["--since", "-1"] })),
      unwrapErr(parseListArgs({ rest: ["--since", "1.5"] })),
      unwrapErr(parseListArgs({ rest: ["--since", "later"] })),
      unwrapErr(parseListArgs({ rest: ["--since", "9007199254740992"] })),
    ]).toEqual([
      ["--since must be a non-negative whole number, got -1"],
      ["--since must be a non-negative whole number, got 1.5"],
      ["--since must be a non-negative whole number, got later"],
      ["--since must be a non-negative whole number, got 9007199254740992"],
    ]);
  });
});

describe("parseListRemoveArgs", () => {
  it("takes the number, and no flag that names who removes", () => {
    expect(unwrap(parseListRemoveArgs({ rest: ["--seq", "12"] }))).toEqual({ home: undefined, json: false, seq: 12 });
    expect(unwrapErr(parseListRemoveArgs({ rest: ["--seq", "12", "--console"] }))).toEqual(["unknown flag: --console"]);
  });

  it("refuses a missing number, and one that is zero, padded, fractional, words or past a safe number", () => {
    expect([
      unwrapErr(parseListRemoveArgs({ rest: [] })),
      unwrapErr(parseListRemoveArgs({ rest: ["--seq", "0"] })),
      unwrapErr(parseListRemoveArgs({ rest: ["--seq", "04"] })),
      unwrapErr(parseListRemoveArgs({ rest: ["--seq", "1.5"] })),
      unwrapErr(parseListRemoveArgs({ rest: ["--seq", "four"] })),
      unwrapErr(parseListRemoveArgs({ rest: ["--seq", "9007199254740992"] })),
    ]).toEqual([
      [RunningListErrors.seqInvalid({ given: undefined }).message],
      [RunningListErrors.seqInvalid({ given: "0" }).message],
      [RunningListErrors.seqInvalid({ given: "04" }).message],
      [RunningListErrors.seqInvalid({ given: "1.5" }).message],
      [RunningListErrors.seqInvalid({ given: "four" }).message],
      [RunningListErrors.seqInvalid({ given: "9007199254740992" }).message],
    ]);
  });
});

describe("runTalkListRemove", () => {
  const REMOVE = ["node", "slopweaver", "talk", "list-remove"] as const;

  /** A home holding the owner's item as #1 and the voice's as #2. */
  function seeded(): string {
    const dir = home();
    for (const draft of [
      { id: "o", origin: "owner", text: "mine" },
      { id: "v", origin: "voice", text: "*on it*" },
    ] as const) {
      unwrap(appendRunningList({ draft, home: dir, nowIso: () => "2026-10-12T09:00:00.000Z" }));
    }
    return dir;
  }

  it("prints its usage for --help, and refuses a missing number as a usage error", () => {
    expect([runTalkListRemove([...REMOVE, "--help"]), runTalkListRemove([...REMOVE, "--home", home()])]).toEqual([
      EXIT_OK,
      EXIT_USAGE,
    ]);
  });

  it("removes the voice's item, recording the console a console child observes itself to be", () => {
    const dir = seeded();
    const before = process.env[CONSOLE_CHILD_ENV];
    process.env[CONSOLE_CHILD_ENV] = "1";
    try {
      expect(runTalkListRemove([...REMOVE, "--seq", "2", "--json", "--home", dir])).toBe(EXIT_OK);
    } finally {
      if (before === undefined) {
        delete process.env[CONSOLE_CHILD_ENV];
      } else {
        process.env[CONSOLE_CHILD_ENV] = before;
      }
    }
    expect(unwrap(readRunningList({ home: dir })).items.map((item) => item.seq)).toEqual([1]);
    expect(unwrap(readRunningListRemovals({ home: dir })).map((row) => row.removedBy)).toEqual([{ kind: "console" }]);
  });

  it("refuses a --console flag as a usage error, removing nothing", () => {
    const dir = seeded();
    expect(runTalkListRemove([...REMOVE, "--seq", "2", "--console", "--home", dir])).toBe(EXIT_USAGE);
    expect(unwrap(readRunningList({ home: dir })).items.map((item) => item.seq)).toEqual([2, 1]);
  });

  it("fails on the owner's item and on a number the list does not hold, removing nothing", () => {
    const dir = seeded();
    expect([
      runTalkListRemove([...REMOVE, "--seq", "1", "--home", dir]),
      runTalkListRemove([...REMOVE, "--seq", "7", "--home", dir]),
    ]).toEqual([EXIT_ERROR, EXIT_ERROR]);
    expect(unwrap(readRunningList({ home: dir })).items.map((item) => item.seq)).toEqual([2, 1]);
  });
});

describe("the usage lines", () => {
  it("name every flag each verb takes", () => {
    expect([
      ["--since", "--voice-safe", "--home", "--json"].filter((flag) => !TALK_LIST_USAGE.includes(flag)),
      ["--origin", "--from", "--label", "--id", "--home", "--json"].filter(
        (flag) => !TALK_LIST_ADD_USAGE.includes(flag),
      ),
      ["--seq", "--home", "--json"].filter((flag) => !TALK_LIST_REMOVE_USAGE.includes(flag)),
    ]).toEqual([[], [], []]);
  });
});

describe("RunningListErrors", () => {
  it("words each variant from its own fields", () => {
    expect([
      RunningListErrors.inputInvalid({ field: "text", why: "it is empty" }),
      RunningListErrors.storeUnreadable({ path: "/h/talk/running-list.json", why: "not an object" }),
      RunningListErrors.storeIo({ cause: new Error("EACCES"), path: "/h/talk" }),
      RunningListErrors.lockHeld({ cause: "timed out", path: "/h/talk/running-list.json.lock" }),
      RunningListErrors.itemNotHeld({ seq: 7 }),
      RunningListErrors.ownerItemProtected({ seq: 1 }),
      RunningListErrors.seqInvalid({ given: undefined }),
      RunningListErrors.seqInvalid({ given: "0" }),
      RunningListErrors.itemRemoved({ id: "req-9", seq: 4 }),
    ]).toEqual([
      { code: "INPUT_INVALID", field: "text", message: "the running list will not hold this text: it is empty" },
      {
        code: "STORE_UNREADABLE",
        message: "the running list at /h/talk/running-list.json is not a running list: not an object",
        path: "/h/talk/running-list.json",
      },
      { code: "STORE_IO", message: "the running list at /h/talk could not be used — EACCES", path: "/h/talk" },
      {
        code: "LOCK_HELD",
        message: "another writer held the running list's lock — timed out",
        path: "/h/talk/running-list.json.lock",
      },
      {
        code: "ITEM_NOT_HELD",
        message: "the running list holds no #7 now, so nothing was removed",
        seq: 7,
      },
      {
        code: "OWNER_ITEM_PROTECTED",
        message: "#1 is an item the owner put on the list, and only a voice or fleet item is removed, so it stays",
        seq: 1,
      },
      {
        code: "SEQ_INVALID",
        given: undefined,
        message: "a removal names its item by the number talk list prints as #<n>, and none was given",
      },
      {
        code: "SEQ_INVALID",
        given: "0",
        message: "a removal names its item by its number, a whole number from 1, and 0 is not one",
      },
      {
        code: "ITEM_REMOVED",
        id: "req-9",
        message: "request req-9 was #4 on the running list and has been removed, so it is not added again",
        seq: 4,
      },
    ]);
  });
});
