/**
 * The one judgment every ChatGPT sidecar file asks before it is touched: each access judged on the final file, the
 * refusal the judge's own lines, and a write's temporary sibling never the path an entry is asked about. Every entry
 * is synthetic, under a throwaway home.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { judgeChatgptSidecar } from "../../../../corpus/chatgpt/sidecarProtection.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { NO_PROTECTION, protectingOnly } from "../../../noProtection.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A throwaway home and the sidecar file under it. */
function sidecar(): { home: string; path: string } {
  const home = mkdtempSync(join(tmpdir(), "chatgpt-sidecar-"));
  dirs.push(home);
  return { home, path: join(home, "corpus", "exports", "chatgpt", "archive-index.json") };
}

const WHAT = "the ChatGPT archive index";

describe("judgeChatgptSidecar", () => {
  it("allows every access when the list protects nothing", () => {
    const { home, path } = sidecar();
    const judged = judgeChatgptSidecar({
      accesses: ["read", "write"],
      home,
      path,
      protection: NO_PROTECTION,
      what: WHAT,
    });
    expect(unwrap(judged)).toBe(undefined);
  });

  it("refuses a write under a read-only entry, naming the file, and allows the read alone", () => {
    const { home, path } = sidecar();
    const protection = protectingOnly({ mode: "read-only", path });
    const refused = unwrapErr(judgeChatgptSidecar({ accesses: ["read", "write"], home, path, protection, what: WHAT }));
    expect(refused).toEqual([
      `refusing to read and write ${WHAT}: it would write to ${path}, which the owner's protect list marks read-only ` +
        `at ${path} (a synthetic fixture entry)`,
    ]);
    expect(unwrap(judgeChatgptSidecar({ accesses: ["read"], home, path, protection, what: WHAT }))).toBe(undefined);
  });

  it("refuses a read under a no-access entry on the file's directory", () => {
    const { home, path } = sidecar();
    const directory = join(home, "corpus", "exports", "chatgpt");
    const protection = protectingOnly({ mode: "no-access", path: directory });
    const refused = unwrapErr(judgeChatgptSidecar({ accesses: ["read"], home, path, protection, what: WHAT }));
    expect(refused.length).toBe(1);
    expect(refused[0]!).toContain(
      `it would read ${path}, which the owner's protect list marks no-access at ${directory}`,
    );
  });

  it("never refuses the final file over an entry naming a temporary sibling, which is not at or under it", () => {
    const { home, path } = sidecar();
    const sibling = `${path}.${String(process.pid)}.00000000-0000-4000-8000-000000000000.tmp`;
    const protection = protectingOnly({ mode: "no-access", path: sibling });
    const judged = judgeChatgptSidecar({ accesses: ["read", "write"], home, path, protection, what: WHAT });
    expect(unwrap(judged)).toBe(undefined);
  });
});
