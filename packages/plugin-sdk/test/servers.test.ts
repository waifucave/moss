// A plugin's own servers and the programs of its own downloads (`host.outside.servers`, `download:<name>/<path>`,
// `manifest/servers.ts`): the schema takes the list, the validator's rules refuse a bad one, and the OK card
// says in plain words what runs as the person and what its panel shows.
// The validator applies the rules and the OK card carries the lines, for a plugin that declares only servers too.
import { expect, test } from "bun:test";
import { API_CALLS, ManifestSchema, OUTSIDE_SERVERS_MAX, describeOk, outsideProgramOk, outsideServerProblems, outsideServersOf, outsideServersOkLines, outsideSpawnsOf, outsideSpawnsOkLines, OUTSIDE_SPAWNS_MAX, parseDownloadProgram, validateTree, type PluginFolderReader } from "../src/index";

const top = (outside: Record<string, unknown>) => ({ manifest: 1, id: "editor", name: "Editor", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", process: "own", outside } });

test("the schema takes servers by name and program, at most a few, with plain names", () => {
  expect(ManifestSchema.safeParse(top({ servers: [{ name: "web", program: "download:server/bin/code-server" }] })).success).toBe(true);
  expect(ManifestSchema.safeParse(top({ servers: [{ name: "Web", program: "x" }] })).success).toBe(false);
  expect(ManifestSchema.safeParse(top({ servers: [{ name: "web" }] })).success).toBe(false);
  expect(ManifestSchema.safeParse(top({ servers: [{ name: "web", program: "x", port: 1 }] })).success).toBe(false);
  const many = Array.from({ length: OUTSIDE_SERVERS_MAX + 1 }, (_, i) => ({ name: `s${i}`, program: "x" }));
  expect(ManifestSchema.safeParse(top({ servers: many })).success).toBe(false);
});

test("a download program is the download's name and a plain path in it; nothing that leaves it", () => {
  expect(parseDownloadProgram("download:server/bin/code-server")).toEqual({ name: "server", path: "bin/code-server" });
  for (const p of ["download:server", "download:server/", "download:/x", "download:server/../x", "download:server/a//b", "download:server/./x", "download:Server/x", "download:server/a\\b", "download:server//etc/x", "codex", "/usr/bin/true"]) {
    expect([p, parseDownloadProgram(p)]).toEqual([p, undefined]);
  }
});

test("the rules: a download program names a download the manifest has, server names are unique, a program has a form", () => {
  const ok = (p: string) => outsideProgramOk(p, "darwin");
  expect(outsideServerProblems({ programs: ["download:tools/x"], servers: [{ name: "web", program: "download:server/bin/s" }, { name: "api", program: "/usr/bin/true" }] }, ["server", "tools"], ok)).toEqual([]);
  const codes = outsideServerProblems({
    programs: ["download:nope/x", "download:server/../x"],
    servers: [{ name: "web", program: "a b" }, { name: "web", program: "download:other/x" }],
  }, ["server"], ok).map((p) => [p.path.join("."), p.code]);
  expect(codes).toEqual([
    ["programs.0", "download_program_unknown"],
    ["programs.1", "download_program_invalid"],
    ["servers.0.program", "server_program_invalid"],
    ["servers.1.name", "server_name_taken"],
    ["servers.1.program", "download_program_unknown"],
  ]);
  expect(outsideServersOf({ servers: [{ name: "web", program: "x" }, { name: 1 }] })).toEqual([{ name: "web", program: "x" }]);
});

test("the OK card says it runs a program as you outside MOSS's sandbox, and that its panel shows its own servers' pages", () => {
  const lines = outsideServersOkLines([{ name: "web", program: "download:server/bin/code-server" }]);
  expect(lines).toEqual([
    "Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this environment: bin/code-server from its download server (its server \"web\"). It has your own access: your files, your network and your sign-ins.",
    "Its panel shows pages its own servers serve on this environment.",
  ]);
  expect(outsideServersOkLines([])).toEqual([]);
});

test("a server run from a download meant for another platform isn't named on the card; the panel line stays while one server is", () => {
  const servers = [{ name: "a-linux", program: "download:linux/bin/x" }, { name: "a-mac", program: "download:mac/bin/x" }, { name: "own", program: "/usr/bin/own" }];
  const here = (name: string) => name === "linux";
  const lines = outsideServersOkLines(servers, here);
  expect(lines.filter((l) => l.startsWith("Careful"))).toHaveLength(2);
  expect(lines.join("\n")).toContain('its server "a-linux"');
  expect(lines.join("\n")).not.toContain('its server "a-mac"');
  expect(lines.at(-1)).toBe("Its panel shows pages its own servers serve on this environment.");
  expect(outsideServersOkLines([servers[1]!], here)).toEqual([]);
  expect(outsideServersOkLines(servers)).toHaveLength(4);
});

test("outside.serve and outside.stop are a host half's own process's calls, with no capability", () => {
  expect(API_CALLS["outside.serve"]).toMatchObject({ where: "own" });
  expect(API_CALLS["outside.stop"]).toMatchObject({ where: "own" });
  expect("capability" in API_CALLS["outside.serve"]).toBe(false);
});

/** A plugin folder holding its manifest and its host entry. */
const only = (manifest: object): PluginFolderReader => {
  const files = new Map([["moss.json", JSON.stringify(manifest)], ["host/index.js", "export default {};"]]);
  return { readText: (p) => files.get(p), exists: (p) => files.has(p) || p === "host", listDirs: () => [], insideFolder: () => true };
};
const server = { url: "https://github.com/acme/editor/releases/download/v1/editor.zip", sha256: "a".repeat(64), size: 14_336_000, unpack: "zip" };
const editor = (outside: Record<string, unknown>, downloads?: Record<string, unknown>) => ({ manifest: 1, id: "editor", name: "Editor", version: "1.0.0", engines: { moss: "^1.0.0" }, host: { entry: "host/index.js", process: "own", outside }, ...(downloads ? { downloads } : {}) });
const errorCodes = (r: Awaited<ReturnType<typeof validateTree>>) => [...r.top.issues, ...r.issues].filter((i) => i.severity === "error").map((i) => [i.path, i.code]);

test("a plugin that declares only servers: the validator reports them and its OK card says what runs as you and what its panel shows", async () => {
  const r = await validateTree(only(editor({ servers: [{ name: "web", program: "download:server/bin/code-server" }] }, { server })), { folderName: "editor" });
  expect(errorCodes(r)).toEqual([]);
  expect(r.top.outside).toEqual({ programs: [], read: [], servers: [{ name: "web", program: "download:server/bin/code-server" }], spawns: [] });
  const ok = describeOk(r.top);
  expect(ok).toContain("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this environment: bin/code-server from its download server (its server \"web\"). It has your own access: your files, your network and your sign-ins.");
  expect(ok).toContain("Its panel shows pages its own servers serve on this environment.");
});

test("the validator refuses a server's unknown download, a taken name and a program of no form; a download program in programs is checked the same way", async () => {
  const r = await validateTree(only(editor({
    programs: ["download:server/bin/tool", "download:nope/x"],
    servers: [{ name: "web", program: "download:other/bin/s" }, { name: "web", program: "a b" }],
  }, { server })), { folderName: "editor" });
  expect(errorCodes(r)).toEqual([
    ["/host/outside/programs/1", "download_program_unknown"],
    ["/host/outside/servers/0/program", "download_program_unknown"],
    ["/host/outside/servers/1/name", "server_name_taken"],
    ["/host/outside/servers/1/program", "server_program_invalid"],
  ]);
});

test("a plugin with no servers gets no server lines on its OK card", async () => {
  const r = await validateTree(only(editor({ programs: ["git"] })), { folderName: "editor" });
  expect(r.top.outside.servers).toEqual([]);
  const ok = describeOk(r.top);
  expect(ok.some((l) => l.includes("as a server") || l.includes("its own servers serve"))).toBe(false);
});

test("the schema takes spawns by name and program, at most a few, with the servers' names", () => {
  expect(ManifestSchema.safeParse(top({ spawns: [{ name: "baguette", program: "download:tools/bin/baguette" }] })).success).toBe(true);
  expect(ManifestSchema.safeParse(top({ spawns: [{ name: "Cat", program: "cat" }] })).success).toBe(false);
  expect(ManifestSchema.safeParse(top({ spawns: [{ name: "cat" }] })).success).toBe(false);
  expect(ManifestSchema.safeParse(top({ spawns: [{ name: "cat", program: "cat", port: 1 }] })).success).toBe(false);
  const many = Array.from({ length: OUTSIDE_SPAWNS_MAX + 1 }, (_, i) => ({ name: `s${i}`, program: "x" }));
  expect(ManifestSchema.safeParse(top({ spawns: many })).success).toBe(false);
  expect(OUTSIDE_SPAWNS_MAX).toBe(4);
});

test("a spawn's name is unique across servers and spawns, and its program has the form a server's has", () => {
  const ok = (p: string) => outsideProgramOk(p, "darwin");
  expect(outsideServerProblems({ servers: [{ name: "web", program: "/usr/bin/true" }], spawns: [{ name: "cat", program: "cat" }, { name: "tool", program: "download:tools/bin/t" }] }, ["tools"], ok)).toEqual([]);
  const codes = outsideServerProblems({
    servers: [{ name: "web", program: "/usr/bin/true" }],
    spawns: [{ name: "web", program: "cat" }, { name: "cat", program: "a b" }, { name: "cat", program: "download:nope/x" }],
  }, ["tools"], ok).map((p) => [p.path.join("."), p.code]);
  expect(codes).toEqual([
    ["spawns.0.name", "spawn_name_taken"],
    ["spawns.1.program", "spawn_program_invalid"],
    ["spawns.2.name", "spawn_name_taken"],
    ["spawns.2.program", "download_program_unknown"],
  ]);
  expect(outsideSpawnsOf({ spawns: [{ name: "cat", program: "cat" }, { name: 1 }] })).toEqual([{ name: "cat", program: "cat" }]);
  // A file the build stages is a program a spawn or a server of a bundled plugin names, as `programs` may; any other plugin gets the refusal `programs` gets.
  const staged = { servers: [{ name: "s", program: "staged:editor/node" }], spawns: [{ name: "h", program: "staged:bin/h/h" }] };
  expect(outsideServerProblems(staged, [], ok, { bundled: true })).toEqual([]);
  expect(outsideServerProblems(staged, [], ok).map((p) => [p.path.join("."), p.code])).toEqual([["servers.0.program", "staged_program_bundled_only"], ["spawns.0.program", "staged_program_bundled_only"]]);
  expect(outsideServerProblems({ programs: ["staged:editor/node"] }, [], ok)[0]!.message).toBe(outsideServerProblems({ servers: [{ name: "s", program: "staged:editor/node" }] }, [], ok)[0]!.message);
  expect(outsideServerProblems({ servers: [{ name: "s", program: "staged:../x" }], spawns: [{ name: "h", program: "staged:" }] }, [], ok, { bundled: true }).map((p) => p.code)).toEqual(["staged_program_invalid", "staged_program_invalid"]);
});

test("the OK card names each spawn in the design's words, and not one run from a download meant for another platform", () => {
  expect(outsideSpawnsOkLines([{ name: "baguette", program: "download:tools/bin/baguette" }])).toEqual([
    "Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running, talking to it through its input and output: bin/baguette from its download tools (its process \"baguette\"). It has your own access: your files, your network and your sign-ins.",
  ]);
  expect(outsideSpawnsOkLines([])).toEqual([]);
  const spawns = [{ name: "a-linux", program: "download:linux/bin/x" }, { name: "a-mac", program: "download:mac/bin/x" }, { name: "cat", program: "cat" }];
  const lines = outsideSpawnsOkLines(spawns, (name) => name === "linux");
  expect(lines).toHaveLength(2);
  expect(lines.join("\n")).not.toContain('"a-mac"');
});

test("outside.spawn is a host half's own process's call, with no capability", () => {
  expect(API_CALLS["outside.spawn"]).toMatchObject({ where: "own" });
  expect("capability" in API_CALLS["outside.spawn"]).toBe(false);
});

test("a plugin that declares spawns: the validator reports them, refuses a name taken by a server, and the OK card names each", async () => {
  const r = await validateTree(only(editor({ servers: [{ name: "web", program: "download:server/bin/s" }], spawns: [{ name: "cat", program: "cat" }] }, { server })), { folderName: "editor" });
  expect(errorCodes(r)).toEqual([]);
  expect(r.top.outside.spawns).toEqual([{ name: "cat", program: "cat" }]);
  expect(describeOk(r.top)).toContain("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running, talking to it through its input and output: cat (its process \"cat\"). It has your own access: your files, your network and your sign-ins.");
  const bad = await validateTree(only(editor({ servers: [{ name: "web", program: "cat" }], spawns: [{ name: "web", program: "cat" }] })), { folderName: "editor" });
  expect(errorCodes(bad)).toEqual([["/host/outside/spawns/0/name", "spawn_name_taken"]]);
  const plain = await validateTree(only(editor({ programs: ["git"] })), { folderName: "editor" });
  expect(plain.top.outside.spawns).toEqual([]);
  expect(describeOk(plain.top).some((l) => l.includes("its process"))).toBe(false);
});

// One tool named as a program, a spawn (or a server) and a download is one line on the OK card, not three.
const toolDl = { ...server, title: "Baguette", size: 14_336_000 };
const okOf = async (outside: Record<string, unknown>, downloads: Record<string, unknown>, platform?: string) => {
  const r = await validateTree(only(editor(outside, downloads)), { folderName: "editor" });
  expect(errorCodes(r)).toEqual([]);
  return describeOk(r.top, platform === undefined ? {} : { platform });
};
const naming = (lines: string[], needle: string) => lines.filter((l) => l.includes(needle));

test("a download program listed, spawned and downloaded is ONE line carrying every fact", async () => {
  const outside = { programs: ["download:tools/bin/baguette"], spawns: [{ name: "stream", program: "download:tools/bin/baguette" }] };
  // Before the merge: the program line, the spawn line and the download line each named it.
  const ok = await okOf(outside, { tools: toolDl });
  const lines = naming(ok, "baguette").concat(naming(ok, "Baguette"));
  expect(new Set(lines).size).toBe(1);
  const line = lines[0]!;
  expect(line).toBe(
    'Careful: it downloads "Baguette" (about 14 MB) from github.com when it first needs it, checked against the hash in its manifest, and runs bin/baguette from it outside MOSS\'s sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network). It keeps it running as its process "stream" and talks to it through its input and output.',
  );
  for (const fact of ["outside MOSS's sandbox", "your sign-ins, your Keychain, your files and your network", "whatever arguments it chooses", "keeps it running", "input and output", "about 14 MB", "github.com", "checked against the hash"]) expect(line).toContain(fact);
  expect(ok.filter((l) => l.startsWith("It runs this program") || l.startsWith("Careful:") || l.startsWith("It downloads"))).toHaveLength(1);
  // A download for another platform isn't named at all by the merge; the program's own line stays as today's.
  const other = await okOf(outside, { tools: { ...toolDl, platform: "windows-x64" } }, "darwin-arm64");
  expect(naming(other, "Baguette")).toEqual([]);
  expect(other.filter((l) => l.startsWith("It runs this program"))).toHaveLength(1);
});

test("a server whose program is also listed is merged the same way and keeps its panel line", async () => {
  const ok = await okOf({ programs: ["download:tools/bin/web"], servers: [{ name: "web", program: "download:tools/bin/web" }] }, { tools: toolDl });
  const lines = ok.filter((l) => l.includes("bin/web"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith("Careful: it downloads");
  expect(lines[0]).toContain('keeps it running as its server "web" on this environment');
  expect(lines[0]).toContain("whatever arguments it chooses");
  expect(ok).toContain("Its panel shows pages its own servers serve on this environment.");
  expect(naming(ok, "Baguette")).toHaveLength(1);
});

test("two different programs still give two lines; an unlisted spawn and its download keep today's lines", async () => {
  const two = await okOf({ programs: ["git"], spawns: [{ name: "stream", program: "download:tools/bin/baguette" }] }, { tools: toolDl });
  expect(two.filter((l) => l.startsWith("It runs this program"))).toHaveLength(1);
  expect(two.filter((l) => l.startsWith("Careful:") && l.includes("its process \"stream\""))).toHaveLength(1);
  const solo = await okOf({ spawns: [{ name: "stream", program: "download:tools/bin/baguette" }] }, { tools: toolDl });
  expect(solo).toContain("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running, talking to it through its input and output: bin/baguette from its download tools (its process \"stream\"). It has your own access: your files, your network and your sign-ins.");
  expect(solo).toContain('It downloads "Baguette" (about 14 MB) from github.com when it first needs it, checked against the hash in its manifest.');
  // A download nothing runs keeps its own line beside a merged one.
  const extra = await okOf({ programs: ["download:tools/bin/baguette"], spawns: [{ name: "stream", program: "download:tools/bin/baguette" }] }, { tools: toolDl, data: { ...server, title: "Models", size: 2_000_000 } });
  expect(naming(extra, "Models")).toHaveLength(1);
  expect(naming(extra, "Baguette")).toHaveLength(1);
});

test("one program with two spawns, or a spawn and a server, is one merged line with a sentence for each entry", async () => {
  const prog = "download:tools/bin/baguette";
  const count = (ok: string[]) => ok.filter((l) => l.includes("baguette") || l.includes("Baguette"));
  const twoSpawns = await okOf({ programs: [prog], spawns: [{ name: "one", program: prog }, { name: "two", program: prog }] }, { tools: toolDl });
  expect(count(twoSpawns)).toHaveLength(1);
  const a = count(twoSpawns)[0]!;
  expect(a).toStartWith('Careful: it downloads "Baguette" (about 14 MB) from github.com');
  expect(a.match(/It keeps it running as its process/g)).toHaveLength(2);
  expect(a).toContain('its process "one" and talks');
  expect(a).toContain('its process "two" and talks');
  // The download line is gone only because this line names it.
  expect(twoSpawns.some((l) => l.startsWith("It downloads"))).toBe(false);
  const both = await okOf({ programs: [prog], spawns: [{ name: "stream", program: prog }], servers: [{ name: "web", program: prog }] }, { tools: toolDl });
  expect(count(both)).toHaveLength(1);
  const b = count(both)[0]!;
  expect(b).toContain('It keeps it running as its process "stream" and talks to it through its input and output.');
  expect(b).toContain('It keeps it running as its server "web" on this environment.');
  expect(both.some((l) => l.startsWith("It downloads"))).toBe(false);
  expect(both.filter((l) => l.includes("Its panel shows"))).toHaveLength(1);
});
