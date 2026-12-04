/**
 * An e2e test instance's end, as the walk reports it: a close is a line and nothing more, a kill is a line that fails the run.
 */
import { describe, expect, it } from "vitest";

import { e2eCloseLine, e2eRunFatal } from "../../../desktop/e2eClose.js";

describe("e2eClose", () => {
  it("reports a closed instance with its elapsed time and stops nothing", () => {
    const close = { elapsedMs: 412, kind: "closed" } as const;
    expect(e2eCloseLine({ close })).toBe("closed in 412 ms");
    expect(e2eRunFatal({ called: undefined, close })).toBe(undefined);
  });

  it("reports a killed instance with its elapsed time and fails the run on it", () => {
    const close = { elapsedMs: 30_001, kind: "killed" } as const;
    const line = "killed after 30001 ms: the test instance's quit threw, so its process was killed";
    expect(e2eCloseLine({ close })).toBe(line);
    expect(e2eRunFatal({ called: undefined, close })).toBe(line);
  });

  it("stops nothing when the run walked no steps, so launched no instance", () => {
    expect(e2eRunFatal({ called: undefined, close: undefined })).toBe(undefined);
  });

  it("keeps the call leg's own stop ahead of the close", () => {
    const close = { elapsedMs: 30_001, kind: "killed" } as const;
    expect(e2eRunFatal({ called: "a call could not be proven ended", close })).toBe("a call could not be proven ended");
  });
});
