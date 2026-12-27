import { expect, test } from "bun:test";
import { disallowedToolsFor } from "../../src/runtime-sdk/mode-options";
import { scriptWorkerAvailable } from "../../src/runtime-sdk/script-worker";
import { setRuntimeVersionForTestsOnly } from "../../src/runtime-sdk/versions";
import { Settings, scriptToolFrom } from "../../src/settings";

test("Windows needs 0.0.161 and a present worker, regardless of which tool type was saved", () => {
  let probes = 0;
  const present = () => { probes++; return true; };
  const settings = Settings.parse({ schemaVersion: 3, toolTypes: { coding: "script", bots: { luna: "script" } } });
  try {
    setRuntimeVersionForTestsOnly("0.0.160");
    expect(scriptWorkerAvailable("win32", present)).toBe(false);
    expect([scriptToolFrom(settings, undefined, "win32"), scriptToolFrom(settings, "luna", "win32")]).toEqual([false, false]);
    expect(disallowedToolsFor("code", {}, undefined, "win32")).toContain("Workflow");
    for (const os of ["darwin", "linux"] as const) expect(scriptWorkerAvailable(os, present)).toBe(true);
    expect(probes).toBe(0);
    setRuntimeVersionForTestsOnly("0.0.161");
    expect(scriptWorkerAvailable("win32", present)).toBe(true);
    expect(probes).toBe(1);
    expect(scriptWorkerAvailable("win32", () => false)).toBe(false);
    expect(scriptWorkerAvailable("win32", () => { throw new Error("worker unavailable"); })).toBe(false);
    setRuntimeVersionForTestsOnly("0.0.162");
    expect(scriptWorkerAvailable("win32", present)).toBe(true);
  } finally { setRuntimeVersionForTestsOnly(undefined); }
});

test("a Windows code session needs the script worker; chat and dispatch keep their own tool lists", () => {
  for (const mode of ["chat", "dispatch"] as const) {
    expect(disallowedToolsFor(mode, {}, undefined, "win32")).toContain("Workflow");
  }
  expect(disallowedToolsFor("code", {}, undefined, "win32").includes("Workflow")).toBe(process.platform !== "win32");
  expect(disallowedToolsFor("code", {}, undefined, "darwin")).not.toContain("Workflow");
  expect(disallowedToolsFor("code", {}, undefined, "linux")).not.toContain("Workflow");
});
