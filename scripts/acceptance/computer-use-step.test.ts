import { describe, expect, test } from "bun:test";
import { computerUseTools, offeredWrong } from "./computer-use-step";

describe("computer use offered to a coding session", () => {
  test("the computer-use tools are picked from the tool list by name", () => {
    const names = ["Read", "mcp__moss__computer_v2__script", "ComputerV2", "mcp__moss__computer__computer", "ListComputers", "mcp__moss_computers__mount", "Glossary", "OpenskyThing"];
    expect(computerUseTools(names)).toEqual(["ComputerV2", "mcp__moss__computer__computer", "mcp__moss__computer_v2__script"]);
  });
  test("a tool offered on Windows or Linux is refused, none is needed there, and a Mac must be offered ComputerV2", () => {
    expect(offeredWrong({ platform: "win32", offered: ["ComputerV2"] })).toContain("win32");
    expect(offeredWrong({ platform: "linux", offered: ["ComputerV2"] })).toContain("linux");
    expect(offeredWrong({ platform: "linux", offered: [] })).toBeUndefined();
    expect(offeredWrong({ platform: "darwin", offered: ["ComputerV2"] })).toBeUndefined();
    expect(offeredWrong({ platform: "darwin", offered: [] })).toContain("no ComputerV2");
  });
});
