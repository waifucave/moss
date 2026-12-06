import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fuseProblems, fuseWire, readFuses, wantedFuses } from "./fuse-check";

const S = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const wire = (version: number, states: string): Buffer => Buffer.concat([Buffer.from("junk"), Buffer.from(S), Buffer.from([version, states.length]), Buffer.from(states), Buffer.from("tail")]);

test("the fuse wire is read, and anything unusable fails closed", () => {
  expect(readFuses(wire(1, "01001110"))).toEqual({ fuses: { RunAsNode: "off", EnableCookieEncryption: "on", EnableNodeOptionsEnvironmentVariable: "off", EnableNodeCliInspectArguments: "off", EnableEmbeddedAsarIntegrityValidation: "on", OnlyLoadAppFromAsar: "on", LoadBrowserProcessSpecificV8Snapshot: "on", GrantFileProtocolExtraPrivileges: "off" } });
  expect("error" in readFuses(Buffer.from("no sentinel here"))).toBe(true);
  expect("error" in readFuses(wire(2, "00000000"))).toBe(true);
  expect("error" in readFuses(Buffer.concat([wire(1, "00000000"), wire(1, "11111111")]))).toBe(true); // twice: a "no"
  const short = readFuses(wire(1, "0")) as { fuses: Record<string, string> };
  expect(short.fuses.EnableNodeOptionsEnvironmentVariable).toBeUndefined(); // a short wire leaves the fuses unread, which the check takes as "not off"
});

// The decision: what the builder files ask for, against what a wire says, per platform. NAMES order: RunAsNode, CookieEncryption, NodeOptions,
// CliInspect, EmbeddedAsarIntegrity, OnlyLoadAppFromAsar, V8Snapshot, GrantFileProtocol.
const ROOT = join(import.meta.dir, "..", "..");
const builder = (app: string): string => readFileSync(join(ROOT, "apps", app, "electron-builder.yml"), "utf8");
const asked = wantedFuses([builder("desktop"), builder("moss")]) as { want: Record<string, "on" | "off"> };
const states = (s: string): Record<string, string> => (readFuses(wire(1, s)) as { fuses: Record<string, string> }).fuses;
const GOOD = "00001100"; // RunAsNode off, NodeOptions off, CliInspect off, integrity on, only-asar on, file-protocol off, cookie/V8 as the build leaves them

test("the required fuses come from the builder files", () => {
  expect(asked.want).toMatchObject({ RunAsNode: "off", EnableNodeOptionsEnvironmentVariable: "off", EnableNodeCliInspectArguments: "off", OnlyLoadAppFromAsar: "on", EnableEmbeddedAsarIntegrityValidation: "on", GrantFileProtocolExtraPrivileges: "off" });
  expect("error" in wantedFuses(["name: x\n"])).toBe(true); // no block: a no
  expect("error" in wantedFuses(["electronFuses:\n  notAFuse: true\n"])).toBe(true);
  expect("error" in wantedFuses(["electronFuses:\n  runAsNode: false\n", "electronFuses:\n  runAsNode: true\n"])).toBe(true); // the two files disagree
});

test("a wire that matches the build passes on every platform", () => {
  const f = states(GOOD);
  for (const p of ["darwin", "win32", "linux"] as const) expect(fuseProblems(f, asked.want, p)).toEqual([]);
});

test("RunAsNode left on fails, even when a builder file allows it", () => {
  expect(fuseProblems(states("10001100"), asked.want, "linux")).toEqual(["RunAsNode not off"]);
  expect(fuseProblems(states("10001100"), { ...asked.want, RunAsNode: "on" }, "win32")).toEqual(["RunAsNode not off"]);
});

test("OnlyLoadAppFromAsar off fails on every platform", () => {
  for (const p of ["darwin", "win32", "linux"] as const) expect(fuseProblems(states("00001000"), asked.want, p)).toEqual(["OnlyLoadAppFromAsar not on"]);
});

test("asar integrity off fails on macOS and Windows, and is no condition on Linux", () => {
  const f = states("00000100");
  expect(fuseProblems(f, asked.want, "darwin")).toEqual(["EnableEmbeddedAsarIntegrityValidation not on"]);
  expect(fuseProblems(f, asked.want, "win32")).toEqual(["EnableEmbeddedAsarIntegrityValidation not on"]);
  expect(fuseProblems(f, asked.want, "linux")).toEqual([]);
});

test("an unread (short) wire fails closed", () => {
  expect(fuseProblems(states("0"), asked.want, "linux").length).toBeGreaterThan(0);
});

test("the result line names every required fuse with its state, from the set the decision uses", () => {
  const f = states(GOOD);
  const mac = fuseWire(f, asked.want, "darwin");
  for (const n of Object.keys(asked.want)) expect(mac).toContain(`${n} ${f[n]}`);
  expect(mac).toContain("EnableEmbeddedAsarIntegrityValidation on");
  const win = fuseWire(f, asked.want, "win32");
  expect(win).toContain("EnableEmbeddedAsarIntegrityValidation on");
  const lin = fuseWire(f, asked.want, "linux");
  expect(lin).toContain("EnableEmbeddedAsarIntegrityValidation not required on Linux (reads on)");
  expect(lin).toContain("OnlyLoadAppFromAsar on");
  // a fuse the line shows is a fuse the decision judges: a wrong state in any shown fuse is a problem
  for (const n of Object.keys(asked.want).filter((k) => k !== "EnableEmbeddedAsarIntegrityValidation")) {
    const wrong = { ...f, [n]: f[n] === "on" ? "off" : "on" };
    expect(fuseProblems(wrong, asked.want, "linux").length).toBeGreaterThan(0);
  }
});
