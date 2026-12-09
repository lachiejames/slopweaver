/**
 * The store-backed Codex pass register (`src/codex/passStorePort.ts`) over its in-memory seams: what a publish
 * stores, what a read and a scan answer, and that a row imported before the exact-byte columns refuses rather than
 * reading as no pass.
 */
import { describe, expect, it } from "vitest";

import { renderCodexArtifact } from "../../../codex/artifact.js";
import { CODEX_PASS_IMPORT_COMMAND } from "../../../codex/passStoreErrors.js";
import { passRecordText, publishedRowOf } from "../../../codex/passStorePort.js";
import type { CodexArtifactRecord } from "../../../codex/types.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import {
  CODEX_PASS_FIXTURE_OUTAGE,
  memoryCodexPassPort,
  memoryCodexPassStore,
  unavailableCodexPassPort,
} from "../../codexPassFixture.js";

const HOME = "/fixture-home";

/** A finished review pass, its summary carrying whatever text the case needs. */
function reviewRecord({ artifactId, summary }: { artifactId: string; summary: string }): CodexArtifactRecord {
  return {
    artifactId,
    attempts: [],
    bound: { conclusionWindowMs: 36_000, totalMs: 240_000, warnAfterMs: 204_000 },
    createdAtIso: "2026-01-01T00:00:00.000Z",
    observedElapsedMs: 1200,
    outcome: {
      answer: { counterexample: "", evidence: "hunk 2", propertyId: "r1-01", summary, verdict: "CLEAN" },
      kind: "answered",
      rawFinalResponse: '{"verdict":"CLEAN"}',
    },
    repoRoot: "/repo",
    requestedApprovalPolicy: "never",
    requestedModel: "gpt-5.6-sol",
    requestedNetworkAccess: true,
    requestedReasoningEffort: "xhigh",
    requestedSandboxMode: "workspace-write",
    requestedWebSearch: true,
    requestedWritableRoots: ["/scratch/pass-1"],
    schemaVersion: 1,
    scope: {
      baseRef: "origin/main",
      baseSha: "base123",
      diffBytes: 4096,
      diffSha256: "diffsha",
      headSha: "head456",
      mode: "review",
      pass: "r1",
      property: { id: "r1-01", statement: "no migration is destructive" },
    },
  };
}

const NUL = String.fromCodePoint(0);

describe("the store-backed Codex pass register", () => {
  it("reads back the record and the artifact a publish stored", async () => {
    const port = memoryCodexPassPort();
    const record = reviewRecord({ artifactId: "pass-1", summary: "it holds" });
    const published = unwrap(await port.publish({ home: HOME, record }));
    expect(published.artifactText).toBe(renderCodexArtifact({ record }));
    expect(unwrap(await port.read({ artifactId: "pass-1", home: HOME }))).toEqual(record);
    expect(unwrap(await port.readArtifact({ artifactId: "pass-1", home: HOME }))).toBe(renderCodexArtifact({ record }));
  });

  it("refuses a second publish of the same id and keeps the first", async () => {
    const port = memoryCodexPassPort();
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-1", summary: "first" }) }));
    const second = await port.publish({
      home: HOME,
      record: reviewRecord({ artifactId: "pass-1", summary: "second" }),
    });
    expect(second.isErr()).toBe(true);
    expect(unwrapErr(second).code).toBe("CODEX_PASS_ID_TAKEN");
    const kept = unwrap(await port.read({ artifactId: "pass-1", home: HOME }));
    expect(kept?.outcome).toEqual(reviewRecord({ artifactId: "pass-1", summary: "first" }).outcome);
  });

  it("keeps a NUL in the exact bytes while the searchable copy holds U+FFFD", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    const record = reviewRecord({ artifactId: "pass-nul", summary: `a${NUL}b` });
    unwrap(await port.publish({ home: HOME, record }));
    expect(unwrap(await port.read({ artifactId: "pass-nul", home: HOME }))).toEqual(record);
    expect(Buffer.from(store.rows.get("pass-nul")!.recordBytes!).toString("utf8")).toBe(passRecordText({ record }));
    const projected = unwrap(publishedRowOf({ record })).row.record;
    expect(JSON.stringify(projected)).toContain("a�b");
  });

  it("scans every stored pass in id order", async () => {
    const port = memoryCodexPassPort();
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-b", summary: "b" }) }));
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-a", summary: "a" }) }));
    const scan = unwrap(await port.scan({ home: HOME }));
    expect(scan.records.map((record) => record.artifactId)).toEqual(["pass-a", "pass-b"]);
    expect(scan.unreadable).toBe(0);
  });

  it("refuses the whole scan while a row still awaits the legacy import, naming the import", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-a", summary: "a" }) }));
    store.rows.set("pass-legacy", {
      artifactBytes: null,
      id: "pass-legacy",
      recordBytes: null,
      unprojectable: false,
    });
    const scan = await port.scan({ home: HOME });
    expect(scan.isErr()).toBe(true);
    expect(unwrapErr(scan).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
    expect(unwrapErr(scan).message).toContain(CODEX_PASS_IMPORT_COMMAND);
    const read = await port.read({ artifactId: "pass-legacy", home: HOME });
    expect(unwrapErr(read).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
  });

  it("skips a byte-less row the import retired as source-gone, and refuses a read of it naming no command", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-a", summary: "a" }) }));
    store.rows.set("pass-gone", {
      artifactBytes: null,
      id: "pass-gone",
      recordBytes: null,
      sourceGone: true,
      unprojectable: false,
    });

    const scan = unwrap(await port.scan({ home: HOME }));
    expect([scan.records.map((record) => record.artifactId), scan.unreadable]).toEqual([["pass-a"], 0]);
    const read = unwrapErr(await port.read({ artifactId: "pass-gone", home: HOME }));
    expect([read.code, read.message.includes(CODEX_PASS_IMPORT_COMMAND)]).toEqual(["CODEX_PASS_SOURCE_GONE", false]);
    expect(unwrapErr(await port.readArtifact({ artifactId: "pass-gone", home: HOME })).code).toBe(
      "CODEX_PASS_SOURCE_GONE",
    );
  });

  it("still refuses on a byte-less row the import has not judged, beside a retired one", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    store.rows.set("pass-gone", {
      artifactBytes: null,
      id: "pass-gone",
      recordBytes: null,
      sourceGone: true,
      unprojectable: false,
    });
    store.rows.set("pass-owed", { artifactBytes: null, id: "pass-owed", recordBytes: null, unprojectable: false });

    const scan = await port.scan({ home: HOME });
    expect(unwrapErr(scan).code).toBe("CODEX_PASS_IMPORT_REQUIRED");
    expect(unwrapErr(scan).message).toContain("pass-owed");
  });

  it("counts a record whose bytes are not UTF-8 as unreadable rather than dropping it", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    store.rows.set("pass-bad", {
      artifactBytes: new TextEncoder().encode("# published\n"),
      id: "pass-bad",
      recordBytes: Uint8Array.from([0xff, 0xfe]),
      unprojectable: false,
    });
    const scan = unwrap(await port.scan({ home: HOME }));
    expect(scan.records).toEqual([]);
    expect(scan.unreadable).toBe(1);
  });

  it("never scans a record whose artifact was never published, so it cannot stand as a witness", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-a", summary: "a" }) }));
    const half = reviewRecord({ artifactId: "pass-half", summary: "half" });
    store.rows.set("pass-half", {
      artifactBytes: null,
      id: "pass-half",
      recordBytes: new TextEncoder().encode(passRecordText({ record: half })),
      unprojectable: false,
    });
    const scan = unwrap(await port.scan({ home: HOME }));
    expect([scan.records.map((record) => record.artifactId), scan.unreadable]).toEqual([["pass-a"], 0]);
  });

  it("counts an unreadable sentinel as unreadable even over well-formed bytes, and refuses a read of it", async () => {
    const store = memoryCodexPassStore();
    const port = memoryCodexPassPort({ store });
    unwrap(await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-a", summary: "a" }) }));
    const wellFormed = reviewRecord({ artifactId: "pass-sentinel", summary: "would decode" });
    store.rows.set("pass-sentinel", {
      artifactBytes: new TextEncoder().encode("# published\n"),
      id: "pass-sentinel",
      recordBytes: new TextEncoder().encode(passRecordText({ record: wellFormed })),
      unprojectable: true,
    });
    const scan = unwrap(await port.scan({ home: HOME }));
    expect([scan.records.map((record) => record.artifactId), scan.unreadable]).toEqual([["pass-a"], 1]);
    expect(unwrapErr(await port.read({ artifactId: "pass-sentinel", home: HOME })).code).toBe(
      "CODEX_PASS_RECORD_UNREADABLE",
    );
    expect(unwrapErr(await port.readArtifact({ artifactId: "pass-sentinel", home: HOME })).code).toBe(
      "CODEX_PASS_RECORD_UNREADABLE",
    );
  });

  it("answers undefined for an id no row carries", async () => {
    const port = memoryCodexPassPort();
    expect(unwrap(await port.read({ artifactId: "pass-none", home: HOME }))).toBe(undefined);
    expect(unwrap(await port.readArtifact({ artifactId: "pass-none", home: HOME }))).toBe(undefined);
  });

  it("refuses every operation with the outage when the store cannot be opened", async () => {
    const port = unavailableCodexPassPort();
    const scan = await port.scan({ home: HOME });
    expect(unwrapErr(scan)).toEqual(CODEX_PASS_FIXTURE_OUTAGE);
    const publish = await port.publish({ home: HOME, record: reviewRecord({ artifactId: "pass-1", summary: "x" }) });
    expect(unwrapErr(publish).code).toBe("CODEX_PASS_STORE_UNAVAILABLE");
  });
});
