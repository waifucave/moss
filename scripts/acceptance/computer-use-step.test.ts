import { describe, expect, test } from "bun:test";
import { callWrong, computerUseTools, offeredWrong } from "./computer-use-step";

describe("computer use offered to a bot", () => {
  test("the computer-use tools are picked from the model's tool list by name", () => {
    const names = ["Read", "mcp__moss__computer_v2__script", "ComputerV2", "mcp__moss__computer__computer", "ListComputers", "mcp__moss_computers__mount", "Glossary"];
    expect(computerUseTools(names)).toEqual(["ComputerV2", "mcp__moss__computer__computer", "mcp__moss__computer_v2__script"]);
  });
  test("a tool offered on Windows or Linux is refused, none is fine, and macOS is not judged", () => {
    expect(offeredWrong({ platform: "win32", offered: ["ComputerV2"] })).toContain("win32");
    expect(offeredWrong({ platform: "linux", offered: ["ComputerV2"] })).toContain("linux");
    expect(offeredWrong({ platform: "linux", offered: [] })).toBeUndefined();
    expect(offeredWrong({ platform: "darwin", offered: ["ComputerV2"] })).toBeUndefined();
  });
  test("a call answers in plain words and at once", () => {
    const base = { platform: "linux", offered: ["ComputerV2"] };
    expect(callWrong({ ...base, call: { text: "Computer use is not available on this computer.", isError: true, ms: 800 } })).toBeUndefined();
    expect(callWrong({ ...base, call: { text: "", isError: true, ms: 800 } })).toContain("no words");
    expect(callWrong({ ...base, call: { text: "x", isError: true, ms: 30_000 } })).toContain("30 s");
    expect(callWrong({ ...base, call: { text: "", isError: false, ms: 120_000, hung: true } })).toContain("did not answer");
    expect(callWrong({ platform: "linux", offered: [] })).toBeUndefined();
  });
});
