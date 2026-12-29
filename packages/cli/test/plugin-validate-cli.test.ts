// `moss plugin validate`: the report and the OK's text, --json, a non-zero exit on an error, and --upgrade.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPluginValidate } from "../src/plugin-validate-cli";

const folder = (files: Record<string, string>, name = "tarot") => {
  const root = join(mkdtempSync(join(tmpdir(), "moss-b-validate-")), name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};
const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ manifest: 1, id: "tarot", name: "Tarot", version: "1.0.0", engines: { moss: "^1.0.0" }, ...over });

describe("moss plugin validate", () => {
  test("prints the class, what it adds, its hosts and the OK's text; exits 0", async () => {
    const root = folder({
      "moss.json": manifest({ capabilities: ["network:api.example.com"], contributes: { themes: [{ id: "night", file: "tab/theme.json" }] } }),
      "tab/theme.json": JSON.stringify({ theme: 1, name: "Night", tokens: {} }),
    });
    const run = await runPluginValidate([root]);
    expect(run.code).toBe(0);
    expect(run.output).toContain("tarot (data)");
    expect(run.output).toContain("network hosts: api.example.com");
    expect(run.output).toContain("The OK will say:");
    expect(run.output).toContain("tree hash: sha256:");
    expect(run.output.trim().endsWith("valid")).toBe(true);
  });

  test("a loader config reaching outside the folder is an error before the plugin ships (#234's review, F2)", async () => {
    const host = { host: { entry: "host/index.ts" } };
    for (const [file, text] of [
      ["tsconfig.json", JSON.stringify({ extends: "../../tsconfig.base.json" })],
      ["host/tsconfig.json", JSON.stringify({ compilerOptions: { paths: { lib: ["../../elsewhere/lib.ts"] } } })],
      ["package.json", JSON.stringify({ imports: { "#lib": "../outside.js" } })],
    ] as const) {
      const root = folder({ "moss.json": manifest(host), "host/index.ts": "export const main = () => 1;\n", [file]: text });
      const run = await runPluginValidate([root, "--json"]);
      expect([file, run.code]).toEqual([file, 1]);
      const report = JSON.parse(run.output);
      expect(report.issues.filter((i: { code: string; severity: string }) => i.code === "loader_outside" && i.severity === "error").map((i: { file: string }) => i.file)).toEqual([file]);
    }
    // Inside the folder it is fine, and counted as code by the registry.
    const ok = folder({ "moss.json": manifest(host), "host/index.ts": "export const main = () => 1;\n", "tsconfig.json": JSON.stringify({ extends: "./base.json" }), "base.json": "{}" });
    expect((await runPluginValidate([ok])).code).toBe(0);
  });

  test("--json is the whole report, and an error exits 1", async () => {
    const root = folder({ "moss.json": manifest({ id: "taro" }) });
    const run = await runPluginValidate([root, "--json"]);
    expect(run.code).toBe(1);
    const report = JSON.parse(run.output);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i: { severity: string }) => i.severity === "error")).toBe(true);
  });

  test("--upgrade says a newer format needs a newer MOSS, and leaves current files alone", async () => {
    const current = folder({ "moss.json": manifest() });
    const before = readFileSync(join(current, "moss.json"), "utf8");
    const run = await runPluginValidate([current, "--upgrade"]);
    expect(run.output).toContain("every file is in its format's newest version");
    expect(readFileSync(join(current, "moss.json"), "utf8")).toBe(before);
    const newer = folder({ "moss.json": manifest(), "tab/theme.json": JSON.stringify({ theme: 9, name: "Future" }) });
    const r2 = await runPluginValidate([newer, "--upgrade"]);
    expect(r2.code).toBe(1);
    expect(r2.output).toContain("tab/theme.json: theme format 9 needs a newer MOSS");
  });

  test("a bad option is a usage error", async () => {
    expect((await runPluginValidate(["--nope"])).code).toBe(2);
  });
});

test("offline validation uses bundled and installed point declarations", async () => {
  const home = mkdtempSync(join(tmpdir(), "moss-point-words-"));
  const owner = join(home, "plugins", "atlas");
  mkdirSync(owner, { recursive: true });
  writeFileSync(join(owner, "moss.json"), manifest({ id: "atlas", host: { entry: "host.js", declares: { "atlas.layers": { shape: "list", title: "Layer" } } } }));
  const root = folder({ "moss.json": manifest({ contributes: { "atlas.layers": [{ id: "one" }], "moss.voice.providers": [{ id: "sample" }] } }) });
  const result = await runPluginValidate([root, "--json"], root, home);
  expect(JSON.parse(result.output).plugin.labels).toEqual(["Layer", "Voice"]);
});
