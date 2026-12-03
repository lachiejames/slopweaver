/**
 * The workflow-run TRANSPORT behind `slopweaver github rerun` and `github lap --train`
 * (`src/corpus/github/workflowRuns.ts`), measured at the wire against a local server over the real global `fetch`.
 *
 * The unit tests drive the verbs over plain fakes, so they cannot see what this file pins: which method, path and
 * body each seam sends, how a run or job payload is narrowed, that a list reports a truncated page, and that the
 * re-run, the dispatch and the cancel are each sent exactly once against a server that fails them.
 *
 * Local sockets only. Nothing here reaches GitHub, so it needs no token, no cassette and no cleanup.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelWorkflowRunVia,
  dispatchWorkflowVia,
  rerunFailedJobsVia,
  runsForHeadVia,
  workflowRunJobsVia,
  workflowRunVia,
} from "../../corpus/github/workflowRuns.js";
import { makeGithubWriteCtx } from "../../corpus/github/writeCtx.js";
import { formatIngestError } from "../../lib/ingestError.js";
import { unwrap, unwrapErr } from "../../lib/result.js";
import { NO_TERMS_GITHUB_PRIVACY } from "../githubWritePrivacyFixture.js";
import { activePolly } from "../setup-polly.js";

const HEAD = "c".repeat(40);

/** One request the server saw. */
interface Seen {
  readonly method: string;
  readonly path: string;
}

/** A canned answer, keyed by `METHOD path`. */
interface Answer {
  readonly status: number;
  readonly body: unknown;
}

let server: Server;
let baseUrl = "";
let seen: Seen[] = [];
let rawPaths: string[] = [];
let bodies: string[] = [];
let routes = new Map<string, Answer>();
// The rate scope is derived from the token, and the write class is paced per scope, so a token per test keeps
// one test's write from waiting out the previous test's interval.
let token = "";
let tokenSerial = 0;

function handle(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const path = req.url!.split("?")[0]!;
    rawPaths.push(req.url!);
    bodies.push(Buffer.concat(chunks).toString("utf8"));
    seen.push({ method: req.method!, path });
    const answer = routes.get(`${req.method!} ${path}`);
    if (answer === undefined) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Not Found" }));
      return;
    }
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body));
  });
}

beforeAll(async () => {
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  baseUrl = `http://127.0.0.1:${String(port)}`;
});

/** Let ONLY the local server through Polly; every other host stays intercepted. */
beforeEach(() => {
  activePolly()?.server.any(`${baseUrl}/*`).passthrough();
  seen = [];
  rawPaths = [];
  bodies = [];
  routes = new Map();
  tokenSerial += 1;
  token = `local-token-${String(tokenSerial)}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A run payload as GitHub sends it, with `over` replacing any field. */
function rawRun(over: Record<string, unknown>): Record<string, unknown> {
  return {
    conclusion: "failure",
    event: "pull_request",
    head_sha: HEAD,
    html_url: "https://github.com/o/r/actions/runs/7",
    id: 7,
    name: "ci",
    run_attempt: 1,
    status: "completed",
    workflow_id: 42,
    ...over,
  };
}

describe("run reads", () => {
  it("reads one run, narrowed, with its attempt", async () => {
    routes.set("GET /repos/o/r/actions/runs/7", { body: rawRun({ run_attempt: 2 }), status: 200 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    expect(unwrap(await workflowRunVia({ ctx, input: { owner: "o", repo: "r", runId: 7 } }))).toEqual({
      conclusion: "failure",
      event: "pull_request",
      headSha: HEAD,
      htmlUrl: "https://github.com/o/r/actions/runs/7",
      id: 7,
      name: "ci",
      runAttempt: 2,
      status: "completed",
      workflowId: 42,
    });
  });

  it("names a nameless run by its id", async () => {
    routes.set("GET /repos/o/r/actions/runs/7", { body: rawRun({ name: null }), status: 200 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    expect(unwrap(await workflowRunVia({ ctx, input: { owner: "o", repo: "r", runId: 7 } })).name).toBe("run 7");
  });

  it("lists a commit's runs in one page, and reports the page complete", async () => {
    routes.set("GET /repos/o/r/actions/runs", {
      body: { total_count: 2, workflow_runs: [rawRun({ id: 7 }), rawRun({ conclusion: "success", id: 8 })] },
      status: 200,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    const listed = unwrap(await runsForHeadVia({ ctx, input: { headSha: HEAD, owner: "o", repo: "r" } }));

    expect(listed.runs.map((run) => [run.id, run.conclusion])).toEqual([
      [7, "failure"],
      [8, "success"],
    ]);
    expect(listed.truncated).toBe(false);
    expect(rawPaths).toEqual([`/repos/o/r/actions/runs?head_sha=${HEAD}&per_page=100`]);
  });

  it("reports a list GitHub counts longer than the page it sent as truncated", async () => {
    routes.set("GET /repos/o/r/actions/runs", { body: { total_count: 101, workflow_runs: [rawRun({})] }, status: 200 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    expect(unwrap(await runsForHeadVia({ ctx, input: { headSha: HEAD, owner: "o", repo: "r" } })).truncated).toBe(true);
  });
});

describe("a run's jobs", () => {
  it("lists the named attempt's jobs in one page, narrowed, and reports the page complete", async () => {
    routes.set("GET /repos/o/r/actions/runs/7/attempts/1/jobs", {
      body: {
        jobs: [
          { conclusion: "success", id: 1, name: "build", status: "completed" },
          { conclusion: null, id: 2, name: "integration", status: "in_progress" },
        ],
        total_count: 2,
      },
      status: 200,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    expect(unwrap(await workflowRunJobsVia({ ctx, input: { attempt: 1, owner: "o", repo: "r", runId: 7 } }))).toEqual({
      jobs: [
        { conclusion: "success", name: "build", status: "completed" },
        { conclusion: null, name: "integration", status: "in_progress" },
      ],
      truncated: false,
    });
    expect(rawPaths).toEqual(["/repos/o/r/actions/runs/7/attempts/1/jobs?per_page=100"]);
  });

  it("reports a job list GitHub counts longer than the page it sent as truncated", async () => {
    routes.set("GET /repos/o/r/actions/runs/7/attempts/1/jobs", {
      body: { jobs: [{ conclusion: "success", id: 1, name: "build", status: "completed" }], total_count: 101 },
      status: 200,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    expect(
      unwrap(await workflowRunJobsVia({ ctx, input: { attempt: 1, owner: "o", repo: "r", runId: 7 } })).truncated,
    ).toBe(true);
  });
});

describe("the dispatch write", () => {
  const DISPATCH = "POST /repos/o/r/actions/workflows/ci.yml/dispatches";
  const INPUT = { inputs: { base_sha: HEAD }, owner: "o", ref: "train/abc", repo: "r", workflow: "ci.yml" };

  it("asks for the run's details once and names the run GitHub created", async () => {
    routes.set(DISPATCH, {
      body: {
        html_url: "https://github.com/o/r/actions/runs/9",
        run_url: "https://api.github.com/repos/o/r/actions/runs/9",
        workflow_run_id: 9,
      },
      status: 200,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    expect(unwrap(await dispatchWorkflowVia({ ctx, input: INPUT }))).toEqual({
      htmlUrl: "https://github.com/o/r/actions/runs/9",
      runId: 9,
    });
    expect(seen).toEqual([{ method: "POST", path: "/repos/o/r/actions/workflows/ci.yml/dispatches" }]);
    expect(bodies.map((body): unknown => JSON.parse(body))).toEqual([
      { inputs: { base_sha: HEAD }, ref: "train/abc", return_run_details: true },
    ]);
  });

  it("refuses a 204 that names no run, sent once, since a run may have started that nothing names", async () => {
    routes.set(DISPATCH, { body: {}, status: 204 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    const error = unwrapErr(await dispatchWorkflowVia({ ctx, input: INPUT }));

    expect(formatIngestError({ error })).toContain("not 200 naming the run it created");
    expect(seen).toHaveLength(1);
  });

  it("refuses a 200 whose answer drifted from the run's shape, naming the field and sending once", async () => {
    routes.set(DISPATCH, {
      body: {
        html_url: "https://github.com/o/r/actions/runs/9",
        run_url: "https://api.github.com/repos/o/r/actions/runs/9",
      },
      status: 200,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    const error = unwrapErr(await dispatchWorkflowVia({ ctx, input: INPUT }));

    expect(formatIngestError({ error })).toContain("workflow_run_id");
    expect(formatIngestError({ error })).toContain("a run may have started, and nothing names it");
    expect(seen).toHaveLength(1);
  });

  it("surfaces a failed dispatch and never sends it twice", async () => {
    routes.set(DISPATCH, { body: { message: "Internal Server Error" }, status: 500 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    const error = unwrapErr(await dispatchWorkflowVia({ ctx, input: INPUT }));

    expect(formatIngestError({ error })).toContain("500");
    expect(seen).toHaveLength(1);
  });
});

describe("the cancel write", () => {
  it("posts to the run's cancel endpoint once, taking GitHub's 202 as accepted", async () => {
    routes.set("POST /repos/o/r/actions/runs/7/cancel", { body: {}, status: 202 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    unwrap(await cancelWorkflowRunVia({ ctx, input: { owner: "o", repo: "r", runId: 7 } }));

    expect(seen).toEqual([{ method: "POST", path: "/repos/o/r/actions/runs/7/cancel" }]);
  });

  it("surfaces a refused cancel, such as a run that already completed, and never sends it twice", async () => {
    routes.set("POST /repos/o/r/actions/runs/7/cancel", {
      body: { message: "Cannot cancel a workflow run that is completed." },
      status: 409,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    const error = unwrapErr(await cancelWorkflowRunVia({ ctx, input: { owner: "o", repo: "r", runId: 7 } }));

    expect(formatIngestError({ error })).toContain("409");
    expect(seen).toHaveLength(1);
  });
});

describe("the re-run write", () => {
  it("posts to the failed-jobs endpoint once", async () => {
    routes.set("POST /repos/o/r/actions/runs/7/rerun-failed-jobs", { body: {}, status: 201 });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    unwrap(await rerunFailedJobsVia({ ctx, input: { owner: "o", repo: "r", runId: 7 } }));

    expect(seen).toEqual([{ method: "POST", path: "/repos/o/r/actions/runs/7/rerun-failed-jobs" }]);
  });

  it("surfaces a failed re-run and never sends it twice", async () => {
    routes.set("POST /repos/o/r/actions/runs/7/rerun-failed-jobs", {
      body: { message: "Internal Server Error" },
      status: 500,
    });
    const ctx = makeGithubWriteCtx({ baseUrl, privacy: NO_TERMS_GITHUB_PRIVACY, token });

    const error = unwrapErr(await rerunFailedJobsVia({ ctx, input: { owner: "o", repo: "r", runId: 7 } }));

    expect(formatIngestError({ error })).toContain("500");
    expect(seen).toHaveLength(1);
  });
});
