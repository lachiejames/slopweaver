/**
 * The clearing marker's name: the FULL digest of the dead lock's exact bytes, so two different dead locks never share
 * a marker. Its arbitration is exercised through the lock itself, in `privateTermsLock.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { clearingMarkerPath } from "../../../hygiene/privateTermsClearingMarker.js";

const JUDGED = "4242 dead-holder\n";

describe("clearingMarkerPath", () => {
  it("names the marker for all 64 hex characters of the judged bytes' digest", () => {
    // Reproduce the digest: `printf '4242 dead-holder\n' | shasum -a 256`
    expect(clearingMarkerPath({ judged: JUDGED, path: "/x/private-terms.tsv.lock" })).toBe(
      "/x/private-terms.tsv.lock.clearing-6776477ad209b83e8080906a196001b6f28a04772f21bcf7a9ef4b95d934e4dd",
    );
  });

  it("names a different marker for bytes that differ only in the token", () => {
    const one = clearingMarkerPath({ judged: JUDGED, path: "/x/l" });
    const other = clearingMarkerPath({ judged: "4242 dead-holdes\n", path: "/x/l" });
    expect(one).not.toBe(other);
  });
});
