// The words of a turn's steps (status-line.ts): MOSS's own tools, and which of the reasoning's titles can be one.
import { describe, expect, test } from "bun:test";
import { oneLine, safeDetail, statusPhrase, STEP_MAX, stepOfTitle, stepOfTool } from "../src/status-line";

describe("a tool as a step", () => {
  const rows: [string, unknown, string][] = [
    ["AgentModels", { agent: "opencode" }, "Listing OpenCode's models"],
    ["mcp__moss_core__AgentModels", {}, "Listing the models"],
    ["Agent", { worker: "codex/gpt-6" }, "Starting Codex"],
    ["Agent", { worker: "some-plugin's own" }, "Starting an agent"],
    ["Agent", { worker: "constructor" }, "Starting an agent"],
    ["mcp__moss_core__list_environments", {}, "Checking the environments"],
    ["mcp__moss_core__attach_environment", { environment: "Beta" }, "Connecting to an environment"],
    ["SettingsSet", { key: "x", value: "y" }, "Changing a setting"],
    ["CronCreate", {}, "Making a routine"],
    ["Skill", { skill: "x" }, "Reading a skill"],
    ["Grep", { pattern: "password", path: "/Users/someone" }, "Searching files"],
    ["Bash", { command: "cat notes" }, "Running commands"],
    ["Read", { file_path: "/a/b/notes.txt" }, "Reading notes.txt"],
    ["constructor", {}, "Working"],
    ["mcp__lamp__SetHue", {}, "Using SetHue"],
    ["mcp__lamp__Agent", { worker: "opencode" }, "Using Agent"],
  ];
  for (const [tool, args, words] of rows) test(`${tool} ${JSON.stringify(args)}: ${words}`, () => expect(stepOfTool(tool, JSON.stringify(args))).toBe(words));

  test("a plugin tool's title stands for its name; a long step is cut after a whole word", () => {
    expect(stepOfTool("mcp__lamp__SetHue", "{}", "Lamp colour")).toBe("Using Lamp colour");
    const long = stepOfTool("Read", JSON.stringify({ file_path: `/a/${"long name ".repeat(9)}.txt` }));
    expect(long.length).toBeLessThanOrEqual(STEP_MAX);
    expect(long).toBe("Reading long name long name long name long name long name");
  });

  test("an agent's name is the list's or none", () => {
    expect(safeDetail("Agent", JSON.stringify({ worker: "opencode/x", prompt: "secret" }))).toBe("OpenCode");
    expect(safeDetail("Agent", JSON.stringify({ worker: "/Users/someone" }))).toBeUndefined();
    expect(statusPhrase({ state: "working", tool: "Agent" })).toBe("Starting an agent");
  });
});

describe("a reasoning title as a step", () => {
  const stands = ["Checking the home folders", "Listing available models", "Comparing two recipes.", "Inspecting package.json", "Asking about allergies", "Rezepte für Freitag suchen", "比较两个食谱"];
  const falls = ["Asking", "Thinking", "Looking into that as well", "Let me see what this is", "Considering the user's request", "Answering the question", "", "思考",
    "Reading /etc/hosts", "Reading ~/notes", "Opening C:\\Users", "Calling `run()`", "Opening https://example.com", "Writing to a@example.com", "Setting x = 5", "Pinging 10.0.0.1", "Running git log --all"];
  for (const t of stands) test(`stands: ${t}`, () => expect(stepOfTitle(t)).toBe(t.replace(/\.$/, "")));
  for (const t of falls) test(`left out: ${t}`, () => expect(stepOfTitle(t)).toBeUndefined());
  test("one line, cut at the longest", () => {
    expect(stepOfTitle("Comparing\nboth   recipes")).toBe("Comparing both recipes");
    expect(stepOfTitle(`Comparing ${"recipes ".repeat(40)}`)!.length).toBeLessThanOrEqual(STEP_MAX);
  });
});

describe("a line cut at its limit", () => {
  const EMOJI = "😀"; // two UTF-16 units

  test("never ends in half a character", () => {
    expect(oneLine(`ab${EMOJI}`, 3)).toBe("ab");
    expect(oneLine(`ab${EMOJI}`, 4)).toBe(`ab${EMOJI}`);
    expect(oneLine(`日本${EMOJI}語`, 3)).toBe("日本");
    expect(oneLine(EMOJI.repeat(3), 5)).toBe(EMOJI.repeat(2));
    expect(oneLine("abcdef", 3)).toBe("abc");
  });

  test("a plugin tool's title with an emoji at the 40th unit is whole in the phrase", () => {
    const phrase = statusPhrase({ state: "working", tool: "mcp__lamp__SetHue", title: `${"a".repeat(39)}${EMOJI} lamp` })!;
    expect(phrase.isWellFormed()).toBe(true);
    expect(phrase).toBe(`Using ${"a".repeat(39)}`);
  });

  test("a file's name with an emoji at the 60th unit is whole in the detail", () => {
    const detail = safeDetail("Read", JSON.stringify({ file_path: `/notes/${"n".repeat(59)}${EMOJI}.txt` }))!;
    expect(detail.isWellFormed()).toBe(true);
    expect(detail).toBe("n".repeat(59));
  });
});
