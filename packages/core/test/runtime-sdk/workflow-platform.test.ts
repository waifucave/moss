import { expect, test } from "bun:test";
import { disallowedToolsFor } from "../../src/runtime-sdk/mode-options";

test("a Windows code session needs the script worker; chat and dispatch keep their own tool lists", () => {
  for (const mode of ["chat", "dispatch"] as const) {
    expect(disallowedToolsFor(mode, {}, undefined, "win32")).toContain("Workflow");
  }
  expect(disallowedToolsFor("code", {}, undefined, "win32").includes("Workflow")).toBe(process.platform !== "win32");
  expect(disallowedToolsFor("code", {}, undefined, "darwin")).not.toContain("Workflow");
  expect(disallowedToolsFor("code", {}, undefined, "linux")).not.toContain("Workflow");
});
