// What MOSS adds to the script tool's manual: its own tools for environments, and, for an agent runtime whose manual still describes a field and two
// tools MOSS doesn't have, that they don't exist.
import { afterEach, expect, test } from "bun:test";
import { scriptWords } from "../../src/runtime-sdk/script-words";
import { SCRIPT_MANUAL_RUNTIME_MIN, setRuntimeVersionForTestsOnly } from "../../src/runtime-sdk/versions";
import { COMPUTER_TOOL_NAMES } from "../../src/tree/computer-tools";

afterEach(() => setRuntimeVersionForTestsOnly(undefined));

test("an attached session's scripts are told MOSS's tools for environments, by their real names", () => {
  for (const name of COMPUTER_TOOL_NAMES) expect(scriptWords("attached", "Studio")).toContain(`- ${name}({`);
  for (const shell of ["by-folder", undefined] as const) expect(scriptWords(shell, "Studio")).not.toContain("attach_environment");
});

test("the runtime manual's own words on other computers are taken back only while it has them", () => {
  setRuntimeVersionForTestsOnly("0.0.164");
  expect(scriptWords("attached", "Studio")).toContain("list_computers and attach_computer described above do not exist");
  setRuntimeVersionForTestsOnly(SCRIPT_MANUAL_RUNTIME_MIN);
  expect(scriptWords("attached", "Studio")).not.toContain("attach_computer");
});
