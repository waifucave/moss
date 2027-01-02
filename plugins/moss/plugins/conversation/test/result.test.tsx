import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToolResult, diffLinesOf, shortPath, splitBash, trimDiff, writeVerb } from "../client/result";
import type { ToolCall } from "../client/types";
import { project } from "../client/project";

const call = (name: string, output: string, extra: Partial<ToolCall> = {}): ToolCall => ({ callId: "c", name, status: "succeeded", output, ...extra });
const create = JSON.stringify({
  type: "create",
  filePath: "/var/x/home/scratch/alpha/trip/packing.md",
  content: "# Packing\n",
  diff: [
    { type: "add", newLineNumber: 1, content: "# Packing" },
    { type: "add", newLineNumber: 2, content: "- Passport" },
  ],
});

afterEach(cleanup);

describe("a result never reads as a JSON dump for a known tool", () => {
  test("a command's saved streams open separately by the recorded result, including paths with spaces", () => {
    const a = "/tmp/a b/bash-output/abc-stdout.txt", b = "C:\\work here\\bash-output\\def-stderr.txt";
    const output = `first\n[stdout: 30000 of 80000 characters shown. Full output: ${a}]\n[stderr]\nlast\n[stderr: 2000 of 50000 characters shown. Full output: ${b}]\n[exit 1]`;
    const item = project([
      { type: "tool_call", seq: 5, callId: "c", name: "Bash", argsJson: "{}" },
      { type: "tool_result", seq: 6, callId: "c", output, isError: true },
    ]).items[0]!;
    if (item.kind !== "tool") throw new Error("expected a command");
    const opens: unknown[] = [];
    render(<>{ToolResult({ call: item.call, onOpenOutput: (seq, name) => opens.push([seq, name]) })}</>);
    fireEvent.click(screen.getByRole("link", { name: a }));
    fireEvent.keyDown(screen.getByRole("link", { name: b }), { key: "Enter" });
    expect(opens).toEqual([[6, "abc-stdout.txt"], [6, "def-stderr.txt"]]);
    expect(document.body.textContent).toContain("Exited with code 1");
  });

  test("Write: added lines with numbers, a short path, no raw braces", () => {
    const { container } = render(<>{ToolResult({ call: call("Write", create) })}</>);
    expect(container.querySelectorAll('[data-line="add"]').length).toBe(2);
    expect(container.textContent).toContain("…/alpha/trip/packing.md".replace("alpha/trip", "trip"));
    expect(container.textContent).not.toContain('"type"');
    expect(writeVerb(create)).toBe("created");
  });

  test("an Edit named with its file (a coding agent's call) is drawn as a diff, not as field rows", () => {
    const edit = JSON.stringify({ filePath: "/a/b/work/web-app/src/auth/session.ts", replaceAll: false, userModified: false, originalContent: "x", diff: [{ type: "remove", content: "old", oldLineNumber: 3 }, { type: "add", content: "new", newLineNumber: 3 }] });
    const { container } = render(<>{ToolResult({ call: call("Edit /a/b/work/web-app/src/auth/session.ts", edit) })}</>);
    expect(container.querySelector('[data-line="add"]')).not.toBeNull();
    expect(container.querySelector('[data-line="remove"]')).not.toBeNull();
    expect(container.textContent).toContain("…/auth/session.ts");
    expect(container.textContent).not.toContain("originalContent");
    expect(container.querySelector(".cl-conv-result__toggle")).toBeNull();
  });

  test("a result the core cut short still yields the diff lines that survived", () => {
    const cut = create.slice(0, create.indexOf("- Passport") + 4);
    expect(diffLinesOf(cut)?.length).toBe(1);
  });

  test("a long diff keeps changes with a little context and says what it left out", () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ type: i === 15 ? ("remove" as const) : ("context" as const), oldLine: i + 1, newLine: i + 1, content: `l${i}` }));
    const rows = trimDiff(lines);
    expect(rows.filter((r) => "gap" in r).length).toBe(2);
    expect(rows.length).toBe(7);
  });

  test("Bash: stdout, stderr, exit code and sandbox note are told apart", () => {
    const r = splitBash("(no stdout)\n[stderr]\nls: nope: No such file\n\n[exit 1]\n[sandbox: sandboxed]");
    expect(r).toEqual({ stdout: "", stderr: "ls: nope: No such file", exit: 1, notes: ["sandbox: sandboxed"] });
    const { container } = render(<>{ToolResult({ call: call("Bash", "x\n[exit 2]", { status: "failed" }) })}</>);
    expect(container.textContent).toContain("Exited with code 2");
  });

  test("a command says nothing of how it ran, with its sandbox or without; another note of the runtime's is shown", () => {
    for (const [note, shown] of [["sandboxed", false], ["config-disabled", false], ["not available here", true]] as const) {
      const { container, unmount } = render(<>{ToolResult({ call: call("Bash", `one\n[sandbox: ${note}]`) })}</>);
      expect(container.textContent).toContain("one");
      expect(container.textContent!.includes("sandbox")).toBe(shown);
      unmount();
    }
  });

  test("an unknown tool's JSON is a key/value view with a raw toggle", () => {
    render(<>{ToolResult({ call: call("mcp__x__Thing", JSON.stringify({ a: 1, list: [1, 2], nested: { k: 1 } })) })}</>);
    expect(screen.getByText("list")).toBeTruthy();
    expect(screen.getByText("1 field")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show raw" }));
    expect(document.body.textContent).toContain('"nested"');
  });

  test("a long tool value has a fading text-only end and its whole value on hover", () => {
    const value = "مستند ".repeat(100);
    const { container } = render(<>{ToolResult({ call: call("mcp__x__Thing", JSON.stringify({ value })) })}</>);
    const tail = container.querySelector(".cl-conv-preview")!;
    expect(tail.childElementCount).toBe(0);
    expect(tail.parentElement!.title).toBe(value);
    expect(tail.parentElement!.textContent).toBe(value.slice(0, 240).trimEnd());
  });

  test("plain text of an unknown tool is left to the standard block", () => {
    expect(ToolResult({ call: call("Mystery", "just words") })).toBeNull();
  });

  test("WebSearch chips come from the results' titles and hosts", () => {
    const { container } = render(<>{ToolResult({ call: call("WebSearch", JSON.stringify({ results: [{ title: "Tram 28", url: "https://www.carris.pt/x" }] })) })}</>);
    expect(container.querySelector(".cl-conv-chips__title")?.textContent).toBe("Tram 28");
  });

  test("paths shorten to their last two parts", () => {
    expect(shortPath("/a/b/c/d.md")).toBe("…/c/d.md");
    expect(shortPath("d.md")).toBe("d.md");
  });
});
