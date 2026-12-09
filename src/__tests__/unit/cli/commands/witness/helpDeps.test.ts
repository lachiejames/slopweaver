/**
 * `witness help`'s real thread seam, on the one path that refuses BEFORE Slack is read: a transport whose
 * `auth.test` names no bot user cannot prove the thread is the bot's own, so nothing is fetched and nothing posts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { productionWitnessHelpDeps } from "../../../../../cli/commands/witness/helpDeps.js";
import { unwrapErr } from "../../../../../lib/result.js";
import { WitnessHelpErrors } from "../../../../../live/witness/helpErrors.js";
import { fakeTransport } from "../listen/scheduledRecoverFakes.js";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-witness-help-deps-"));
  fixtureDirs.push(dir);
  return dir;
};

describe("productionWitnessHelpDeps' thread read", () => {
  it("refuses THREAD_UNREADABLE when auth.test names no bot user id, without reading the thread", async () => {
    const calls: string[] = [];
    const deps = productionWitnessHelpDeps({
      home: home(),
      openOverride: false,
      supervisor: undefined,
      token: "xoxb-FIXTURE",
      transport: fakeTransport({ calls }),
    });

    const refused = unwrapErr(
      await deps.thread({
        request: {
          key: { channel: "C0SYN000000001", messageTs: "1789000000.000200", threadTs: "1789000000.000100" },
          text: "can you help with this",
          userId: "U0SYNASKER",
        },
      }),
    );

    expect(refused).toEqual(WitnessHelpErrors.threadUnreadable({ why: "auth.test named no bot user id" }));
    expect(calls).toEqual([]);
  });
});
