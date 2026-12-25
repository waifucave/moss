// Which block of a reply can be run with one press: a line of shell, alone in its block, with nothing in it that doesn't show.
import { expect, test } from "bun:test";
import { shellLineAt } from "../src/index";

const block = (body: string, mark = "sh", fence = "```") => `${fence}${mark}\n${body}\n${fence}\n`;
const line = (text: string, windows = false) => shellLineAt(text, text.search(/`{3}|~{3}/), windows);

test("a line marked as shell is run as it stands", () => {
  for (const mark of ["sh", "bash", "zsh", "shell", "Bash", 'bash title="Setup"']) expect(line(block("bun install", mark))).toBe("bun install");
  expect(line(`Then:\n\n${block('cd "/w/a b" && bun test --filter x')}\nand look.`)).toBe('cd "/w/a b" && bun test --filter x');
  expect(line(block("echo '```'", "sh", "~~~"))).toBe("echo '```'");
  expect(line(block("echo größe → 5"))).toBe("echo größe → 5");
  expect(line("```sh\r\nls\r\n```\r\n")).toBe("ls");
});

test("in a list or a quotation it is the line alone", () => {
  expect(line("1. First:\n\n   ```sh\n   bun install\n   ```\n")).toBe("bun install");
  expect(line("- ```sh\n  bun install\n  ```\n")).toBe("bun install");
  expect(line("> ```sh\n> bun install\n> ```\n")).toBe("bun install");
  expect(line(block("> out.txt echo x"))).toBe("> out.txt echo x");
});

test("another language, several lines, an empty one or a block still open has none", () => {
  for (const text of [block("ls", "ts"), block("ls", ""), block("$ ls", "console"), block("ls\npwd"), block("cd x &&\\\nls"), block(""), block("  "), "```sh\nls", "```sh\nls\n``", "`ls`"]) expect(line(text)).toBeUndefined();
  expect(shellLineAt(block("ls"), 3)).toBeUndefined();
  expect(shellLineAt("", 0)).toBeUndefined();
});

test("a line that holds what doesn't show has none", () => {
  for (const hidden of ["\u200b", "\u202e", "\u00a0", "\u3164", "\u0007", "\u001b[8m", "\t", "\ufe0f", "\u2028", "\u{e0041}"]) expect(line(block(`ls ${hidden}x`))).toBeUndefined();
  expect(line(block("x".repeat(4_001)))).toBeUndefined();
});

test("Windows' own shells only where the environment is a Windows one", () => {
  expect(line(block("Get-ChildItem", "powershell"))).toBeUndefined();
  expect(line(block("Get-ChildItem", "powershell"), true)).toBe("Get-ChildItem");
  expect(line(block("npm test", "bash"), true)).toBe("npm test");
});
