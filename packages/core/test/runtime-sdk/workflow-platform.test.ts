import { expect, test } from "bun:test";
import { disallowedToolsFor } from "../../src/runtime-sdk/mode-options";

test("on Windows a session's tools do not include Workflow; on macOS and Linux they do", () => {
  for (const mode of ["code", "chat", "dispatch"] as const) {
    expect(disallowedToolsFor(mode, {}, undefined, "win32")).toContain("Workflow");
  }
  // Code sessions keep every built-in off Windows. (Chat and dispatch name an allowed list that never had Workflow.)
  expect(disallowedToolsFor("code", {}, undefined, "darwin")).not.toContain("Workflow");
  expect(disallowedToolsFor("code", {}, undefined, "linux")).not.toContain("Workflow");
});
