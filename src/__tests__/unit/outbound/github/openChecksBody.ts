/**
 * A layout-1 C3 body that ends on its open run of checks, and the edits a test writes into it — shared fixtures
 * for `c3BodyLayoutOne.test.ts`.
 */
import { unwrap } from "../../../../lib/result.js";
import { renderBodyIn } from "../../../../outbound/github/render.js";
import type { PrBody } from "../../../../outbound/github/types.js";
import { FEATURE_BODY } from "./fixtures.js";

/** A screenshot as github.com's editor writes one, on a synthetic attachment id. */
export const PASTE =
  '<img width="1512" height="982" alt="Image" src="https://github.com/user-attachments/assets/abc-1" />';

/** The feature body with no Not-checked list and no fold, so in layout 1 it ends on its open run of checks. */
export const OPEN_CHECKS_BODY: PrBody = { ...FEATURE_BODY, notChecked: [], rerun: [] };

/** {@link OPEN_CHECKS_BODY} rendered in layout 1. */
export const OPEN_CHECKS_BYTES = unwrap(renderBodyIn({ body: OPEN_CHECKS_BODY, layout: 1 }));

/** The layout-1 render's second check paragraph, the last block it writes. */
export const SECOND_CHECK = "<p>A sign-in saved before still reads.</p>";

/**
 * The layout-1 render with `inserted` written immediately before its second check.
 *
 * @param inserted the text a test writes in front of the second check
 * @returns the edited body bytes
 */
export function insertedBeforeSecondCheck({ inserted }: { inserted: string }): string {
  return OPEN_CHECKS_BYTES.replace(SECOND_CHECK, `${inserted}${SECOND_CHECK}`);
}
