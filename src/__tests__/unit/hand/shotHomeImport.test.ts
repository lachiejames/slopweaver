/**
 * The one-time import of a checkout's old hand-step pictures: which digests the register names, what the old
 * directory offers under each (a missing, corrupt or linked one simply absent), and the framed witness the marker keeps.
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { handShotImportSource, readHomeHandShots, referencedHandShotDigests } from "../../../hand/shotHomeImport.js";
import { handShotPath } from "../../../hand/shotStore.js";
import { buildHandStep } from "../../../hand/step.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

/** A PNG header declaring this size — all a picture's checks read. */
function pngBytes({ width }: { width: number }): Buffer {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).copy(
    bytes,
  );
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(900, 20);
  return bytes;
}

/** A picture's name. */
function digestOf({ bytes }: { bytes: Buffer }): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const ONE = pngBytes({ width: 1440 });
const TWO = pngBytes({ width: 1280 });

/** A posting of `id`, carrying a picture named `sha256` when one is given, as a register line. */
function postedLine({ id, sha256 }: { id: string; sha256: string | undefined }): string {
  const shot =
    sha256 === undefined
      ? {}
      : { shot: { boxes: [{ height: 10, label: "here", width: 10, x: 0, y: 0 }], height: 900, sha256, width: 1280 } };
  const step = unwrap(
    buildHandStep({
      draft: {
        id,
        postedBy: "workspace:129",
        postedIso: "2026-11-02T08:50:27.957Z",
        unblocks: "handover run datadog-monitor-deploy",
        url: "https://console.cloud.google.com/",
        what: "Sign in to Google Cloud so the monitor deploy can finish",
        witness: `slopweaver hand done ${id}`,
        ...shot,
      },
    }),
  );
  return JSON.stringify({ kind: "posted", step });
}

/** The register as the store holds it, one numbered line per text. */
function storedOf({ texts }: { texts: readonly string[] }): {
  lines: readonly { line: Buffer; lineNumber: number }[];
  retirements: readonly string[];
} {
  return { lines: texts.map((text, index) => ({ line: Buffer.from(text), lineNumber: index + 1 })), retirements: [] };
}

describe("referencedHandShotDigests", () => {
  it("names each picture a readable posting carries once, in register order, and skips the rest", () => {
    const one = digestOf({ bytes: ONE });
    const two = digestOf({ bytes: TWO });
    const stored = storedOf({
      texts: [
        postedLine({ id: "second-pic", sha256: two }),
        postedLine({ id: "no-pic", sha256: undefined }),
        "{not json",
        postedLine({ id: "first-pic", sha256: one }),
        postedLine({ id: "again-pic", sha256: two }),
      ],
    });
    expect(referencedHandShotDigests({ stored })).toEqual([two, one]);
  });

  it("names nothing for an empty register", () => {
    expect(referencedHandShotDigests({ stored: storedOf({ texts: [] }) })).toEqual([]);
  });
});

describe("handShotImportSource", () => {
  it("is absent when the register names no picture, since nothing was considered", () => {
    expect(handShotImportSource({ found: [] })).toEqual({ state: "absent" });
  });

  it("keeps only valid pictures, and witnesses every name with what was found under it", () => {
    const one = digestOf({ bytes: ONE });
    const two = digestOf({ bytes: TWO });
    const corrupt = Buffer.from("not the posted bytes");
    const source = handShotImportSource({
      found: [
        { bytes: ONE, sha256: one },
        { bytes: null, sha256: two },
        { bytes: corrupt, sha256: "c".repeat(64) },
      ],
    });
    const framed = createHash("sha256")
      .update(`${one}\u000040\u0000`)
      .update(ONE)
      .update(`${two}\u0000-1\u0000`)
      .update(`${"c".repeat(64)}\u0000${String(corrupt.length)}\u0000`)
      .update(corrupt)
      .digest("hex");
    expect(source).toEqual({
      records: [{ body: ONE, sha256: one }],
      state: "present",
      witness: { bytes: 40 + corrupt.length, sha256: `sha256:${framed}` },
    });
  });

  it("witnesses a picture found missing differently from one found empty", () => {
    const two = digestOf({ bytes: TWO });
    const missing = handShotImportSource({ found: [{ bytes: null, sha256: two }] });
    const empty = handShotImportSource({ found: [{ bytes: Buffer.alloc(0), sha256: two }] });
    // Both keep no record and count no bytes, so only the framed witness can tell them apart.
    expect(missing).toMatchObject({ records: [], state: "present", witness: { bytes: 0 } });
    expect(empty).toMatchObject({ records: [], state: "present", witness: { bytes: 0 } });
    expect(missing).not.toEqual(empty);
  });
});

describe("readHomeHandShots", () => {
  const dirs: string[] = [];
  afterEach(() => {
    dirs.splice(0).forEach((dir) => {
      rmSync(dir, { force: true, recursive: true });
    });
  });
  const scratchHome = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "hand-shot-import-"));
    dirs.push(dir);
    const home = join(dir, "home");
    mkdirSync(home);
    return home;
  };
  const plant = ({ home, sha256, bytes }: { home: string; sha256: string; bytes: Buffer }): string => {
    const path = handShotPath({ home, sha256 });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    return path;
  };

  it("imports a valid picture, and treats a missing or corrupt one as absent, inventing nothing", () => {
    const home = scratchHome();
    const one = digestOf({ bytes: ONE });
    const two = digestOf({ bytes: TWO });
    plant({ bytes: ONE, home, sha256: one });
    plant({ bytes: Buffer.from("changed under its name"), home, sha256: "d".repeat(64) });
    const source = unwrap(readHomeHandShots({ digests: [one, two, "d".repeat(64)], home }));
    expect(source).toMatchObject({ records: [{ body: ONE, sha256: one }], state: "present" });
  });

  it("never follows a symbolic link out of the home", () => {
    const home = scratchHome();
    const one = digestOf({ bytes: ONE });
    const elsewhere = join(dirname(home), "elsewhere");
    mkdirSync(join(elsewhere, "shots", one.slice(0, 2)), { recursive: true });
    writeFileSync(join(elsewhere, "shots", one.slice(0, 2), one), ONE);
    // `hand-steps` itself is the link, so following it would import a picture from outside the home.
    symlinkSync(elsewhere, join(home, "hand-steps"));
    const source = unwrap(readHomeHandShots({ digests: [one], home }));
    expect(source).toMatchObject({ records: [], state: "present", witness: { bytes: 0 } });
  });

  it("refuses a picture that is there and will not read, rather than settling the import without it", () => {
    const home = scratchHome();
    const one = digestOf({ bytes: ONE });
    const path = plant({ bytes: ONE, home, sha256: one });
    chmodSync(path, 0o000);
    const refusal = unwrapErr(readHomeHandShots({ digests: [one], home }));
    chmodSync(path, 0o600);
    expect(refusal.code).toBe("STORE_UNREADABLE");
    expect(refusal.message).toBe(
      `could not read the hand-step register at ${path} — refusing rather than reporting it empty`,
    );
  });
});
