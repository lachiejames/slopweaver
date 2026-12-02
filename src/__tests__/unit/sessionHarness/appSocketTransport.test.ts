/**
 * The production transport over a real Unix socket in a throwaway directory: a stand-in control plane answers,
 * refuses, hangs up, holds or floods, and the transport maps each into the seam's failure kinds. No app is involved —
 * the socket is a filesystem fixture in a throwaway directory each test removes.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import {
  APP_HARNESS_MAX_LINE_BYTES,
  APP_HARNESS_PROTOCOL_VERSION,
  type AppHarnessRequest,
  appHarnessSocketPath,
  type CodexAppLaunchSpec,
} from "../../../sessionHarness/appProtocol.js";
import {
  APP_PROTOCOL_MISMATCH_MESSAGE,
  holdsOtherProtocolSocket,
  socketAppTransport,
} from "../../../sessionHarness/appSocketTransport.js";

/** What the stand-in control plane does with the one request line it reads. */
type Behaviour =
  | { readonly kind: "answer"; readonly envelope: (options: { requestId: string }) => unknown }
  | { readonly kind: "hang-up" }
  | { readonly kind: "hold" }
  | { readonly kind: "flood" };

/** A Codex launch within the bound, which a case lengthens one field of. */
const LAUNCH: CodexAppLaunchSpec = {
  codexHome: "/h/codex-one",
  directory: "/work/acme",
  judgedInstanceId: "instance-a",
  ledgerKey: "abc-1",
  title: "abc-1",
  vendor: "codex",
};

let root = "";
let server: Server | undefined;

// Under `/tmp`, as the installed app's own root is, and not the per-file `$TMPDIR` sandbox: on darwin that sandbox
// already sits under `/var/folders/…`, and a socket path past 104 bytes fails to bind with EINVAL.
beforeEach(() => {
  root = mkdtempSync(join("/tmp", "sat-"));
});

afterEach(async () => {
  const open = server;
  server = undefined;
  await new Promise<void>((resolve) => {
    if (open === undefined) {
      resolve();
      return;
    }
    open.close(() => {
      resolve();
    });
  });
  rmSync(root, { force: true, recursive: true });
});

function act({ behaviour, line, reply }: { behaviour: Behaviour; line: string; reply: (text: string) => void }): void {
  switch (behaviour.kind) {
    case "answer": {
      const { requestId } = JSON.parse(line) as { requestId: string };
      reply(`${JSON.stringify(behaviour.envelope({ requestId }))}\n`);
      return;
    }
    case "flood": {
      reply("x".repeat(APP_HARNESS_MAX_LINE_BYTES + 1));
      return;
    }
    case "hang-up":
    case "hold": {
      return;
    }
    default: {
      const never: never = behaviour;
      return never;
    }
  }
}

async function serve({ behaviour }: { behaviour: Behaviour }): Promise<void> {
  const { directory, socket } = appHarnessSocketPath({ root, uid: process.getuid!() });
  mkdirSync(directory, { mode: 0o700 });
  const listening = createServer((connection) => {
    connection.setEncoding("utf8");
    let buffered = "";
    connection.on("data", (chunk: string) => {
      buffered += chunk;
      const newline = buffered.indexOf("\n");
      if (newline === -1) {
        return;
      }
      if (behaviour.kind === "hang-up") {
        connection.end();
        return;
      }
      act({ behaviour, line: buffered.slice(0, newline), reply: (text) => connection.write(text) });
    });
  });
  server = listening;
  await new Promise<void>((resolve) => {
    listening.listen(socket, () => {
      resolve();
    });
  });
}

describe("socketAppTransport", () => {
  it("returns the answer the control plane gave to this request", async () => {
    await serve({
      behaviour: {
        envelope: ({ requestId }) => ({
          outcome: "answered",
          protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
          requestId,
          response: { kind: "interrupted" },
        }),
        kind: "answer",
      },
    });
    const answered = await socketAppTransport({ root })({
      request: { kind: "interrupt", sessionId: "0b5e" },
      timeoutMs: 5000,
    });
    expect(unwrap(answered)).toEqual({ kind: "interrupted" });
  });

  it("carries a refusal's code and message", async () => {
    await serve({
      behaviour: {
        envelope: ({ requestId }) => ({
          code: "SESSION_NOT_FOUND",
          message: "no app session app:0b5e",
          outcome: "refused",
          protocolVersion: APP_HARNESS_PROTOCOL_VERSION,
          requestId,
        }),
        kind: "answer",
      },
    });
    const refused = await socketAppTransport({ root })({
      request: { handle: "app:0b5e", kind: "resolve" },
      timeoutMs: 5000,
    });
    expect(unwrapErr(refused)).toEqual({
      code: "SESSION_NOT_FOUND",
      kind: "refused",
      message: "no app session app:0b5e",
    });
  });

  it("refuses a launch whose title or ledger key is past the bound before reaching for the socket", async () => {
    const pastBound = "a".repeat(201);
    const requests: readonly AppHarnessRequest[] = [
      { kind: "launch.prepare", spec: { ...LAUNCH, title: pastBound } },
      { kind: "launch.resume", sessionId: "0b5e", spec: { ...LAUNCH, ledgerKey: pastBound } },
    ];
    const failures = await Promise.all(
      requests.map(async (request) => unwrapErr(await socketAppTransport({ root })({ request, timeoutMs: 5000 }))),
    );
    expect(failures).toEqual([
      { code: "BAD_REQUEST", kind: "refused", message: "launch.prepare spec.title must be at most 200 characters" },
      { code: "BAD_REQUEST", kind: "refused", message: "launch.resume spec.ledgerKey must be at most 200 characters" },
    ]);
  });

  it("sends a launch whose title and ledger key are at the bound on to the socket", async () => {
    const atBound = "a".repeat(200);
    const failed = unwrapErr(
      await socketAppTransport({ root })({
        request: { kind: "launch.prepare", spec: { ...LAUNCH, ledgerKey: atBound, title: atBound } },
        timeoutMs: 5000,
      }),
    );
    expect(failed).toMatchObject({ causeCode: "ENOENT", kind: "unreachable" });
  });

  it("names the app as not serving when no socket is there", async () => {
    const { socket } = appHarnessSocketPath({ root, uid: process.getuid!() });
    const failed = unwrapErr(await socketAppTransport({ root })({ request: { kind: "ping" }, timeoutMs: 5000 }));
    expect(failed).toEqual({
      causeCode: "ENOENT",
      kind: "unreachable",
      message: `the Slopweaver desktop app is not serving sessions at ${socket} (ENOENT) — open it with \`slopweaver desktop open\`, or use --harness cmux`,
    });
  });

  it("says the app must be rebuilt, never a version number, when only another protocol version's socket is there", async () => {
    const { directory, socket } = appHarnessSocketPath({ root, uid: process.getuid!() });
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(join(directory, "session-harness-v2.sock"), "");
    expect(socket.endsWith("session-harness-v2.sock")).toBe(false);
    const failed = unwrapErr(await socketAppTransport({ root })({ request: { kind: "ping" }, timeoutMs: 5000 }));
    expect(failed).toEqual({
      causeCode: "PROTOCOL_MISMATCH",
      kind: "unreachable",
      message: APP_PROTOCOL_MISMATCH_MESSAGE,
    });
  });

  it("says the app must be rebuilt when it answers in a shape this protocol version cannot read", async () => {
    await serve({
      behaviour: {
        envelope: ({ requestId }) => ({
          outcome: "answered",
          protocolVersion: APP_HARNESS_PROTOCOL_VERSION - 1,
          requestId,
          response: { kind: "interrupted" },
        }),
        kind: "answer",
      },
    });
    const failed = unwrapErr(await socketAppTransport({ root })({ request: { kind: "list" }, timeoutMs: 5000 }));
    expect(failed).toEqual({ kind: "malformed", message: APP_PROTOCOL_MISMATCH_MESSAGE });
  });

  it("calls a connection closed without an answer malformed", async () => {
    await serve({ behaviour: { kind: "hang-up" } });
    const failed = unwrapErr(await socketAppTransport({ root })({ request: { kind: "list" }, timeoutMs: 5000 }));
    expect(failed).toEqual({ kind: "malformed", message: "the desktop app closed the connection without answering" });
  });

  it("gives up on a control plane that holds the request past its timeout", async () => {
    await serve({ behaviour: { kind: "hold" } });
    const failed = unwrapErr(await socketAppTransport({ root })({ request: { kind: "list" }, timeoutMs: 50 }));
    expect(failed).toEqual({
      causeCode: "TIMEOUT",
      kind: "unreachable",
      message: "the desktop app did not answer list within 0.05s",
    });
  });

  it("refuses an answer line past the protocol's limit", async () => {
    await serve({ behaviour: { kind: "flood" } });
    const failed = unwrapErr(await socketAppTransport({ root })({ request: { kind: "list" }, timeoutMs: 5000 }));
    expect(failed).toEqual({
      kind: "malformed",
      message: "the desktop app answered a line past the protocol's limit",
    });
  });
});

describe("the protocol-mismatch refusal", () => {
  it("tells the reader in words to rebuild the desktop app, with no version number in it", () => {
    expect(APP_PROTOCOL_MISMATCH_MESSAGE).toBe(
      "the Slopweaver desktop app speaks a different session protocol from this checkout, so the desktop app must be " +
        "rebuilt: run `slopweaver desktop install` from this checkout, then try again",
    );
    expect(/\d/u.test(APP_PROTOCOL_MISMATCH_MESSAGE)).toBe(false);
  });
});

describe("holdsOtherProtocolSocket", () => {
  it("sees another version's socket, and neither this version's own nor an unrelated file", () => {
    const socketName = "session-harness-v3.sock";
    const directories = [
      ["session-harness-v2.sock"],
      ["session-harness-v4.sock", "session-harness-v3.sock"],
      ["session-harness-v3.sock"],
      ["session-harness-v2.sock.bak", "notes.txt"],
      [],
    ];
    expect(directories.map((names) => holdsOtherProtocolSocket({ names, socketName }))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});
