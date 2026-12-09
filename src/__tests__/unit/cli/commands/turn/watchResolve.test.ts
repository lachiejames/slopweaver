/**
 * `turn watch`'s resolution, on its pure edge: where the watched worker runs when the ask has no current dispatch
 * record to say so.
 */
import { describe, expect, it } from "vitest";

import { workerCwdOf } from "../../../../../cli/commands/turn/watchResolve.js";

describe("workerCwdOf", () => {
  it("falls to this process's own directory when the ask has no current dispatch record", () => {
    expect(workerCwdOf({ record: undefined })).toBe(process.cwd());
  });
});
