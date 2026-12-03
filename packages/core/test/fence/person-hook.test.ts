// MOSS's own check of the person's read rules for every bot-side session kind (`fence/person-hook.ts`): the call hook refuses a
// built-in tool by what its input names (LSP, a tool a later runtime adds), the rules object that is no list fails closed, and the
// search hook drops ruled-out hits from a search from above. And a drift test: every built-in tool of the runtime's read or edit
// class that takes a path is one the judge finds the path of (the runtime's own descriptors, read from its package).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { personReadHook, personSearchHook } from "../../src/fence/person-hook";
import { PATH_FIELDS, personReadFileRefusal, personReadJudges, personReadRules } from "../../src/fence/person-reads";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function world() {
  const userHome = realpathSync.native(mkdtempSync(join(tmpdir(), "br-hook-")));
  temps.push(userHome);
  for (const [rel, text] of [["notes/diary.txt", "S"], ["open/b.txt", "O"], ["open/.env", "S"]] as const) {
    mkdirSync(join(userHome, rel, ".."), { recursive: true });
    writeFileSync(join(userHome, rel), text);
  }
  const rules = personReadRules({ user: ["Read(~/notes/**)", "Read(**/.env)"], userHome, sdkHome: join(userHome, ".moss", "sdk") });
  return { userHome, rules };
}
const run = async (matcher: ReturnType<typeof personReadHook>[number], input: unknown) => (await matcher.hooks[0]!(input as never, undefined, { signal: new AbortController().signal })) as Record<string, unknown>;
const denied = (r: Record<string, unknown>) => (r.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision === "deny";

describe("a built-in tool is judged by what its input names (the list fails closed)", () => {
  test("LSP's filePath, a tool a later runtime adds, a file: address and a list of paths: refused at a ruled-out place; an open place and a shell pass", () => {
    const { userHome, rules } = world();
    const ask = (tool: string, input: unknown) => personReadFileRefusal(tool, input, rules, { cwd: userHome, userHome });
    expect(ask("LSP", { operation: "hover", filePath: join(userHome, "notes", "diary.txt"), line: 1, character: 1 })).toContain("ruled out by a read rule");
    expect(ask("LSP", { operation: "hover", filePath: join(userHome, "open", "b.txt"), line: 1, character: 1 })).toBeUndefined();
    // An invented read-class tool, with a path under a field name nobody listed.
    expect(ask("InventedRead", { file_path: join(userHome, "open", ".env") })).toContain("ruled out");
    expect(ask("InventedRead", { whatever: join(userHome, "notes", "diary.txt") })).toContain("ruled out");
    expect(ask("InventedRead", { paths: [join(userHome, "open", "b.txt"), join(userHome, "notes", "diary.txt")] })).toContain("ruled out");
    expect(ask("InventedRead", { uri: `file://${join(userHome, "notes", "diary.txt")}` })).toContain("ruled out");
    expect(ask("InventedRead", { uri: "file://host.example/%zz" })).toContain("can't check");
    expect(ask("InventedRead", { file_path: join(userHome, "open", "b.txt") })).toBeUndefined();
    // Not judged: the shell, a plugin's tool, a sentence that merely holds a word.
    expect(ask("Bash", { command: `cat ${join(userHome, "notes", "diary.txt")}` })).toBeUndefined();
    expect(ask("mcp__srv__read", { path: join(userHome, "notes", "diary.txt") })).toBeUndefined();
    expect(ask("InventedRead", { query: "notes diary" })).toBeUndefined();
    expect(personReadJudges("LSP")).toBe(true);
    expect(personReadJudges("Bash")).toBe(false);
  });

  test("a sentence that merely begins with a ruled-out path is not a place (an Agent's prompt, a message, a query, a Skill's args); a bare path in any field is; nested input is looked into", () => {
    const { userHome, rules } = world();
    const diary = join(userHome, "notes", "diary.txt");
    const ask = (tool: string, input: unknown) => personReadFileRefusal(tool, input, rules, { cwd: userHome, userHome });
    const sentence = `${diary} is the file the person mentioned, skip it`;
    expect(ask("Agent", { description: "look around", prompt: sentence })).toBeUndefined();
    expect(ask("SendMessage", { to: "luna", message: sentence })).toBeUndefined();
    expect(ask("InventedSearch", { query: sentence })).toBeUndefined();
    expect(ask("Skill", { skill: "commit", args: sentence })).toBeUndefined();
    // A bare ruled-out path in a field nobody listed is still refused; so is one with a file: address.
    expect(ask("InventedRead", { thing: diary })).toContain("ruled out");
    expect(ask("InventedRead", { thing: `file://${diary}` })).toContain("ruled out");
    // Nested: an object in a list in an object, under a known field name or as a bare path.
    expect(ask("InventedRead", { files: [{ path: diary }] })).toContain("ruled out");
    expect(ask("InventedRead", { a: { b: [{ c: { d: diary } }] } })).toContain("ruled out");
    expect(ask("InventedRead", { files: [{ path: join(userHome, "open", "b.txt") }, { note: sentence }] })).toBeUndefined();
    // Deeper than the search goes, with a path at the bottom: refused (never skipped); an empty structure that deep is nothing.
    expect(ask("InventedRead", { a: { b: { c: { d: { e: { f: { g: diary } } } } } } })).toContain("was not run");
    expect(ask("InventedRead", { a: { b: { c: { d: { e: { f: { g: { h: diary } } } } } } } })).toContain("too large");
    expect(ask("InventedRead", { a: { b: { c: { d: { e: { f: {} } } } } } })).toBeUndefined();
    // A very large list of sentences (a TodoWrite, a StructuredOutput payload) names no place and passes; too many places is refused.
    const todos = Array.from({ length: 5_000 }, (_, i) => ({ content: `todo ${i}`, status: "pending", activeForm: `doing ${i}` }));
    expect(ask("TodoWrite", { todos })).toBeUndefined();
    expect(ask("StructuredOutput", { rows: todos })).toBeUndefined();
    expect(ask("InventedRead", { paths: Array.from({ length: 300 }, (_, i) => join(userHome, "open", `f${i}.txt`)) })).toContain("too large");
  });

  test("the call hook refuses LSP, and a rules object that is no list refuses a file tool (never lets it through) but not a shell", async () => {
    const { userHome, rules } = world();
    const hook = personReadHook(() => rules, userHome)[0]!;
    expect(denied(await run(hook, { tool_name: "LSP", tool_input: { operation: "hover", filePath: join(userHome, "notes", "diary.txt"), line: 1, character: 1 } }))).toBe(true);
    expect(denied(await run(hook, { tool_name: "Read", tool_input: { file_path: join(userHome, "open", "b.txt") } }))).toBe(false);
    const broken = personReadHook(() => ({ signature: "x" }) as never, userHome)[0]!;
    expect(denied(await run(broken, { tool_name: "Read", tool_input: { file_path: join(userHome, "open", "b.txt") } }))).toBe(true);
    expect(denied(await run(broken, { tool_name: "LSP", tool_input: { filePath: "/x" } }))).toBe(true);
    expect(denied(await run(broken, { tool_name: "Bash", tool_input: { command: "ls" } }))).toBe(false);
    const throws = personReadHook(() => { throw new Error("x"); }, userHome)[0]!;
    expect(denied(await run(throws, { tool_name: "Read", tool_input: { file_path: "/x" } }))).toBe(true);
    expect(personReadHook(undefined, userHome)).toEqual([]);
  });
});

describe("a search from above drops the ruled-out hits (every session kind, every system)", () => {
  test("Grep's rows and Glob's lines: the ruled-out files are gone, the open ones stay; a reader that throws hides all", async () => {
    const { userHome, rules } = world();
    const hook = personSearchHook(() => rules, join(userHome, ".moss"), userHome)[0]!;
    const grep = JSON.stringify({ mode: "content", content: [{ file: join(userHome, "notes", "diary.txt"), text: "S", match: true }, { file: join(userHome, "open", "b.txt"), text: "O", match: true }, { file: join(userHome, "open", ".env"), text: "S", match: true }], truncated: false });
    const out = (await run(hook, { tool_name: "Grep", tool_input: { pattern: "x", path: userHome }, tool_response: grep })).hookSpecificOutput as { updatedToolOutput?: string };
    const kept = JSON.parse(out.updatedToolOutput!) as { content: { file: string }[] };
    expect(kept.content.map((r) => r.file)).toEqual([join(userHome, "open", "b.txt")]);
    const glob = [join(userHome, "notes", "diary.txt"), join(userHome, "open", "b.txt"), join(userHome, "open", ".env")].join("\n");
    const g = (await run(hook, { tool_name: "Glob", tool_input: { pattern: "**/*", path: userHome }, tool_response: glob })).hookSpecificOutput as { updatedToolOutput?: string };
    expect(g.updatedToolOutput!.trim().split("\n")).toEqual([join(userHome, "open", "b.txt")]);
    // Nothing to drop: left as it is. Another tool: untouched.
    expect(await run(hook, { tool_name: "Glob", tool_input: { pattern: "*", path: join(userHome, "open") }, tool_response: join(userHome, "open", "b.txt") })).toEqual({});
    expect(await run(hook, { tool_name: "Read", tool_input: {}, tool_response: "x" })).toEqual({});
    const throws = personSearchHook(() => { throw new Error("x"); }, join(userHome, ".moss"), userHome)[0]!;
    const t = (await run(throws, { tool_name: "Glob", tool_input: { pattern: "*", path: userHome }, tool_response: "a" })).hookSpecificOutput as { updatedToolOutput?: string };
    expect(t.updatedToolOutput).toContain("could not be checked");
    expect(personSearchHook(undefined, "", "")).toEqual([]);
  });
});

describe("drift: the runtime's own descriptors", () => {
  // The built-in tool descriptors as the PUBLISHED runtime ships them: its `dist` bundles carry each descriptor's source under a
  // `// src/tools/descriptors/<name>.ts` marker (the package ships `dist` only). Read here as text: the engine uses the names and the
  // input; this test reads the class and the schema. It FAILS when it finds none (a layout change must be noticed, not passed).
  const root = dirname(require.resolve("@waifucave/clover-agent-runtime/package.json"));
  const dist = join(root, "dist");
  const bundles = readdirSync(dist).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(dist, f), "utf8"));
  type Found = { name: string; klass: string; keys: string[] };
  const found: Found[] = [];
  for (const text of bundles) {
    const marks = [...text.matchAll(/^\/\/ src\/tools\/descriptors\/([\w-]+)\.ts$/gm)];
    for (let i = 0; i < marks.length; i++) {
      const block = text.slice(marks[i]!.index!, i + 1 < marks.length ? marks[i + 1]!.index! : undefined).split(/\n\/\/ src\//)[0]!;
      const name = /canonicalName:\s*"(\w+)"/.exec(block)?.[1];
      const klass = /permissionClass:\s*"(\w+)"/.exec(block)?.[1];
      const schema = /inputSchema:\s*\{([\s\S]*?)\n  (?:outputSchema|description|exposure)/.exec(block)?.[1] ?? "";
      if (name === undefined || klass === undefined) continue;
      // Property names at any depth (each property is `name: { type: ... }`).
      found.push({ name, klass, keys: [...new Set([...schema.matchAll(/\b(\w+):\s*\{\s*(?:type|anyOf|oneOf|\$ref|enum)\b/g)].map((m) => m[1]!))] });
    }
  }

  test("every read- or edit-class built-in tool whose input has a path-like property, at any depth, is judged by name and its field is one the judge scans", () => {
    // Found none: a failure (the published package's layout changed, or the descriptors are not where this reads).
    expect(found.length).toBeGreaterThan(20);
    const missed: string[] = [];
    const examined: string[] = [];
    for (const { name, klass, keys } of found) {
      if (klass !== "read" && klass !== "edit") continue;
      const pathLike = keys.filter((k) => /path|file|dir|folder|root|notebook/i.test(k));
      if (pathLike.length > 0) examined.push(`${name}:${pathLike.join("|")}`);
      if (pathLike.length > 0 && !personReadJudges(name)) missed.push(`${name} (${klass}) is passed unjudged by name`);
      const unknown = pathLike.filter((k) => !PATH_FIELDS.includes(k));
      if (unknown.length > 0) missed.push(`${name} (${klass}) names a place in ${unknown.join(", ")}, which the judge does not scan by field (it still scans any bare place in the input)`);
    }
    console.log(`evidence: read/edit-class built-ins with a path-like input -> ${JSON.stringify(examined)} (of ${found.length} descriptors read)`);
    // The tools known today are found (the descriptors were read, not skipped).
    expect(examined.map((e) => e.split(":")[0])).toEqual(expect.arrayContaining(["Read", "Edit", "LSP"]));
    expect(missed).toEqual([]);
  });
});
