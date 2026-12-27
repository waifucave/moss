import { describe, expect, test } from "bun:test";
import { oneLine, project, readDisplay } from "../client/project";
import { bridgeLabel, titleFor, toolSentence } from "../client/tool-phrases";

describe("a plugin tool's display", () => {
  test("older calls without titles lose only a bridge-shaped ending, including the longer disambiguation", () => {
    const name = "mcp__whiteboard-__WhiteboardEdit_be4447";
    expect(bridgeLabel(name)).toBe("WhiteboardEdit");
    expect(bridgeLabel("mcp__whiteboar__WhiteboardEdit_be4447af")).toBe("WhiteboardEdit");
    expect(bridgeLabel("mcp__reports__part_abcdef")).toBeUndefined();
    expect(bridgeLabel("mcp__whiteboard-__WhiteboardEdit_report")).toBeUndefined();
    expect(bridgeLabel("whiteboard-__WhiteboardEdit_be4447")).toBeUndefined();
    expect(toolSentence([{ name, callId: "a", status: "succeeded" }])).toBe("Whiteboard · WhiteboardEdit");
    const c = { name, callId: "b", displayTitle: "Edit whiteboard" };
    expect(toolSentence([{ ...c, status: "running" }])).toBe("Editing the whiteboard");
    expect(toolSentence([{ ...c, status: "failed" }])).toBe("Whiteboard · Edit whiteboard");
    expect(toolSentence([{ ...c, status: "interrupted" }])).toBe("Whiteboard · Edit whiteboard (1 stopped)");
  });
  test("text only, the swatch only as a hex colour", () => {
    expect(readDisplay({ kind: "scene", label: "Scene", value: "Starry night", swatch: "#1A2B3C" })).toEqual({ kind: "scene", label: "Scene", value: "Starry night", swatch: "#1A2B3C" });
    expect(readDisplay({ kind: "mood", label: "Mood", value: "joy", swatch: "red; background:url(x)" })).toEqual({ kind: "mood", label: "Mood", value: "joy" });
    expect(readDisplay({ kind: "Bad Kind", label: "a", value: "b" })).toBeUndefined();
    expect(readDisplay({ kind: "x", label: "", value: "b" })).toBeUndefined();
    expect(oneLine("a\nb\u0007c", 10)).toBe("a b c");
    expect(oneLine(5, 10)).toBeUndefined();
  });
  test("the events carry it onto the call", () => {
    const { items } = project([
      { type: "tool_call", seq: 1, callId: "c1", name: "mcp__alpha-stage__set_scene", argsJson: "{}", displayTitle: "Change the scene" },
      { type: "tool_result", seq: 2, callId: "c1", output: "Scene: Starry night", display: { kind: "scene", label: "Scene", value: "Starry night" } },
    ] as never);
    const call = (items[0] as { call: { displayTitle?: string; display?: { value: string } } }).call;
    expect(call.displayTitle).toBe("Change the scene");
    expect(call.display?.value).toBe("Starry night");
  });
  test("a third-party plugin's title always carries the plugin's name; only the bot's own plugin shows it alone", () => {
    expect(titleFor({ name: "mcp__tarot__draw", displayTitle: "Read" }, "alpha")).toBe("tarot: Read");
    expect(titleFor({ name: "mcp__tarot__draw", displayTitle: "Bash" }, "alpha")).toBe("tarot: Bash");
    expect(titleFor({ name: "mcp__alpha-stage__set_scene", displayTitle: "Change the scene" }, "alpha")).toBe("Change the scene");
    expect(titleFor({ name: "Read", displayTitle: "Read" }, "alpha")).toBeUndefined();
  });
});
