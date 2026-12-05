import { expect, test } from "bun:test";
import { disallowedToolsFor } from "../../src/runtime-sdk/mode-options";

test("on Windows a session's tools do not include Workflow; on macOS and Linux they do", () => {
  for (const mode of ["code", "chat", "dispatch"] as const) {
    expect(disallowedToolsFor(mode, {}, undefined, "win32")).toContain("Workflow");
    expect(disallowedToolsFor(mode, {}, undefined, "darwin")).not.toContain("Workflow");
    expect(disallowedToolsFor(mode, {}, undefined, "linux")).not.toContain("Workflow");
  }
});
