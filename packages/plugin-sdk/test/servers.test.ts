// A plugin's own servers and the programs of its own downloads (`host.outside.servers`, `download:<name>/<path>`,
// `manifest/servers.ts`): the schema takes the list, the validator's rules refuse a bad one, and the OK card
// says in plain words what runs as the person and what its panel shows.
// The validator applies the rules and the OK card carries the lines, for a plugin that declares only servers too.
import { expect, test } from "bun:test";
import { API_CALLS, ManifestSchema, OUTSIDE_SERVERS_MAX, describeOk, outsideProgramOk, outsideServerProblems, outsideServersOf, outsideServersOkLines, parseDownloadProgram, validateTree, type PluginFolderReader } from "../src/index";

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
    "Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this computer: bin/code-server from its download server (its server \"web\"). It has your own access: your files, your network and your sign-ins.",
    "Its panel shows pages its own servers serve on this computer.",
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
  expect(lines.at(-1)).toBe("Its panel shows pages its own servers serve on this computer.");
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
  expect(r.top.outside).toEqual({ programs: [], read: [], servers: [{ name: "web", program: "download:server/bin/code-server" }] });
  const ok = describeOk(r.top);
  expect(ok).toContain("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this computer: bin/code-server from its download server (its server \"web\"). It has your own access: your files, your network and your sign-ins.");
  expect(ok).toContain("Its panel shows pages its own servers serve on this computer.");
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
