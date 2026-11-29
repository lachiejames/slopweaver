/**
 * `desktop install` never interrupts a voice call: a live console lease refuses the run before anything is
 * quit, it is read again before the quit and after the swap, a lapsed or swept lease holds nothing, and a
 * folder or lease that cannot be read refuses rather than counting as no call. A clean signed build a call refuses
 * at the quit is kept in the stage for the next Update the owner presses, never installed unasked.
 */
import { describe, expect, it } from "vitest";

import { APP_SUPPORT } from "../../../../../../cli/commands/desktop/installProcess.js";
import { installHeld } from "../../../../../../cli/commands/desktop/installRun.js";
import type { InstallSeams } from "../../../../../../cli/commands/desktop/installSeams.js";
import { refuseDuringCall } from "../../../../../../cli/commands/desktop/installStamp.js";
import { DesktopInstallErrors } from "../../../../../../desktop/errors.js";
import { INSTALLED_BUNDLE } from "../../../../../../desktop/installPlan.js";
import { stagePaths } from "../../../../../../desktop/stagedBuild.js";
import { unwrapErr } from "../../../../../../lib/result.js";
import {
  applications,
  type Behaviour,
  fsError,
  HEAD_SHA,
  holdsFolder,
  macWith,
  NONCE,
  NOW_MS,
  OUTPUT,
  READY,
  READY_BUNDLE,
  stageBuild,
  under,
  writeLease,
} from "./fakeMac.js";
import { fakeSeams } from "./seams.js";

const HOLDS = holdsFolder();
const OLDER_SHA = "0123456789abcdef0123456789abcdef01234567";
const REPLACED = stagePaths({ appSupport: APP_SUPPORT, nonce: NONCE }).replaced;

describe("installHeld", () => {
  it("refuses while a voice call holds a lease, before recovering or quitting anything", async () => {
    const mac = macWith({
      folders: [
        [INSTALLED_BUNDLE, "old", 1],
        ["/Applications/.Slopweaver-previous-3", "older", 1],
      ],
    });
    writeLease({ mac, untilMs: NOW_MS + 30_000 });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour: { launch: "runs" }, mac }) });
    expect(unwrapErr(done).code).toBe("CALL_LIVE");
    expect(mac.running.get(29179)).toBe(INSTALLED_BUNDLE);
    expect(applications({ mac })).toEqual([`/Applications/.Slopweaver-previous-3 older`, `${INSTALLED_BUNDLE} old`]);
  });

  it("installs past a call lease that has lapsed", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    writeLease({ mac, untilMs: NOW_MS - 1 });
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour: { launch: "runs" }, mac }) });
    expect(done.isOk()).toBe(true);
  });

  it("reads the leases again before the quit, so a call started during the build keeps its app", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const behaviour: Behaviour = { callDuringBuild: true, launch: "runs" };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done).code).toBe("CALL_LIVE");
    expect(mac.running.get(29179)).toBe(INSTALLED_BUNDLE);
    expect(applications({ mac })).toEqual([`${INSTALLED_BUNDLE} old`]);
  });

  it("keeps a clean build a call refused in the stage, and installs it on the next press without building", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const first = await installHeld({
      home: "/home",
      seams: fakeSeams({ behaviour: { callDuringBuild: true, launch: "runs" }, mac }),
    });
    expect(unwrapErr(first)).toEqual(DesktopInstallErrors.callLive({ calls: 1, staged: "461e873ed" }));
    expect(unwrapErr(first).message).toContain("the signed build of 461e873ed is kept staged");
    expect(mac.folders.get(READY_BUNDLE)!.tag).toBe("new");
    expect(under({ mac, root: OUTPUT })).toEqual([]);

    // The call hangs up: nothing installs until the owner presses Update again.
    writeLease({ mac, untilMs: NOW_MS - 1 });
    expect(applications({ mac })).toEqual([`${INSTALLED_BUNDLE} old`]);
    expect(mac.running.get(29179)).toBe(INSTALLED_BUNDLE);

    const linesBefore = mac.lines.length;
    const callsBefore = mac.calls.length;
    const second = await installHeld({ home: "/home", seams: fakeSeams({ behaviour: { launch: "runs" }, mac }) });
    expect(second.isOk()).toBe(true);
    expect(applications({ mac })).toEqual([`${INSTALLED_BUNDLE} new`]);
    const secondLines = mac.lines.slice(linesBefore);
    const secondCalls = mac.calls.slice(callsBefore);
    expect(secondLines).toContain("staged: installing the build prebuilt at 461e873ed, so nothing is built now");
    expect(secondLines.filter((line) => line.startsWith("building:"))).toEqual([]);
    expect(secondCalls).toContain("codesign --verify");
    expect(secondCalls.filter((call) => call === "codesign --sign")).toEqual([]);
    expect(under({ mac, root: `${APP_SUPPORT}/staged` })).toEqual([]);
  });

  it("deletes a build a call refused when the checkout carried local edits, since the stage holds only commits", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const behaviour: Behaviour = { callDuringBuild: true, dirtyShell: true, launch: "runs" };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done)).toEqual(DesktopInstallErrors.callLive({ calls: 1, staged: undefined }));
    expect(under({ mac, root: READY })).toEqual([]);
    expect(under({ mac, root: OUTPUT })).toEqual([]);
    expect(applications({ mac })).toEqual([`${INSTALLED_BUNDLE} old`]);
  });

  it("deletes a build a call refused when it cannot be moved into the stage, and says nothing is kept", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const behaviour: Behaviour = { callDuringBuild: true, launch: "runs", unmovable: OUTPUT };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done)).toEqual(DesktopInstallErrors.callLive({ calls: 1, staged: undefined }));
    expect(under({ mac, root: READY })).toEqual([]);
    expect(under({ mac, root: OUTPUT })).toEqual([]);
    expect(applications({ mac })).toEqual([`${INSTALLED_BUNDLE} old`]);
  });

  it("puts an older staged build back when the call-refused build will not move in after it", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    stageBuild({ mac, sha: OLDER_SHA, tag: "older" });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const behaviour: Behaviour = { callDuringBuild: true, launch: "runs", unmovable: OUTPUT };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done)).toEqual(DesktopInstallErrors.callLive({ calls: 1, staged: undefined }));
    expect(mac.folders.get(READY_BUNDLE)!.tag).toBe("older");
    expect(under({ mac, root: REPLACED })).toEqual([]);
    expect(under({ mac, root: OUTPUT })).toEqual([]);
  });

  it("replaces an older staged build with the call-refused one, leaving nothing set aside", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    stageBuild({ mac, sha: OLDER_SHA, tag: "older" });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const behaviour: Behaviour = { callDuringBuild: true, launch: "runs" };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done)).toEqual(DesktopInstallErrors.callLive({ calls: 1, staged: "461e873ed" }));
    expect(mac.folders.get(READY_BUNDLE)!.tag).toBe("new");
    expect(under({ mac, root: REPLACED })).toEqual([]);
  });

  it("keeps a usable staged build it could not claim when the call-refused build cannot set it aside", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    stageBuild({ mac, sha: HEAD_SHA, tag: "prebuilt" });
    mac.running.set(29179, INSTALLED_BUNDLE);
    const behaviour: Behaviour = { callDuringBuild: true, launch: "runs", unmovable: READY };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done)).toEqual(DesktopInstallErrors.callLive({ calls: 1, staged: undefined }));
    expect(mac.folders.get(READY_BUNDLE)!.tag).toBe("prebuilt");
    expect(under({ mac, root: OUTPUT })).toEqual([]);
    expect(applications({ mac })).toEqual([`${INSTALLED_BUNDLE} old`]);
  });

  it("never quits a call started after the swap, neither in the second quit nor in a rollback", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    const behaviour: Behaviour = { callAfterSwap: true, launch: "runs" };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done).code).toBe("CALL_LIVE");
    expect(mac.running.get(777)).toBe(INSTALLED_BUNDLE);
    expect(mac.calls).not.toContain("open");
  });

  it("says why the new build failed when a call started since refuses its rollback", async () => {
    const mac = macWith({ folders: [[INSTALLED_BUNDLE, "old", 1]] });
    const behaviour: Behaviour = { callAtOpen: true, launch: "never" };
    const done = await installHeld({ home: "/home", seams: fakeSeams({ behaviour, mac }) });
    expect(unwrapErr(done).code).toBe("CALL_LIVE");
    expect(mac.running.get(778)).toBe("/Users/owner/Desktop/Slopweaver.app");
    expect(
      mac.lines.filter((line) => line.startsWith("rollback: not done, and the new build had failed: ")),
    ).toHaveLength(1);
  });
});

describe("refuseDuringCall", () => {
  it("counts every live lease, and none that lapsed", () => {
    const mac = macWith({ folders: [] });
    writeLease({ mac, untilMs: NOW_MS + 30_000 });
    mac.folders.set(`${HOLDS}/call-2.json`, { mtimeMs: 1, tag: "lease" });
    mac.files.set(`${HOLDS}/call-2.json`, JSON.stringify({ callId: "call-2", untilMs: NOW_MS - 1 }));
    const seams = fakeSeams({ behaviour: { launch: "runs" }, mac });
    expect(unwrapErr(refuseDuringCall({ home: "/home", seams }))).toEqual(
      DesktopInstallErrors.callLive({ calls: 1, staged: undefined }),
    );
  });

  it("reads a hold folder removed while it is listed as holding no call", () => {
    const mac = macWith({ folders: [] });
    writeLease({ mac, untilMs: NOW_MS + 30_000 });
    const seams = fakeSeams({ behaviour: { launch: "runs" }, mac });
    const vanishing: InstallSeams = {
      ...seams,
      names: ({ path }) => {
        if (path === HOLDS) {
          mac.folders.delete(HOLDS);
          throw fsError({ code: "ENOENT", path });
        }
        return seams.names({ path });
      },
    };
    expect(refuseDuringCall({ home: "/home", seams: vanishing }).isOk()).toBe(true);
  });

  it("refuses rather than reading no call when a folder cannot be listed, though existsSync calls it absent", () => {
    const mac = macWith({ folders: [] });
    writeLease({ mac, untilMs: NOW_MS + 30_000 });
    const seams = fakeSeams({ behaviour: { launch: "runs" }, mac });
    // A folder whose parent lost its execute bit: listing it is EACCES, and `existsSync` answers false.
    const unlistable: InstallSeams = {
      ...seams,
      exists: ({ path }) => path !== HOLDS && seams.exists({ path }),
      names: ({ path }) => {
        if (path === HOLDS) {
          throw fsError({ code: "EACCES", path });
        }
        return seams.names({ path });
      },
    };
    const refused = unwrapErr(refuseDuringCall({ home: "/home", seams: unlistable }));
    expect(refused.code).toBe("STEP_FAILED");
    expect(refused.message).toContain(`EACCES: ${HOLDS}`);
  });

  it("refuses rather than reading no call when a listed lease cannot be read", () => {
    const mac = macWith({ folders: [] });
    writeLease({ mac, untilMs: NOW_MS + 30_000 });
    const seams = fakeSeams({ behaviour: { launch: "runs" }, mac });
    const unreadable: InstallSeams = {
      ...seams,
      readText: ({ path }) => {
        throw fsError({ code: "EMFILE", path });
      },
    };
    const refused = unwrapErr(refuseDuringCall({ home: "/home", seams: unreadable }));
    expect(refused.code).toBe("STEP_FAILED");
    expect(refused.message).toContain(`EMFILE: ${HOLDS}/call-1.json`);
  });

  it("reads a lease swept between the listing and the read as holding nothing", () => {
    const mac = macWith({ folders: [] });
    writeLease({ mac, untilMs: NOW_MS + 30_000 });
    const seams = fakeSeams({ behaviour: { launch: "runs" }, mac });
    const swept: InstallSeams = {
      ...seams,
      readText: ({ path }) => {
        throw fsError({ code: "ENOENT", path });
      },
    };
    expect(refuseDuringCall({ home: "/home", seams: swept }).isOk()).toBe(true);
  });

  it("never reads the heartbeat's temporary file beside a lease as one", () => {
    const mac = macWith({ folders: [] });
    writeLease({ mac, untilMs: NOW_MS - 1 });
    mac.folders.set(`${HOLDS}/call-1.json.4242.tmp`, { mtimeMs: 1, tag: "lease" });
    mac.files.set(`${HOLDS}/call-1.json.4242.tmp`, JSON.stringify({ callId: "call-1", untilMs: NOW_MS + 30_000 }));
    const seams = fakeSeams({ behaviour: { launch: "runs" }, mac });
    expect(refuseDuringCall({ home: "/home", seams }).isOk()).toBe(true);
  });
});
