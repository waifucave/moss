// A plugin's own servers and the programs of its own downloads (`host.outside.servers`, `download:<name>/<path>`,
// `manifest/servers.ts`): the schema takes the list, the rules the validator will call refuse a bad one, and the OK card
// says in plain words what runs as the person and what its panel shows.
import { expect, test } from "bun:test";
import { API_CALLS, ManifestSchema, OUTSIDE_SERVERS_MAX, outsideProgramOk, outsideServerProblems, outsideServersOf, outsideServersOkLines, parseDownloadProgram } from "../src/index";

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

test("outside.serve and outside.stop are a host half's own process's calls, with no capability (not served until the plugin host composes them)", () => {
  expect(API_CALLS["outside.serve"]).toMatchObject({ where: "own" });
  expect(API_CALLS["outside.stop"]).toMatchObject({ where: "own" });
  expect("capability" in API_CALLS["outside.serve"]).toBe(false);
});
