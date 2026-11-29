/**
 * A MEASUREMENT, not a check: one stdout line per console API request a page made, so the lane's own log shows where
 * a slow page's time goes. It asserts nothing and changes nothing a spec asserts.
 *
 * Why it exists: Fleet's two specs took 42.1s, 44.6s and 42.4s on CI (run 46240353264, job 141275538975) while every
 * other console spec drew in under ten. Fleet's opening fires 13 live reads, each its own `slopweaver` child
 * (`site/lib/spawnVerb.ts`), and its opening syncs (`site/components/live/useFleetOpeningRefresh.ts`), through a
 * browser that holds six connections to one HTTP/1.1 origin. Which of those the time goes to is what these lines
 * split: `before-send` is the wait from the request being issued to it being sent, a connection slot included;
 * `server` is from sent to the first response byte, the route and its child; `total` is issued to the last byte.
 *
 * Read it with `slopweaver github run-log <run-id> --repo <owner/name> --job desktop-e2e --from "[request-timing]"`.
 * Every figure is Chromium's own `request.timing()`, in milliseconds; `-1` is a phase the browser did not report.
 */
import type { Page, Request } from "@playwright/test";

/** The console API requests measured: the live reads and the opening syncs. */
const MEASURED_PATH = /^\/api\/(live|sync)\//;

/** The tag every line opens with, which the run-log read anchors on. */
const TAG = "[request-timing]";

/** What one test's recorder offers: a step mark, and the report written once the test is done. */
interface RequestTimings {
  readonly mark: (input: { step: string }) => void;
  readonly report: (input: { label: string }) => Promise<void>;
}

/**
 * A whole number of milliseconds, as the lines print it.
 *
 * @param value a duration Chromium reported, or -1 for none
 * @returns the rounded figure, text
 */
function msOf({ value }: { value: number }): string {
  return String(Math.round(value));
}

/**
 * The outcome a finished request is printed with: its HTTP status, and for a sync the child's own `tookMs` and
 * whether it recorded a reading, read off the route's body.
 *
 * @param request the finished request
 * @returns the outcome words
 */
async function finishedOutcomeOf({ request }: { request: Request }): Promise<string> {
  const response = await request.response();
  if (response === null) {
    return "no response";
  }
  const status = `status ${String(response.status())}`;
  if (!new URL(request.url()).pathname.startsWith("/api/sync/")) {
    return status;
  }
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("tookMs" in body) || !("ok" in body)) {
    return `${status} sync body without tookMs`;
  }
  return `${status} sync ok ${String(body.ok)} child ${String(body.tookMs)}`;
}

/** One request's printed line, keyed by when it was issued so the report reads as a waterfall. */
interface TimingLine {
  readonly issuedMs: number;
  readonly text: string;
}

/** What one recorder holds while its test runs. */
interface Recording {
  readonly openedAtMs: number;
  readonly issued: Set<Request>;
  readonly lines: TimingLine[];
  readonly steps: string[];
  readonly pending: Promise<void>[];
}

/**
 * The path a request asked for.
 *
 * @param request one request the page made
 * @returns its URL's path
 */
function pathOf({ request }: { request: Request }): string {
  return new URL(request.url()).pathname;
}

/**
 * One request's line: when it was issued, how long before it was sent, the server's wait and the whole.
 *
 * @param request a request that finished or failed
 * @param openedAtMs the instant the recorder started, which `issued` counts from
 * @param outcome the words its line ends with
 * @returns the line, with its issue instant to sort by
 */
function lineOf({
  request,
  openedAtMs,
  outcome,
}: {
  request: Request;
  openedAtMs: number;
  outcome: string;
}): TimingLine {
  const timing = request.timing();
  const issuedMs = timing.startTime - openedAtMs;
  let server = -1;
  if (timing.requestStart >= 0 && timing.responseStart >= 0) {
    server = timing.responseStart - timing.requestStart;
  }
  return {
    issuedMs,
    text:
      `${pathOf({ request })} issued +${msOf({ value: issuedMs })} before-send ${msOf({ value: timing.requestStart })} ` +
      `server ${msOf({ value: server })} total ${msOf({ value: timing.responseEnd })} ${outcome}`,
  };
}

/**
 * A finished request's outcome words, or why its body could not be read.
 *
 * @param request the finished request
 * @returns the outcome words, never a rejection
 */
async function settledOutcomeOf({ request }: { request: Request }): Promise<string> {
  try {
    return await finishedOutcomeOf({ request });
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);
    return `body unread: ${why}`;
  }
}

/**
 * Whether a request is one the recorder still holds as open, taking it off that set when it is.
 *
 * @param recording the recorder's state
 * @param request the request that just finished or failed
 * @returns whether it was measured and open
 */
function closedOpen({ recording, request }: { recording: Recording; request: Request }): boolean {
  return recording.issued.delete(request);
}

/**
 * The report's lines: a header, every request in the order it was issued, any still open, then each step mark.
 *
 * @param recording the recorder's state once every pending outcome settled
 * @param label which spec the lines belong to
 * @returns the lines, each opening with the tag
 */
function reportLinesOf({ recording, label }: { recording: Recording; label: string }): readonly string[] {
  const header = `${TAG} ${label}: ${String(recording.lines.length)} finished or failed, ${String(recording.issued.size)} still open`;
  const ordered = recording.lines
    .toSorted((a, b) => a.issuedMs - b.issuedMs)
    .map((line) => `${TAG} ${label} ${line.text}`);
  const open = [...recording.issued].map(
    (request) => `${TAG} ${label} ${pathOf({ request })} still open at the report`,
  );
  const steps = recording.steps.map((step) => `${TAG} ${label} step ${step}`);
  return [header, ...ordered, ...open, ...steps];
}

/**
 * Wait for every pending outcome, those a request finishing during the wait adds included, so no finished request
 * has left the open set without reaching the lines.
 *
 * @param pending the outcomes still being read, which a finishing request appends to
 */
async function untilSettled({ pending }: { pending: readonly Promise<void>[] }): Promise<void> {
  let awaited = 0;
  while (awaited < pending.length) {
    const batch = pending.slice(awaited);
    awaited = pending.length;
    await Promise.all(batch);
  }
}

/**
 * Start recording every console API request the page makes from now on, with the instant each was issued counted
 * from this call.
 *
 * @param page the test's page, before its first navigation
 * @returns the recorder: mark a step as it passes, then report once, in a `finally`, so a timed-out test reports too
 */
export function recordRequestTimings({ page }: { page: Page }): RequestTimings {
  const recording: Recording = { issued: new Set(), lines: [], openedAtMs: Date.now(), pending: [], steps: [] };
  const { openedAtMs } = recording;
  page.on("request", (request) => {
    if (MEASURED_PATH.test(pathOf({ request }))) {
      recording.issued.add(request);
    }
  });
  page.on("requestfinished", (request) => {
    if (closedOpen({ recording, request })) {
      recording.pending.push(
        settledOutcomeOf({ request }).then((outcome) => {
          recording.lines.push(lineOf({ openedAtMs, outcome, request }));
          return undefined;
        }),
      );
    }
  });
  page.on("requestfailed", (request) => {
    if (closedOpen({ recording, request })) {
      const failure = request.failure();
      let why = "no reason";
      if (failure !== null) {
        why = failure.errorText;
      }
      recording.lines.push(lineOf({ openedAtMs, outcome: `failed: ${why}`, request }));
    }
  });
  return {
    mark: ({ step }) => {
      recording.steps.push(`${step} at +${msOf({ value: Date.now() - openedAtMs })}`);
    },
    report: async ({ label }) => {
      await untilSettled({ pending: recording.pending });
      process.stdout.write(`${reportLinesOf({ label, recording }).join("\n")}\n`);
    },
  };
}
