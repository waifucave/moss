// The doctor command itself also reads credentials. Exercise just this diagnostic on a throwaway lock.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as core from "@waifucave/moss-core";

test("doctor reports macOS process responsibility on diagnosis only", () => {
  const main = readFileSync(join(import.meta.dir, "../src/main.ts"), "utf8");
  const start = main.indexOf("if (repair === undefined)", main.indexOf('case "doctor": {'));
  expect(main.slice(start, main.indexOf("break;", start)).includes("callerDoctorLine(home)")).toBe(true);
});

test("the caller diagnostic distinguishes self, another process and an unavailable reading without printing a pid", () => {
  const home = mkdtempSync(join(tmpdir(), "moss-doctor-caller-"));
  const lock = join(home, "run", "core.lock");
  try {
    const never = (): never => { throw new Error("unexpected lookup"); };
    expect(core.callerDoctorLine(home, "darwin", never)).toBe("Caller check unavailable. No running engine found.");
    mkdirSync(join(home, "run"));
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    expect(core.callerDoctorLine(home, "darwin", pid => pid)).toBe("macOS identifies the engine as its own responsible process.");
    expect(core.callerDoctorLine(home, "darwin", pid => pid + 1)).toBe("macOS attributes the engine to another process.");
    expect(core.callerDoctorLine(home, "darwin", () => null)).toBe("The engine’s responsible process could not be read.");
    expect(core.callerDoctorLine(home, "darwin", () => { throw new Error("unavailable"); })).toBe("The engine’s responsible process could not be read.");
    for (const os of ["linux", "win32"] as const) expect(core.callerDoctorLine(home, os, never)).toBeUndefined();
    expect(readFileSync(lock, "utf8")).toBe(JSON.stringify({ pid: process.pid }));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
