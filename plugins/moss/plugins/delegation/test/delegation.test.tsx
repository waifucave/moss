// The "Other apps" section: its manifest, the text it hands over compared with the CLI's `moss mcp serve --help`, and what it shows
// with and without the engine's `command`.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { LocaleSchema, TOKEN_NAMES } from "@waifucave/moss-plugin-sdk";
import en from "../locales/en.json" with { type: "json" };
import manifest from "../moss.json" with { type: "json" };
import { EN, setTranslator } from "../src/strings";
import { appConfigs, PLAIN_COMMAND, taskExample, TOOLS } from "../src/configs";
import { DelegationView } from "../src/DelegationView";

// The CLI's usage text is the source of the shapes. The test reads that file's text and runs it (never an import: a bundled plugin
// imports nothing outside its folder, and never at run time); the file has no imports of its own.
const usageSource = readFileSync(join(import.meta.dir, "..", "..", "..", "..", "..", "packages", "cli", "src", "mcp-serve", "usage.ts"), "utf8");
const mcpServeUsage = new Function(`${new Bun.Transpiler({ loader: "ts", ...({ macro: false } as object) }).transformSync(usageSource).replace(/^export function /m, "function ")}\nreturn mcpServeUsage;`)() as (command: string) => string;

const SAMPLE = "/opt/moss/bin/moss-core";
const byId = (id: string) => appConfigs(SAMPLE).find((c) => c.id === id)!;
/** `"<key>": { ... }` out of the usage text, as an object (the usage prints each on one line, wrapped in a larger one). */
function objectIn(text: string, key: string): unknown {
  const at = text.indexOf(`"${key}": {`);
  expect(at).toBeGreaterThanOrEqual(0);
  let depth = 0;
  const start = text.indexOf("{", at);
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error("unbalanced");
}

describe("manifest", () => {
  test("a settings.section, reading the environments only, writing no setting", () => {
    expect(manifest.capabilities).toEqual(["computers.read"]);
    expect(manifest.contributes.ui).toEqual([expect.objectContaining({ spot: "settings.section", component: "DelegationSection" })]);
    expect((manifest as Record<string, unknown>).settings).toBeUndefined();
  });
});

describe("the text agrees with `moss mcp serve --help`", () => {
  const usage = mcpServeUsage(SAMPLE);
  test("the command line and its arguments", () => {
    expect(usage).toContain(`(the command is ${SAMPLE})`);
    expect(byId("claude-code").text).toBe(`claude mcp add --transport stdio moss -- ${SAMPLE} mcp serve`);
    expect(usage).toContain(byId("claude-code").text);
  });
  test("Claude Desktop and Cursor: the same mcpServers entry and the same file", () => {
    for (const id of ["claude-desktop", "cursor"] as const) {
      const mine = JSON.parse(byId(id).text).mcpServers;
      expect(objectIn(usage, "mcpServers")).toEqual(mine);
      expect(mine.moss).toEqual({ command: SAMPLE, args: ["mcp", "serve"] });
      expect(usage).toContain(byId(id).where!);
    }
  });
  test("Codex: the same toml, line by line", () => {
    for (const line of byId("codex").text.split("\n")) expect(usage).toContain(line);
    expect(usage).toContain(byId("codex").where!);
  });
  test("VS Code: the same servers entry", () => {
    expect(objectIn(usage, "servers")).toEqual(JSON.parse(byId("vscode").text).servers);
  });
  test("the tools named are the CLI's", () => {
    const named = /Tools: ([a-z_, ]+)\./.exec(usage)![1]!.split(", ");
    expect([...TOOLS]).toEqual(named);
  });
});

describe("the section", () => {
  test("with a command: it is the command, in every setup, and the one sentence is there", () => {
    const copied: string[] = [];
    const { container } = render(<DelegationView command="/home/a/.moss/bin/daemon/moss-core" copy={(t) => { copied.push(t); }} />);
    expect(screen.getByText("Any app you run on this environment can use these commands as you.")).toBeTruthy();
    const text = container.textContent ?? "";
    expect(text).toContain("/home/a/.moss/bin/daemon/moss-core mcp serve");
    // A setup of several lines is copied, not shown: its row says which file it goes in.
    fireEvent.click(screen.getByLabelText("Copy Cursor"));
    expect(copied[0]).toContain(`"command": "/home/a/.moss/bin/daemon/moss-core"`);
    expect([text.includes("mcpServers\": {"), text.includes("~/.cursor/mcp.json"), container.querySelector("pre, code, ul")]).toEqual([false, true, null]);
    expect(text).toContain("/home/a/.moss/bin/daemon/moss-core task start --bot");
    expect(text).not.toContain("must be on your PATH");
    for (const name of ["Claude Desktop", "Claude Code", "Cursor", "Codex", "VS Code"]) expect(container.querySelector(`[data-block="${name}"]`)).not.toBeNull();
    // What is useful and not needed is behind the question marks.
    const [can, path] = screen.getAllByLabelText("More about this");
    fireEvent.focus(can!);
    expect(screen.getByRole("tooltip").textContent).toContain("List your coding agents · Ask a bot something");
    fireEvent.blur(can!);
    fireEvent.focus(path!);
    expect(screen.getByRole("tooltip").textContent).toContain("also put a moss command on the PATH");
  });
  test("without one: plain moss, and it says it must be on the PATH", () => {
    const { container } = render(<DelegationView copy={() => undefined} />);
    const text = container.textContent ?? "";
    expect(text).toContain("must be on your PATH");
    expect(text).toContain(`claude mcp add --transport stdio moss -- ${PLAIN_COMMAND} mcp serve`);
    expect(text).toContain(taskExample(PLAIN_COMMAND));
  });
  test("a path with a space is quoted in the shell lines", () => {
    expect(byId("claude-code").text).toBe(`claude mcp add --transport stdio moss -- ${SAMPLE} mcp serve`);
    expect(appConfigs("/Users/a b/moss-core").find((c) => c.id === "claude-code")!.text).toContain(`-- "/Users/a b/moss-core" mcp serve`);
  });
  test("a copy button hands over exactly its app's text", () => {
    const copied: string[] = [];
    render(<DelegationView command={SAMPLE} copy={(t) => { copied.push(t); }} />);
    fireEvent.click(screen.getByLabelText("Copy Codex"));
    expect(copied).toEqual([byId("codex").text]);
  });
});

describe("the words", () => {
  test("the manifest declares locales/en.json, every key asked for is in it, every tool has a line", () => {
    expect((manifest.contributes as { locales?: unknown }).locales).toEqual([{ lang: "en", file: "locales/en.json" }, { lang: "ja", file: "locales/ja.json" }]);
    expect(LocaleSchema.safeParse(en).success).toBe(true);
    for (const key of Object.keys(EN)) expect(key.startsWith("moss.")).toBe(true);
    for (const x of TOOLS) expect(`moss.delegation.tool.${x}` in EN).toBe(true);
    const root = join(import.meta.dir, "..");
    for (const file of ["src/DelegationView.tsx", "src/gallery.tsx"]) {
      for (const [, key] of readFileSync(join(root, file), "utf8").matchAll(/\bt\(\s*"(moss\.[A-Za-z0-9_.-]+)"/g)) expect(key! in EN).toBe(true);
    }
  });
  test("an installed translator's words win, and English is the fallback", () => {
    setTranslator((k) => (k === "moss.delegation.disclosure" ? "«traduit»" : k));
    const { container } = render(<DelegationView copy={() => undefined} />);
    expect(container.textContent).toContain("«traduit»");
    expect(container.textContent).toContain("Add MOSS to an app");
    setTranslator(null);
  });
});

describe("the look", () => {
  test("every theme property it names is a token of the SDK's catalogue, so dark sets it too", () => {
    const known = new Set([...TOKEN_NAMES].map((name) => `--moss-${name.replaceAll(".", "-")}`));
    const root = join(import.meta.dir, "..");
    const named: string[] = [];
    for (const file of ["src/DelegationView.tsx", "src/gallery.tsx", "client/index.tsx", "client/entries.tsx"]) {
      for (const [, prop] of readFileSync(join(root, file), "utf8").matchAll(/var\(\s*(--moss-[a-z0-9-]+)/g)) named.push(prop!);
    }
    expect(named).toContain("--moss-color-hairline");
    expect(named.filter((prop) => !known.has(prop))).toEqual([]);
  });
});

test("a refused copy never leaves Copied on the button", async () => {
  let refuse = false;
  render(<DelegationView copy={() => { if (refuse) throw new Error("Unavailable"); }} />);
  const button = screen.getByLabelText("Copy Codex");
  await act(async () => { fireEvent.click(button); });
  expect(button.textContent).toBe("Copied");
  refuse = true;
  await act(async () => { fireEvent.click(button); });
  expect(button.textContent).toBe("Copy");
  expect(screen.getByRole("alert")).toBeTruthy();
});
