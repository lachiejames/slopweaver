/**
 * The retired `live/` area is READ ONLY by one-time imports. Every durable record that lived under `$home/live` is a
 * store row now, and its retired file is read once, by the `*HomeImport.ts` module of the register that replaced it
 * (`src/stateHome/live.ts`'s header). A second reader would be a second authority — a file that can disagree with the
 * row and win — so this holds every other `src/` module off the area.
 *
 * The criterion is syntactic and it is the WHOLE rule: a non-test `src/` file reads the area when it takes `.live` (or
 * destructures `live`) off a `stateHomePaths(...)` call, or off a variable initialised from one. Such a file must be
 * named `*HomeImport.ts`. A file list would rot the day a domain moved; the name is what the import seams already share.
 *
 * Its blind spot, stated: a `StateHomePaths` handed in as a PARAMETER and read as `paths.live` is not traced, since the
 * parameter carries no initialiser to follow. Measured on the tree this landed in, no module did that — only comments
 * match `git grep -nE '\.live\.[a-zA-Z]+\.' -- 'src/*.ts' ':!src/__tests__' ':!*HomeImport.ts' ':!src/stateHome*'`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { forEachChild, type NodeVisitor, ts, withSourceFile } from "#lib/tsSyntax.js";

// This test lives under `src/__tests__/unit/stateHome/`; the repository root is four levels up.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** Every non-test `.ts` under `src/`, test support and the contract tree that DEFINES the area left out. */
function sourceFiles({ dir }: { dir: string }): readonly string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(repoRoot, full);
    if (entry.isDirectory()) {
      if (rel !== "src/__tests__" && rel !== "src/stateHome") {
        out.push(...sourceFiles({ dir: full }));
      }
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && rel !== "src/stateHome.ts") {
      out.push(full);
    }
  }
  return out;
}

/** Whether a node is a call of the identifier `stateHomePaths`. */
function isStateHomeCall({ node }: { node: ts.Node }): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "stateHomePaths";
}

/**
 * Whether a source could read the area at all, by its text alone: every shape {@link readsRetiredLive} catches calls
 * `stateHomePaths` in the same file and names the identifier `live`, so a file lacking either is skipped without a
 * parse. An identifier written with a Unicode escape (`stateHomePaths`) is the one way the parser's name differs
 * from the raw text, so any file holding `\u` is parsed whatever it spells. The parse is the cost — one round-trip to
 * the native compiler server per file — and skipping it for every file that cannot match is what keeps the
 * whole-tree scan far under its timeout (it once took 8.5s locally and timed out at 20s on a loaded CI shard:
 * `yarn vitest run --config config/vitest/unit.ts <this file>`).
 *
 * @param text the source
 * @returns false only when the source cannot hold a reader
 */
function mayReadRetiredLive({ text }: { text: string }): boolean {
  return text.includes("\\u") || (text.includes("stateHomePaths") && /\blive\b/u.test(text));
}

/**
 * Whether one source reads the retired `live` area off the state-home contract.
 *
 * @param fileName the path, for the parser's script kind
 * @param text the source
 * @returns true when it takes `.live` or `{ live }` off `stateHomePaths(...)` or a variable initialised from one
 */
function readsRetiredLive({ fileName, text }: { fileName: string; text: string }): boolean {
  const bound = new Set<string>();
  let reads = false;
  const fromContract = ({ node }: { node: ts.Node }): boolean =>
    isStateHomeCall({ node }) || (ts.isIdentifier(node) && bound.has(node.text));
  const visit: NodeVisitor = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isStateHomeCall({ node: node.initializer })
    ) {
      if (ts.isIdentifier(node.name)) {
        bound.add(node.name.text);
      }
      if (
        ts.isObjectBindingPattern(node.name) &&
        node.name.elements.some((element) => {
          const isLive = ({ key }: { key: ts.Node | undefined }): boolean =>
            key !== undefined && ts.isIdentifier(key) && key.text === "live";
          return element.propertyName === undefined
            ? isLive({ key: element.name })
            : isLive({ key: element.propertyName });
        })
      ) {
        reads = true;
      }
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "live" && fromContract({ node: node.expression })) {
      reads = true;
    }
    forEachChild({ node, visit });
    return undefined;
  };
  withSourceFile({ fileName, scriptKind: ts.ScriptKind.TS, text, use: (tree) => visit(tree) });
  return reads;
}

describe("readsRetiredLive", () => {
  it("catches each shape a reader takes, and passes a module that reads another area", () => {
    const shapes = [
      "const p = stateHomePaths({ home }).live.slack.asksJsonl;",
      "const paths = stateHomePaths({ home });\nconst p = paths.live.recipe.repairsJsonl;",
      "const { live } = stateHomePaths({ home });",
      "const { live: retired } = stateHomePaths({ home });",
      "const p = stateHomePaths({ home }).ledgers;",
    ];
    expect(shapes.map((text) => readsRetiredLive({ fileName: "x.ts", text }))).toEqual([true, true, true, true, false]);
  });

  it("is never skipped by the text pre-filter for a shape it catches", () => {
    const caught = [
      "const p = stateHomePaths({ home }).live.slack.asksJsonl;",
      "const paths = stateHomePaths({ home });\nconst p = paths.live.recipe.repairsJsonl;",
      "const { live } = stateHomePaths({ home });",
      "const { live: retired } = stateHomePaths({ home });",
      "const p = stateHome\\u0050aths({ home }).\\u006cive;",
    ];
    expect(caught.map((text) => readsRetiredLive({ fileName: "x.ts", text }))).toEqual([true, true, true, true, true]);
    expect(caught.map((text) => mayReadRetiredLive({ text }))).toEqual([true, true, true, true, true]);
    expect(
      [
        "const p = stateHomePaths({ home }).ledgers;",
        "const p = paths.live.recipe;",
        "const p = stateHomePaths({ home }).liveness;",
      ].map((text) => mayReadRetiredLive({ text })),
    ).toEqual([false, false, false]);
  });
});

describe("the retired live/ area", () => {
  it("is read only by `*HomeImport.ts` modules", () => {
    const files = sourceFiles({ dir: join(repoRoot, "src") });
    expect(files.length).toBeGreaterThan(0);
    const readers = files
      .filter((path) => {
        const text = readFileSync(path, "utf8");
        return mayReadRetiredLive({ text }) && readsRetiredLive({ fileName: path, text });
      })
      .map((path) => relative(repoRoot, path));
    // The witness that the scan finds real readers at all, so the empty list below is not a criterion matching nothing.
    expect(readers.filter((path) => path.endsWith("HomeImport.ts")).length).toBeGreaterThan(0);
    expect(readers.filter((path) => !path.endsWith("HomeImport.ts"))).toEqual([]);
  });
});
