/**
 * The shared harness for the `handover settle` card test files: the throwaway home and board each case runs over,
 * the relay turn, row and witness every case names, and the helpers that post a card, relay the owner's words over
 * it and run the settle in process over the test home's own register.
 *
 * `useSettleCardHome()` mints the home in a `beforeEach` and removes it in the `afterEach` it registers, so read
 * `home` and `dir` only inside a case. The board sits OUTSIDE `home/handovers`, so the store mirror stays out of it
 * (`testing.md`).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach } from "vitest";

import { askRowText } from "../../../../../cli/commands/handover/askRowText.js";
import { settleAskRow } from "../../../../../cli/commands/handover/settleRowRun.js";
import { handHomeFilePaths } from "../../../../../hand/registerHomeFiles.js";
import { buildHandStep, type HandStep } from "../../../../../hand/step.js";
import { appendHandRow, readOpenHandSteps } from "../../../../../hand/store.js";
import { parseHandoverDoc } from "../../../../../handover/doc.js";
import { settleCardDid } from "../../../../../handover/settleCard.js";
import { unwrap } from "../../../../../lib/result.js";
import { formRelayDraft } from "../../../../../talk/relayDraft.js";
import { claimTurn, markRegistered } from "../../../../../talk/relayStore.js";
import { fileHandRegister } from "../../../../handRegisterFixture.js";

/** The register every case reads and appends: the test home's own files. */
export const register = fileHandRegister();

/** The relay turn whose row every case settles. */
export const TURN = "a0000017-0000-4000-8000-000000000019";
/** The board slug that turn's row carries. */
export const SLUG = "talk-a00000170000";
/** The anchor that row names. */
export const ANCHOR = `talk:${TURN}`;
/** The witness a settle quotes. */
export const WITNESS = "https://example.invalid/archives/C1/p1788220579306599";
/** The fixture clock. */
export const NOW = "2026-09-27T05:01:07.803Z";

/** The case's throwaway state home; a live binding, assigned before each case and read only inside one. */
export let home = "";
/** The case's own handover board; a live binding, assigned before each case and read only inside one. */
export let dir = "";

/** Register the `beforeEach` that mints a fresh home and board, and the `afterEach` that removes them. */
export function useSettleCardHome(): void {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "settle-card-"));
    dir = mkdtempSync(join(tmpdir(), "settle-card-board-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
    rmSync(dir, { force: true, recursive: true });
  });
}

/**
 * The test home's own register file, which {@link register} reads and appends.
 *
 * @returns its path under the current home
 */
export const registerFile = (): string => handHomeFilePaths({ home }).register;

/**
 * `handover settle` in process over the test home's register, its receipt dropped.
 *
 * @returns the verb's exit code
 */
export const runSettle = ({ argv }: { argv: readonly string[] }): Promise<number> =>
  settleAskRow({ argv, out: () => undefined, register });

/**
 * One hand step named `id`, as `hand post` would build it.
 *
 * @returns the built step
 */
export function step({ id }: { id: string }): HandStep {
  return unwrap(
    buildHandStep({
      draft: {
        id,
        postedBy: "workspace:129",
        postedIso: "2026-09-27T04:35:44.113Z",
        unblocks: "handover run iso-controls",
        url: "https://example.invalid/controls",
        what: "Send the ISO reply so the controls can close",
        witness: `slopweaver hand done ${id}`,
      },
    }),
  );
}

/**
 * Post a card, relay the owner's words over it, and register the relay's row on the board.
 *
 * @param about the card key the relay names, or empty for none
 * @param registered whether the relay turn is marked registered
 * @returns the board row's path
 */
export function relayOver({ about, registered = true }: { about: string; registered?: boolean }): string {
  const draft = unwrap(
    formRelayDraft({
      about,
      heard: "",
      picture: { kind: "none", reason: "screen-not-shared" },
      readsAfter: [],
      say: "explain this card to me",
      turnId: TURN,
      typed: false,
      wordsAlone: false,
    }),
  );
  const claimed = unwrap(claimTurn({ draft, home, nowIso: NOW })).record;
  if (registered) {
    unwrap(markRegistered({ home, nowIso: NOW, record: claimed }));
  }
  const path = join(dir, `${SLUG}.md`);
  writeFileSync(
    path,
    askRowText({
      anchor: ANCHOR,
      ask: "explain this card to me",
      askedIso: "2026-09-27T05:00:00Z",
      branch: undefined,
      checkedIso: "2026-09-27T05:00:01Z",
      dispatch: false,
      finding: undefined,
      priority: undefined,
      repo: undefined,
      shape: undefined,
      slug: SLUG,
    }),
  );
  return path;
}

/**
 * `handover settle` of {@link SLUG} as answered, over the current home and board.
 *
 * @param extra flags appended after the standard ones
 * @returns the verb's exit code
 */
export const settle = ({
  extra = [],
  witness = WITNESS,
}: { extra?: readonly string[]; witness?: string } = {}): Promise<number> =>
  runSettle({
    argv: [
      "node",
      "slopweaver",
      "handover",
      "settle",
      SLUG,
      "--as",
      "answered",
      "--witness",
      witness,
      "--lessons",
      "none",
      "--home",
      home,
      "--dir",
      dir,
      ...extra,
    ],
  });

/**
 * The ids of every open hand step.
 *
 * @returns them, oldest first
 */
export const openIds = async (): Promise<readonly string[]> =>
  unwrap(await readOpenHandSteps({ home, register })).steps.map((one) => one.id);

/** Post the card `id`, open. */
export const postOpen = async ({ id }: { id: string }): Promise<void> => {
  unwrap(await appendHandRow({ home, register, row: { kind: "posted", step: step({ id }) } }));
};

/**
 * The board row at `path`, parsed.
 *
 * @returns the parsed doc and its problems
 */
export const doc = ({ path }: { path: string }): ReturnType<typeof parseHandoverDoc> =>
  parseHandoverDoc({ path, text: readFileSync(path, "utf8") });

/** The `did` a card settled by an answered settle of {@link SLUG} carries. */
export const DID = settleCardDid({ settlement: "answered", slug: SLUG, witness: WITNESS });
