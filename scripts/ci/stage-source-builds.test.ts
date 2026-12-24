import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stageSource } from "./stage-source-builds";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

const unit = () => {
  const dir = mkdtempSync(join(tmpdir(), "stage-source-"));
  made.push(dir);
  mkdirSync(join(dir, "mac"));
  writeFileSync(join(dir, "mac", "read-page.swift"), "print(1)");
  writeFileSync(join(dir, "moss.build.json"), JSON.stringify({ build: 1, program: { "darwin-arm64": [{ source: "mac/read-page.swift", out: "bin/moss-read" }] } }));
  return dir;
};

test("a source run on a Mac has the plugin's own program, built with the release's command", async () => {
  const dir = unit();
  const ran: string[][] = [];
  const run = (command: readonly string[], cwd: string) => {
    ran.push([...command]);
    const out = join(cwd, command[command.indexOf("-o") + 1]!);
    expect(existsSync(dirname(out))).toBe(true);
    writeFileSync(out, "program");
  };
  expect(await stageSource(dir, { target: "darwin-arm64", run })).toEqual(["bin"]);
  expect(ran.map((c) => [c[1], c.at(-1)])).toEqual([["swiftc", "mac/read-page.swift"]]);
  expect(existsSync(join(dir, "bin", "moss-read"))).toBe(true);
});

test("on another system it has none", async () => {
  const dir = unit();
  expect(await stageSource(dir, { target: "linux-x64", run: () => { throw new Error("nothing is built here"); } })).toEqual([]);
  expect(existsSync(join(dir, "bin"))).toBe(false);
});
