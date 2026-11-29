/**
 * What `swapThenDelete` does with a build's own folder once its swap is over, driven directly rather than through a
 * whole install: deleted after a swap that installed or failed, kept at the stage only when a live call refused the
 * swap and a keep folder is named, and a delete that fails reported rather than thrown.
 */
import { describe, expect, it } from "vitest";

import { swapThenDelete } from "../../../../../../cli/commands/desktop/installBuildFolder.js";
import { DesktopInstallErrors } from "../../../../../../desktop/errors.js";
import { err, ok, unwrap, unwrapErr } from "../../../../../../lib/result.js";
import { type FakeMac, macWith } from "./fakeMac.js";
import { fakeSeams } from "./seams.js";

const BUILD = "/b/build";
const KEEP = { aside: "/s/replaced-7", folder: "/s/ready", staged: "461e873ed" };

/**
 * Every folder left on the fake Mac, with the build it holds.
 *
 * @returns one `<path> <tag>` line per folder, sorted
 */
function folders({ mac }: { mac: FakeMac }): readonly string[] {
  return [...mac.folders].map(([path, { tag }]) => `${path} ${tag}`).toSorted();
}

describe("swapThenDelete", () => {
  it("deletes the build folder after a swap that installed, handing the swap's line on first", async () => {
    const mac = macWith({ folders: [[`${BUILD}/Slopweaver.app`, "new", 1]] });
    const done = await swapThenDelete({
      folder: BUILD,
      keep: undefined,
      seams: fakeSeams({ behaviour: { launch: "runs" }, mac }),
      swap: async () => ok({ backup: "/Applications/.prev", line: "installed: x", resetFor: undefined }),
    });
    expect(unwrap(done)).toEqual({ backup: "/Applications/.prev", pending: ["installed: x"], resetFor: undefined });
    expect(folders({ mac })).toEqual([]);
  });

  it("keeps a build a live call refused at the keep folder, and the refusal names it as kept", async () => {
    const mac = macWith({ folders: [[`${BUILD}/Slopweaver.app`, "new", 1]] });
    const done = await swapThenDelete({
      folder: BUILD,
      keep: KEEP,
      seams: fakeSeams({ behaviour: { launch: "runs" }, mac }),
      swap: async () => err(DesktopInstallErrors.callLive({ calls: 1, staged: undefined })),
    });
    expect(unwrapErr(done).message).toBe(DesktopInstallErrors.callLive({ calls: 1, staged: "461e873ed" }).message);
    expect(folders({ mac })).toEqual(["/s/ready/Slopweaver.app new"]);
  });

  it("deletes a build a live call refused when no keep folder is named, the refusal unchanged", async () => {
    const mac = macWith({ folders: [[`${BUILD}/Slopweaver.app`, "new", 1]] });
    const done = await swapThenDelete({
      folder: BUILD,
      keep: undefined,
      seams: fakeSeams({ behaviour: { launch: "runs" }, mac }),
      swap: async () => err(DesktopInstallErrors.callLive({ calls: 1, staged: undefined })),
    });
    expect(unwrapErr(done).message).toBe(DesktopInstallErrors.callLive({ calls: 1, staged: undefined }).message);
    expect(folders({ mac })).toEqual([]);
  });

  it("deletes a build that any other failure stopped, even with a keep folder named", async () => {
    const mac = macWith({ folders: [[`${BUILD}/Slopweaver.app`, "new", 1]] });
    const done = await swapThenDelete({
      folder: BUILD,
      keep: KEEP,
      seams: fakeSeams({ behaviour: { launch: "runs" }, mac }),
      swap: async () => err(DesktopInstallErrors.stepFailed({ command: "yarn app", detail: "exit 1" })),
    });
    expect(unwrapErr(done).code).toBe("STEP_FAILED");
    expect(folders({ mac })).toEqual([]);
  });

  it("hands on a delete that fails after a swap that installed, rather than throwing it", async () => {
    const mac = macWith({ folders: [[`${BUILD}/Slopweaver.app`, "new", 1]] });
    const done = await swapThenDelete({
      folder: BUILD,
      keep: undefined,
      seams: fakeSeams({ behaviour: { launch: "runs", undeletable: BUILD }, mac }),
      swap: async () => ok({ backup: undefined, line: "installed: x", resetFor: undefined }),
    });
    expect(unwrap(done).pending).toEqual([
      "installed: x",
      `cleanup: could not put the new app at /Applications/Slopweaver.app: could not delete the build folder at ${BUILD}: EPERM: ${BUILD}`,
    ]);
    expect(folders({ mac })).toEqual([`${BUILD}/Slopweaver.app new`]);
  });
});
