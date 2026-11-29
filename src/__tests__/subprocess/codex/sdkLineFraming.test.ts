/**
 * The Codex SDK reads a raw U+2028 or U+2029 inside a JSON line as part of that line, through the real installed
 * `@openai/codex-sdk` and the one client factory (`codex/client.ts`'s `productionCodexClient`), with a fake CLI in
 * place of the vendored binary and no model call.
 *
 * Why: unpatched, the SDK frames the CLI's stdout with Node's `readline`, which ends a line at both separators, and
 * the CLI writes them raw inside JSON strings. A pass whose command output carried one — a review packet over a diff
 * hunk holding a separator, an `rg` over a tree with one in a test file — ended FATAL with `Failed to parse item`.
 * `.yarn/patches/@openai-codex-sdk-npm-*.patch` replaces that reader with a split on "\n" alone, keyed in
 * `package.json`'s resolutions on the exact SDK version, so a bump installs the SDK unpatched and THIS file is what
 * goes red. Every separator here is built from its code point: a raw one in this source is the bug's own trigger.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { productionCodexClient } from "../../../codex/client.js";
import { ok, unwrap } from "../../../lib/result.js";

const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x2029);

/** What a red here means, and the one line of the SDK to re-patch. */
const PATCH_DROPPED = [
  "the Codex SDK split a JSON line at U+2028/U+2029, so .yarn/patches/@openai-codex-sdk-npm-0.163.0-b247d9eff5.patch",
  "is not on the installed @openai/codex-sdk. A version bump installs it unpatched by design (the resolution is keyed",
  "on the exact version). Re-cut it: `yarn patch @openai/codex-sdk@npm:<version>`, replace",
  "`readline.createInterface({ input: child.stdout, crlfDelay: Infinity })` in CodexExec.run (dist/index.js) with that",
  "patch's `splitJsonLines(child.stdout)`, `yarn patch-commit -s <dir>`, re-key the",
  "`@openai/codex-sdk@npm:<version>` resolution in package.json to the new version, and delete the old patch file.",
].join(" ");

/**
 * The fake CLI: it reads the prompt to EOF as the real one does, then prints one turn whose command output and
 * answer carry both separators raw, as `JSON.stringify` leaves them. The answer's line reaches stdout in two writes
 * cut inside a separator's bytes, one line ends in CRLF, and the last ends with no line feed at all.
 */
const FAKE_CLI = `#!${process.execPath}
const L = String.fromCodePoint(0x2028);
const P = String.fromCodePoint(0x2029);
const line = (event) => JSON.stringify(event) + "\\n";
process.stdin.resume();
process.stdin.on("end", async () => {
  process.stdout.write(line({ thread_id: "T_FIXTURE", type: "thread.started" }));
  process.stdout.write(JSON.stringify({ type: "turn.started" }) + "\\r\\n");
  process.stdout.write(line({
    item: { aggregated_output: "docs/" + L + "guide.md", command: "sed -n 1,9p review-packet.md", exit_code: 0, id: "item_0", status: "completed", type: "command_execution" },
    type: "item.completed",
  }));
  const answer = Buffer.from(line({ item: { id: "item_1", text: "answer" + L + "one" + P + "two", type: "agent_message" }, type: "item.completed" }), "utf8");
  const cut = answer.indexOf(Buffer.from(L, "utf8")) + 1;
  process.stdout.write(answer.subarray(0, cut));
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.stdout.write(answer.subarray(cut));
  process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { cached_input_tokens: 0, input_tokens: 3, output_tokens: 2, reasoning_output_tokens: 0 } }));
});
`;

const minted: string[] = [];

afterEach(() => {
  for (const path of minted.splice(0)) {
    rmSync(path, { force: true, recursive: true });
  }
});

/** One case's fixture: the fake CLI, an empty Codex home and a bare scratch, all under one throwaway root. */
function fixture(): { cliPath: string; codexHome: string; scratch: string } {
  const root = mkdtempSync(join(tmpdir(), "sw-frame-"));
  minted.push(root);
  const cliPath = join(root, "codex");
  writeFileSync(cliPath, FAKE_CLI);
  chmodSync(cliPath, 0o755);
  const codexHome = join(root, "codex-home");
  const scratch = join(root, "scratch");
  mkdirSync(codexHome);
  mkdirSync(scratch);
  return { cliPath, codexHome, scratch };
}

describe.runIf(process.platform !== "win32")("the installed Codex SDK's JSON-lines framing", () => {
  it("parses a turn whose items carry raw U+2028 and U+2029, split across chunks, CRLF and an unterminated end", async () => {
    const { cliPath, codexHome, scratch } = fixture();
    const client = productionCodexClient({
      admitThread: () => ok(undefined),
      cli: { path: cliPath, pathDirs: [] },
      codexHome,
    });

    const result = await client
      .startThread({ workingDirectory: scratch })
      .run({ input: "review", outputSchema: undefined, signal: new AbortController().signal });

    expect(
      result.match(
        () => "answered",
        (error) => error.message,
      ),
      PATCH_DROPPED,
    ).toBe("answered");
    const turn = unwrap(result);
    expect(turn.finalResponse).toBe(`answer${LINE_SEPARATOR}one${PARAGRAPH_SEPARATOR}two`);
    expect(turn.usage).toStrictEqual({
      kind: "measured",
      usage: {
        cache_write_input_tokens: 0,
        cached_input_tokens: 0,
        input_tokens: 3,
        output_tokens: 2,
        reasoning_output_tokens: 0,
      },
    });
  });
});
