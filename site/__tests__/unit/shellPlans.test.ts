/*
 * The Fleet page names the registered plans off the shell's one `plans` subscription and starts no read of its own. A
 * second `useLive` on the slug would not be free — a joining mount reads whenever the channel's answer is absent, kept,
 * or one interval old (`site/lib/liveJoin.ts`) — so the property is WHO subscribes, and the site lane renders no
 * component: this reads the sources with the TypeScript parser. A reading needs `readPlanLimits` to project its answer,
 * so the set of components importing it is the set that can subscribe, whatever the slug is spelled as; it is pinned
 * across the whole of `site/components/`, which a subscription drawn through a child component cannot slip past. The
 * two Settings modal readers keep their own read on purpose: they read when the modal opens and write the register.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";
import { forEachChild, ts, withSourceFile } from "../../../src/lib/tsSyntax.js";

/** The components tree. */
const COMPONENTS = join(import.meta.dirname, "../../components");

/** A source under `site/components/`. */
const source = ({ path }: { path: string }): string => join(COMPONENTS, path);

/**
 * Every `.ts`/`.tsx` source under `site/components/`, as a path relative to it.
 *
 * @returns the paths, sorted
 */
function componentSources(): readonly string[] {
  return readdirSync(COMPONENTS, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => relative(COMPONENTS, join(entry.parentPath, entry.name)))
    .toSorted();
}

/** One `useLive({ ... })` call: the slug it names and the interval it asks, each as its source text. */
interface LiveCall {
  readonly slug: string | undefined;
  readonly everyMs: string | undefined;
}

/** What one file holds that the property turns on. */
interface FileFacts {
  readonly liveCalls: readonly LiveCall[];
  readonly calls: readonly string[];
  readonly imports: readonly string[];
  /** Each JSX element's tag, with the tags of every element nested inside it. */
  readonly nested: ReadonlyMap<string, readonly string[]>;
}

/**
 * A property's initializer text off an object literal.
 *
 * @returns the text, or `undefined` when the literal has no such property
 */
function propertyText({ literal, key }: { literal: ts.ObjectLiteralExpression; key: string }): string | undefined {
  const found = literal.properties.find(
    (property) => ts.isPropertyAssignment(property) && property.name.getText() === key,
  );
  if (found === undefined || !ts.isPropertyAssignment(found)) {
    return undefined;
  }
  const value = found.initializer;
  if (ts.isStringLiteral(value)) {
    return value.text;
  }
  return value.getText();
}

/**
 * Every JSX tag drawn inside an element's children, never the element's own.
 *
 * @returns the tags, in source order
 */
function tagsUnder({ element }: { element: ts.JsxElement }): readonly string[] {
  const tags: string[] = [];
  const walk = (child: ts.Node): void => {
    if (ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) {
      tags.push(child.tagName.getText());
    }
    forEachChild({ node: child, visit: walk });
  };
  for (const child of element.children) {
    walk(child);
  }
  return tags;
}

/**
 * Read one file's live calls, calls, imported module paths and JSX nesting.
 *
 * @returns the facts
 */
function factsOf({ path }: { path: string }): FileFacts {
  const fileName = source({ path });
  return withSourceFile({
    fileName,
    scriptKind: ts.ScriptKind.TSX,
    text: readFileSync(fileName, "utf8"),
    use: (file) => {
      const liveCalls: LiveCall[] = [];
      const calls: string[] = [];
      const imports: string[] = [];
      const nested = new Map<string, string[]>();
      const walk = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          imports.push(node.moduleSpecifier.text);
        }
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText();
          calls.push(callee);
          const [first] = node.arguments;
          if (callee === "useLive" && first !== undefined && ts.isObjectLiteralExpression(first)) {
            liveCalls.push({
              everyMs: propertyText({ key: "everyMs", literal: first }),
              slug: propertyText({ key: "slug", literal: first }),
            });
          }
        }
        if (ts.isJsxElement(node)) {
          const tag = node.openingElement.tagName.getText();
          const before = nested.get(tag);
          const under = tagsUnder({ element: node });
          if (before === undefined) {
            nested.set(tag, [...under]);
          } else {
            before.push(...under);
          }
        }
        forEachChild({ node, visit: walk });
      };
      walk(file);
      return { calls, imports, liveCalls, nested };
    },
  });
}

describe("the shell's one plan register subscription", () => {
  it("is shellPlans.tsx's, on the sidebar's cadence", () => {
    expect(factsOf({ path: "console/shellPlans.tsx" }).liveCalls).toEqual([
      { everyMs: "SIDEBAR_POLL_MS", slug: "plans" },
    ]);
  });

  it("wraps the sidebar and the page, so both readers sit inside it", () => {
    expect(factsOf({ path: "console/Shell.tsx" }).nested.get("ShellPlansProvider")).toEqual(["ConsoleFrame"]);
  });

  it("is joined by the sidebar's Settings dot rather than subscribed to again", () => {
    const badges = factsOf({ path: "console/ShellBadges.tsx" });
    expect([badges.liveCalls.filter((call) => call.slug === "plans"), badges.calls.includes("useShellPlans")]).toEqual([
      [],
      true,
    ]);
  });

  it("is joined by the Fleet page's usage block and every page's empty state", () => {
    expect([
      factsOf({ path: "live/Now.tsx" }).calls.includes("useShellPlans"),
      factsOf({ path: "console/PageEmpty.tsx" }).calls.includes("useShellPlans"),
    ]).toEqual([true, true]);
  });

  it("is the only register reading a page can start: the rest are the Settings modal's, read when it opens", () => {
    const sources = componentSources();
    expect(sources.length).toBeGreaterThan(0);
    const readers = sources.filter((path) =>
      factsOf({ path }).imports.some((imported) => imported.endsWith("/readPlanLimits")),
    );
    expect(readers).toEqual(["console/ModelsSettings.tsx", "console/PlanLimits.tsx", "console/shellPlans.tsx"]);
  });
});
