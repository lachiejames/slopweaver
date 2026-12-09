/**
 * The dispatch row a landing registers for a non-ask card: where it lives on the board, whether one already carries the
 * utterance's anchor, and the registering itself. The seam `./cardLandApply.ts` lands through.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { frontMatterLines } from "../../../handover/doc.js";
import { type StatedWorkspace, workspaceRegisterArgv } from "../../../handover/workspace.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { cardDispatchAsk, cardDispatchSlug } from "../../../talk/cardLanding.js";
import { type CardLandingError, CardLandingErrors } from "../../../talk/cardLandingErrors.js";
import { runHandoverRegister } from "../handover/askRowRun.js";

/** A landing's priority on the board: the same p1 a relay and a typed steer get. */
const LANDING_PRIORITY = "p1";

/**
 * The board row an utterance's dispatch lands as: the row already carrying its anchor, or one registered now under the
 * first free slug.
 *
 * @param anchor the utterance's anchor
 * @param cardKey the card the words landed on
 * @param words what they said
 * @param dir the board
 * @param home the Slopweaver home
 * @param workspace whose work the registered row is, when the caller holds evidence of it
 * @returns the row's slug, or the write that failed
 */
export async function dispatchWork({
  anchor,
  cardKey,
  words,
  dir,
  home,
  workspace,
}: {
  anchor: string;
  cardKey: string;
  words: string;
  dir: string;
  home: string;
  workspace: StatedWorkspace | undefined;
}): Promise<Result<string, CardLandingError>> {
  const slot = dispatchSlot({ anchor, dir });
  if (slot.kind === "carries") {
    return ok(slot.slug);
  }
  const slug = slot.slug;
  const exit = await runHandoverRegister([
    "node",
    "slopweaver",
    "handover",
    "register",
    "--ask",
    cardDispatchAsk({ anchor, cardKey, words }),
    "--priority",
    LANDING_PRIORITY,
    "--dispatch",
    "--slug",
    slug,
    "--anchor",
    anchor,
    ...workspaceRegisterArgv({ stated: workspace }),
    "--dir",
    dir,
    "--home",
    home,
  ]);
  // `handover register` can exit non-zero after writing its row (a mirror step after the write), so the row on
  // disk carrying this anchor is the fact, and the exit code only the hint — `talk relay` reads it the same way.
  if (rowCarriesAnchor({ anchor, dir, slug })) {
    return ok(slug);
  }
  return err(CardLandingErrors.boardWriteFailed({ slug, why: `handover register exited ${String(exit)}` }));
}

/**
 * Where this utterance's dispatch row lives: the first of its anchor's slugs, then `-2`, `-3` and on, that carries its
 * anchor or holds nothing. A slug is twelve hex characters of a hash, so another row can already sit on one — a
 * collision, or a row written by hand — and a fixed slug would then refuse the landing at every retry.
 * The order is fixed, so every retry probes the same slugs and finds the row an earlier one wrote. There is no last
 * slug: the board holds finitely many rows, so a free one is always further on, and a bound would refuse the landing
 * at every retry once that many rows sat on its slugs.
 *
 * @param anchor the utterance's anchor
 * @param dir the board
 * @returns the slug carrying it, or the free slug to register
 */
function dispatchSlot({ anchor, dir }: { anchor: string; dir: string }): {
  readonly kind: "carries" | "free";
  readonly slug: string;
} {
  const base = cardDispatchSlug({ anchor });
  for (let slot = 1; ; slot += 1) {
    let slug = base;
    if (slot > 1) {
      slug = `${base}-${String(slot)}`;
    }
    if (rowCarriesAnchor({ anchor, dir, slug })) {
      return { kind: "carries", slug };
    }
    if (!existsSync(join(dir, `${slug}.md`)) && !existsSync(join(dir, "archive", `${slug}.md`))) {
      return { kind: "free", slug };
    }
  }
}

/**
 * Whether the board holds `slug`, live or archived, and it carries this utterance's anchor — a name alone could be
 * anyone's row. An archived one counts: a landing whose ledger append failed is finished by a later batch, and a
 * session may have archived its row in between, which registering again would duplicate. The anchor
 * is read from the row's own `anchor:` front-matter key, the one `handover register --anchor` writes: another row
 * merely MENTIONING the utterance is not its row.
 *
 * @returns whether the row carries the anchor
 */
export function rowCarriesAnchor({ dir, slug, anchor }: { dir: string; slug: string; anchor: string }): boolean {
  const own = new Set([`anchor: ${anchor}`, `anchor: ${JSON.stringify(anchor)}`]);
  return [join(dir, `${slug}.md`), join(dir, "archive", `${slug}.md`)].some((path) => {
    if (!existsSync(path)) {
      return false;
    }
    try {
      return frontMatterLines({ text: readFileSync(path, "utf8") }).some((line) => own.has(line.trimEnd()));
    } catch {
      return false;
    }
  });
}
