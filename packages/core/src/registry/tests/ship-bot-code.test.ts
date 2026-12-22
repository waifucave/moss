// JavaScript a plugin ships as it is (registry/ship.ts `copiedScriptProblems`): a `#!` line is scanned past, a
// `botCode` folder lets exactly three loads through, and a folder the release staged (`ShipOptions.staged`) is copied
// as it is and scanned like the rest.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildMachineStrings, PluginBuildError } from "../build";
import { buildPluginForShipping, copiedScriptProblems, withoutHashbang } from "../ship";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const scan = (files: Record<string, string>, botCode: string[] = []) =>
  copiedScriptProblems(Object.keys(files), (rel) => files[rel]!, { botCode, forbid: buildMachineStrings([], homedir(), "") });

const RUNTIME_LOADS = [
  "export const load = (x) => import(x);",
  "import { createRequire } from \"node:module\";\nexport const r = (p) => createRequire(p)(\"./x.js\");",
  "export const w = () => new Worker(new URL(\"./worker.mjs\", import.meta.url));",
].join("\n");

describe("JavaScript a plugin ships as it is", () => {
  test("a #! line is scanned past: the file's imports are read and checked like any other's", () => {
    expect(withoutHashbang("#!/usr/bin/env node\nexport {};\n")).toBe("\nexport {};\n");
    expect(withoutHashbang("export {};\n")).toBe("export {};\n");
    expect(scan({ "bin/cli.mjs": "#!/usr/bin/env node\nimport fs from \"node:fs\";\nexport default fs;\n" })).toEqual([]);
    expect(scan({ "bin/cli.mjs": "#!/usr/bin/env node\nimport pad from \"left-pad\";\nexport default pad;\n" })).toEqual(["bin/cli.mjs: imports left-pad, which nothing in the shipped tree provides"]);
  });

  test("a #! line that holds the builder's home path is still refused", () => {
    expect(scan({ "bin/cli.mjs": `#!${join(homedir(), "bin", "node")}\nexport {};\n` })).toEqual(["bin/cli.mjs: holds the home folder, a path of the environment that built it"]);
  });

  test("in a botCode folder, import() of a computed specifier, createRequire() and a Worker from a path go through; elsewhere each is refused", () => {
    expect(scan({ "runtime/kernel.mjs": RUNTIME_LOADS }, ["runtime"])).toEqual([]);
    expect(scan({ "other/kernel.mjs": RUNTIME_LOADS }, ["runtime"])).toEqual([
      "other/kernel.mjs: 1 import() of a computed specifier, which can't be checked",
      "other/kernel.mjs: 1 createRequire() call(s), which can't be checked",
      "other/kernel.mjs: 1 Worker(s) started from a path or URL, which can't be checked",
    ]);
    // A folder whose name only starts like the declared one is another folder.
    expect(scan({ "runtime-old/kernel.mjs": "export const load = (x) => import(x);" }, ["runtime"])).toEqual(["runtime-old/kernel.mjs: 1 import() of a computed specifier, which can't be checked"]);
  });

  test("in a botCode folder every other check holds: a package nothing ships, a URL, an absolute path, dlopen, getBuiltinModule, a resolve call, the builder's home", () => {
    const files: Record<string, string> = {
      "runtime/a.mjs": "import pad from \"left-pad\";\nexport default pad;\n",
      "runtime/b.mjs": "import x from \"https://example.com/x.js\";\nexport default x;\n",
      "runtime/c.mjs": "import x from \"/opt/x.js\";\nexport default x;\n",
      "runtime/d.mjs": "export const d = (p) => process.dlopen({}, p);\n",
      "runtime/e.mjs": "export const e = (n) => process.getBuiltinModule(n);\n",
      "runtime/f.mjs": "export const f = (s) => import.meta.resolve(s);\n",
      "runtime/g.mjs": `export const g = ${JSON.stringify(join(homedir(), "x"))};\n`,
    };
    expect(scan(files, ["runtime"])).toEqual([
      "runtime/a.mjs: imports left-pad, which nothing in the shipped tree provides",
      "runtime/b.mjs: imports https://example.com/x.js, a URL",
      "runtime/c.mjs: imports /opt/x.js, an absolute path",
      "runtime/d.mjs: 1 process.dlopen() call(s), which can't be checked",
      "runtime/e.mjs: 1 process.getBuiltinModule() of a computed name, which can't be checked",
      "runtime/f.mjs: 1 module resolution call(s), which can't be checked",
      "runtime/g.mjs: holds the home folder, a path of the environment that built it",
    ]);
  });
});

describe("a folder the release staged", () => {
  function plugin(extra: Record<string, string> = {}): string {
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "moss-staged-"))), "demo");
    temps.push(dirname(dir));
    const files: Record<string, string> = {
      "moss.json": JSON.stringify({ manifest: 1, id: "demo", name: "Demo", botCode: ["runtime"] }),
      "moss.build.json": JSON.stringify({ build: 1 }),
      "notes.md": "committed\n",
      "runtime/package.json": JSON.stringify({ name: "upstream", version: "1.0.0", type: "module" }),
      "runtime/src/cli.mjs": `#!/usr/bin/env node\n${RUNTIME_LOADS}\n`,
      "runtime/tests/fixture.mjs": "export {};\n",
      ...extra,
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  }
  // What a release passes: the committed files (here, none under runtime/) and the folder it staged.
  const committed = (rel: string) => !rel.startsWith("runtime/");

  test("is copied as it is, its package.json and every folder too, and its scripts pass with the botCode exemption; the build file never ships", async () => {
    const dir = plugin();
    const out = join(dirname(dir), "out");
    const built = await buildPluginForShipping(dir, { target: "linux-x64", out, include: committed, staged: [{ folder: "runtime", kind: "fetch" }] });
    expect(built.files).toEqual(["moss.json", "notes.md", "runtime/package.json", "runtime/src/cli.mjs", "runtime/tests/fixture.mjs"]);
    expect(readFileSync(join(out, "runtime", "package.json"), "utf8")).toBe(readFileSync(join(dir, "runtime", "package.json"), "utf8"));
  });

  test("a staged script that loads what botCode doesn't cover fails the build", async () => {
    const dir = plugin({ "runtime/src/bad.mjs": "import pad from \"left-pad\";\nexport default pad;\n" });
    const e = await buildPluginForShipping(dir, { target: "linux-x64", out: join(dirname(dir), "out"), include: committed, staged: [{ folder: "runtime", kind: "fetch" }] }).catch((x) => x);
    expect(e).toBeInstanceOf(PluginBuildError);
    expect((e as PluginBuildError).problems).toEqual(["runtime/src/bad.mjs: imports left-pad, which nothing in the shipped tree provides"]);
  });

  test("a staged folder that is not a botCode runtime is another project's program: its scripts are not read for imports", async () => {
    const dir = plugin({ "server/extensions/x/main.js": "import \"vscode\";\nimport(`./${process.argv[2]}`);\n" });
    const out = join(dirname(dir), "out");
    const built = await buildPluginForShipping(dir, { target: "linux-x64", out, include: (rel) => committed(rel) && !rel.startsWith("server/"), staged: [{ folder: "runtime", kind: "fetch" }, { folder: "server", kind: "fetch" }] });
    expect(built.files).toContain("server/extensions/x/main.js");
  });

  test("a symlink in a staged folder fails the build", async () => {
    const dir = plugin();
    symlinkSync("../notes.md", join(dir, "runtime", "linked.md"));
    const e = await buildPluginForShipping(dir, { target: "linux-x64", out: join(dirname(dir), "out"), include: committed, staged: [{ folder: "runtime", kind: "fetch" }] }).catch((x) => x);
    expect((e as PluginBuildError).problems).toEqual(["runtime/linked.md is a symlink; a shipped plugin has none"]);
  });

  test("without staging, files that aren't committed never ship", async () => {
    const dir = plugin();
    const built = await buildPluginForShipping(dir, { target: "linux-x64", out: join(dirname(dir), "out"), include: committed });
    expect(built.files).toEqual(["moss.json", "notes.md"]);
  });
});
