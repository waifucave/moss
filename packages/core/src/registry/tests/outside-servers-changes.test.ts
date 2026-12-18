// A plugin's own servers (`host.outside.servers`) are part of what it runs: a change to a declared server or its program
// asks for the OK again; a data edit elsewhere applies.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION, treeHash, validateTree } from "@waifucave/moss-plugin-sdk";
import { classifyChange, okSnapshot } from "../changes";
import { folderReader, treeEntries } from "../tree";

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const files = (servers: unknown[], over: Record<string, string> = {}) => ({
  "moss.json": JSON.stringify({ manifest: 1, id: "editor", name: "Editor", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js", process: "own", outside: { servers } } }),
  "host/index.js": "export async function start() {}\n",
  "package.json": JSON.stringify({ type: "module" }),
  "README.md": "hi",
  ...over,
});
const snap = async (f: Record<string, string>) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-servers-tree-")));
  temps.push(d);
  const root = join(d, "editor");
  for (const [path, text] of Object.entries(f)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const entries = treeEntries(root);
  const tree = await validateTree(folderReader(root), { folderName: "editor" });
  expect(tree.top.issues.filter((i) => i.severity === "error")).toEqual([]);
  return okSnapshot(await treeHash(entries), entries, tree, () => []);
};

test("a change to a declared server or its program asks again; a data edit elsewhere applies", async () => {
  const web = { name: "web", program: "/usr/bin/true" };
  const ok = await snap(files([web]));
  expect(classifyChange(ok, await snap(files([web], { "README.md": "hello" })))).toBe("applies");
  expect(classifyChange(ok, await snap(files([{ name: "web", program: "/usr/bin/false" }])))).toBe("asks-again");
  expect(classifyChange(ok, await snap(files([web, { name: "api", program: "/usr/bin/true" }])))).toBe("asks-again");
  expect(classifyChange(ok, await snap(files([{ name: "site", program: "/usr/bin/true" }])))).toBe("asks-again");
});
