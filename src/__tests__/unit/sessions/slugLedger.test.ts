/**
 * `slugLedgerEvents`: a ledger line that will not read refuses a decision unless a whole key proves it another session's.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import { sessionEventLine } from "../../../sessions/session.js";
import { slugLedgerEvents } from "../../../sessions/slugLedger.js";

const QUESTION = "whether a-doc has an app session to continue";

/** A `spawned` row for `a-doc`, torn before its closing brace as a crashed append leaves it. */
const TORN_A_DOC =
  '{"schemaVersion":1,"kind":"spawned","slug":"a-doc","sessionKey":"a-doc","harness":"app","sessionId":"id-1"';

const READABLE_OTHER = sessionEventLine({
  event: {
    branch: "b-doc",
    cwd: "/tmp/wt-2",
    harness: "app",
    kind: "spawned",
    sessionId: "id-2",
    sessionKey: "b-doc",
    slug: "b-doc",
    surfaceRef: "surface:2",
    tsIso: "2026-11-10T01:00:00.000Z",
    workspaceRef: "app:2",
  },
});

describe("slugLedgerEvents", () => {
  it("reads a ledger not yet written as no events", () => {
    expect(unwrap(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text: "" }))).toEqual([]);
  });

  it("refuses when a line that will not read carries the slug, naming the line", () => {
    const text = `${READABLE_OTHER}\n${TORN_A_DOC}\n`;
    expect(unwrapErr(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text }))).toEqual([
      "session ledger line 2 will not read and may be a-doc's, so whether a-doc has an app session to continue is " +
        "unknown — repair or remove that line of sessions/sessions.jsonl under the state home",
    ]);
  });

  it("refuses a line torn before any run field, which could be any run's, the slug's included", () => {
    const text = `${READABLE_OTHER}\n{"branch":"a-doc","cwd":"/tmp/wt"\n`;
    expect(unwrapErr(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text }))[0]).toContain(
      "session ledger line 2 will not read and may be a-doc's",
    );
  });

  it("refuses a line torn through its slug value, which names no run in full", () => {
    const text = '{"schemaVersion":1,"kind":"spawned","sessionKey":"a-d\n';
    expect(unwrapErr(slugLedgerEvents({ question: QUESTION, slug: "b-doc", text }))[0]).toContain(
      "session ledger line 1 will not read and may be b-doc's",
    );
  });

  it("skips a torn line for another slug and returns every readable event", () => {
    const text = `${TORN_A_DOC}\n${READABLE_OTHER}\n`;
    const events = unwrap(slugLedgerEvents({ question: "whether b-doc has one", slug: "b-doc", text }));
    expect(events.map((event) => ("sessionKey" in event ? event.sessionKey : ""))).toEqual(["b-doc"]);
  });

  it("matches the key exactly, so a torn line keyed by a longer slug sharing its prefix does not refuse", () => {
    const torn = '{"schemaVersion":1,"kind":"spawned","sessionKey":"a-doc-two","slug":"a-doc-two","harness":"app"';
    expect(unwrap(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text: `${torn}\n` }))).toEqual([]);
  });

  it("skips a torn line keyed by another session even when it names this slug, since only a slug-keyed row decides", () => {
    const torn = '{"schemaVersion":1,"kind":"spawned","sessionKey":"loop-key","slug":"a-doc"';
    expect(unwrap(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text: `${torn}\n` }))).toEqual([]);
  });

  it("refuses a torn line naming another slug but no whole key, since a whole slug proves nothing about the key", () => {
    const torn = '{"schemaVersion":1,"kind":"spawned","slug":"b-doc","harness":"app"';
    expect(unwrapErr(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text: `${torn}\n` }))[0]).toContain(
      "session ledger line 1 will not read and may be a-doc's",
    );
  });

  it("refuses, never throws, over a key whose escape will not parse", () => {
    const torn = String.raw`{"schemaVersion":1,"kind":"noted","sessionKey":"b\q-doc"`;
    expect(unwrapErr(slugLedgerEvents({ question: QUESTION, slug: "a-doc", text: `${torn}\n` }))[0]).toContain(
      "session ledger line 1 will not read and may be a-doc's",
    );
  });
});
