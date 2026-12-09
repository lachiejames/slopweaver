/*
 * The shared harness for the `turn resume` test files: the dispatched home `dispatchedFixture()` writes, the durable
 * dispatch record `writeRecord()` adds to it, and `runTurnResume()` — the verb's real body over that home's in-memory
 * stores (`turn/dispatch/harness.ts`'s `storesFor`, so a dispatch test and a resume test share one shape). The homes
 * it mints go into that module's `fixtureDirs`, so each test file registers its `removeFixtureDirs` with
 * `afterEach`. It moved here when `resume.test.ts` was split by behaviour.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTurnResumeWith } from "../../../../../../cli/commands/turn/resume.js";
import { unwrap } from "../../../../../../lib/result.js";
import type { StartedChecklist } from "../../../../../../live/ask/checklist.js";
import { appendAskLifecycleEvent, ensureCapturedAskLifecycle } from "../../../../../../live/ask/store.js";
import { buildTurnRoutingBrief } from "../../../../../../live/turn/brief.js";
import type { RespondDecision } from "../../../../../../live/turn/tier.js";
import {
  type DurableTurnMarker,
  readCurrentGenerationTurnMarker,
} from "../../../../../../live/turn/turnMarkerStore.js";
import { fixtureDirs, storesFor } from "../dispatch/harness.js";
import { ASK_IDENTITY, DECISION, DISPATCH_ID, RESUME_CARD, ROUTING_INPUT } from "./fixtures.js";

/**
 * Run `turn resume`'s real body over the in-memory stores of the home its own `--home` names.
 *
 * @param argv the full argv, as the router passes it
 * @returns the exit code
 */
export async function runTurnResume(argv: readonly string[]): Promise<number> {
  const home = argv[argv.indexOf("--home") + 1]!;
  return runTurnResumeWith({ argv, stores: storesFor({ home }) });
}

/**
 * The fixture ask's current-generation durable marker, as the home's store holds it.
 *
 * @param home the throwaway home
 * @returns the marker, or `undefined` when none stands for this generation
 */
export async function currentMarker({ home }: { home: string }): Promise<DurableTurnMarker | undefined> {
  return unwrap(
    await readCurrentGenerationTurnMarker({ askIdentity: ASK_IDENTITY, home, stores: storesFor({ home }) }),
  );
}

/**
 * A fresh temp home with a brief written, and a real `dispatched(fresh-visible-session)` lifecycle entry.
 *
 * @returns the brief path written, and the home it sits in
 */
export async function dispatchedFixture({
  decision = DECISION,
  leaseExpiresAt = "2099-01-01T00:00:00.000Z",
  started = RESUME_CARD,
}: {
  decision?: RespondDecision;
  leaseExpiresAt?: string;
  /** `null` writes a CARD-LESS brief. A destructuring default cannot express that — `undefined` takes it. */
  started?: StartedChecklist | null;
} = {}): Promise<{ readonly briefPath: string; readonly home: string }> {
  // The temp dir is the home, but the brief is this fixture's own scratch file rather than state-home layout,
  // so it is joined onto `dir`.
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-turn-resume-"));
  fixtureDirs.push(dir);
  const briefPath = join(dir, "brief.json");
  writeFileSync(
    briefPath,
    JSON.stringify(
      buildTurnRoutingBrief({
        ...ASK_IDENTITY,
        question: "what are my open PRs?",
        routingInput: ROUTING_INPUT,
        ...(started === null ? {} : { started }),
        surface: "channel",
        unavailableCapabilities: [],
        userId: "U0OWNER",
      }),
    ),
    "utf8",
  );
  const asks = storesFor({ home: dir }).askLedgers.asks;
  unwrap(
    await ensureCapturedAskLifecycle({
      askIdentity: ASK_IDENTITY,
      asks,
      home: dir,
      surface: "channel",
      userId: "U0OWNER",
    }),
  );
  unwrap(
    await appendAskLifecycleEvent({
      asks,
      event: {
        ...ASK_IDENTITY,
        decision,
        kind: "dispatched",
        leaseExpiresAt,
        tier: "fresh-visible-session",
        tsIso: "2026-08-13T00:00:00.000Z",
      },
      home: dir,
    }),
  );
  return { briefPath, home: dir };
}

/** Write the durable dispatch record a real `turn dispatch` would have written for the fixture above. */
export async function writeRecord({
  briefPath,
  decision = DECISION,
  home,
  leaseExpiresAt = "2099-01-01T00:00:00.000Z",
}: {
  briefPath: string;
  decision?: RespondDecision;
  home: string;
  leaseExpiresAt?: string;
}): Promise<void> {
  unwrap(
    await storesFor({ home }).turnRecords.dispatches.write({
      home,
      record: {
        ...ASK_IDENTITY,
        askPermalink: "https://example.slack.com/archives/C1/p1785000000000100",
        briefPath,
        decision,
        dispatchId: DISPATCH_ID,
        execution: ROUTING_INPUT.execution,
        leaseExpiresAt,
        schemaVersion: 4,
        session: {
          endpointHandle: "surface:1",
          endpointId: "id-surface:1",
          handle: "workspace:1",
          harness: "cmux",
          host: "claude-code",
          sessionId: "id-workspace:1",
        },
      },
    }),
  );
}
