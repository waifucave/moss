import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasToolGroups, TOOL_WORDS, toolGroupsHelp } from "../src/ui/tool-groups";
import { connectorAnswer } from "../src/ui/tool-groups/sample";

const css = readFileSync(join(import.meta.dir, "../src/ui/tool-groups/tool-groups.css"), "utf8");

test("the choices go under a tool's name where both don't fit, and what a card kept has a line of its own", () => {
  expect(css).toMatch(/\.cl-tools__head,\s*\.cl-tools__tool \{[^}]*flex-wrap: wrap;/);
  expect(css).toMatch(/\.cl-tools__name \{\s*flex: 1 1 12rem;/);
  expect(css).toMatch(/\.cl-tools__rule \{[^}]*flex: 1 1 100%;/);
  expect(css).not.toContain("accent");
});

test("a page has a tools part for what lists tools and for a connector that isn't connected yet", () => {
  const { plugins, unconnected } = connectorAnswer();
  const view = { plugins: plugins.map((p) => ({ ...p, tools: [] })), unconnected };
  expect(["mcp-notes", "moss/slack", "weather"].map((id) => hasToolGroups(view, id))).toEqual([true, true, false]);
});

test("the question mark says a connector's rule on a connector's page, and the level's on any other plugin's", () => {
  const { plugins } = connectorAnswer();
  const own = { ...plugins[0]!, pluginId: "weather", connector: false };
  const view = { plugins: [...plugins, own] };
  expect(["mcp-notes", "weather"].map((id) => toolGroupsHelp(view, id))).toEqual([TOOL_WORDS.help, TOOL_WORDS.ownHelp]);
});
