/**
 * Serving a hand step's picture from the store: only a digest reaches the store, only a PNG whose bytes hash to it and
 * whose recorded length is the length read is sent, and every failure — an outage included — is the plain 404.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { type HandShotRow, handShotResponse, serveHandShot } from "../../lib/handShotStore";

/** A PNG's signature and a few bytes past it — enough to be typed, not decoded. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

/** A JPEG's opening bytes: a picture, but never a step's. */
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

/** The lowercase-hex SHA-256 of some bytes. */
function sha({ bytes }: { bytes: Uint8Array }): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A row holding these bytes, at their own length. */
function rowOf({ bytes }: { bytes: Uint8Array }): HandShotRow {
  return { body: bytes, byteLength: bytes.length };
}

describe("handShotResponse", () => {
  it("answers the exact stored bytes as a PNG, sandboxed and immutable", async () => {
    const response = handShotResponse({ row: rowOf({ bytes: PNG }), sha256: sha({ bytes: PNG }) });
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
    });
  });

  it.each([
    ["no row is held", undefined, sha({ bytes: PNG })],
    ["the bytes do not hash to the name", rowOf({ bytes: PNG }), "0".repeat(64)],
    ["the recorded length is not the length read", { body: PNG, byteLength: PNG.length + 1 }, sha({ bytes: PNG })],
    ["the bytes are a picture but not a PNG", rowOf({ bytes: JPEG }), sha({ bytes: JPEG })],
  ])("is the plain 404 when %s", async (_why, row, sha256) => {
    const response = handShotResponse({ row, sha256 });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(`no hand-step picture ${sha256}`);
  });
});

describe("serveHandShot", () => {
  it("reads the row the digest names and answers it", async () => {
    const asked: string[] = [];
    const response = await serveHandShot({
      readRow: async ({ sha256 }) => {
        asked.push(sha256);
        return rowOf({ bytes: PNG });
      },
      sha256: sha({ bytes: PNG }),
    });
    expect(response.status).toBe(200);
    expect(asked).toEqual([sha({ bytes: PNG })]);
  });

  it("never asks the store for a name that is not a digest", async () => {
    const asked: string[] = [];
    const response = await serveHandShot({
      readRow: async ({ sha256 }) => {
        asked.push(sha256);
        return rowOf({ bytes: PNG });
      },
      sha256: "../../etc/passwd",
    });
    expect(response.status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("answers a store that cannot be reached with a 503 naming the store, never 'no picture' or the cause", async () => {
    const response = await serveHandShot({
      readRow: async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:54322");
      },
      sha256: sha({ bytes: PNG }),
    });
    expect([response.status, await response.text()]).toEqual([
      503,
      `the store could not be read for hand-step picture ${sha({ bytes: PNG })}`,
    ]);
  });
});
