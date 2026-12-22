// "Use moss in the terminal": the one marked line in a shell startup file, added once and taken out exactly. Pure rows over bytes.
import { describe, expect, test } from "bun:test";
import { addLine, fishCommand, hasLine, LINE_MARK, MADE_MARK, posixCommand, removeLine, shellKind } from "../../src/cli-path/startup-lines";

const HOME = "/home/p";
const CMD = posixCommand("/home/p/.moss/bin", HOME);
const b = (s: string): Buffer => Buffer.from(s, "utf8");

describe("the line", () => {
  test("names the folder under the home as $HOME/…, guards itself, and is marked", () => {
    expect(CMD).toBe('case ":$PATH:" in *":$HOME/.moss/bin:"*) ;; *) export PATH="$HOME/.moss/bin:$PATH" ;; esac');
    expect(fishCommand("/home/p/.moss/bin", HOME)).toBe('if not contains -- "$HOME/.moss/bin" $PATH; set -gx PATH "$HOME/.moss/bin" $PATH; end');
    expect(addLine(Buffer.alloc(0), CMD, false)!.toString()).toBe(`${CMD} ${LINE_MARK}\n`);
  });

  test("a folder outside the home is written in full, its quotes, $ and backticks escaped (a backtick is plain to fish)", () => {
    expect(posixCommand('/opt/a "b" $c `d`/bin', HOME)).toContain('"/opt/a \\"b\\" \\$c \\`d\\`/bin:$PATH"');
    expect(fishCommand('/opt/a "b" $c `d`/bin', HOME)).toContain('"/opt/a \\"b\\" \\$c `d`/bin"');
  });

  test("the shell's kind from its path", () => {
    expect(shellKind("/bin/zsh")).toBe("zsh");
    expect(shellKind("-bash")).toBe("bash");
    expect(shellKind("/opt/homebrew/bin/fish")).toBe("fish");
    expect(shellKind("/bin/dash")).toBe("sh");
    expect(shellKind("/bin/tcsh")).toBeUndefined();
    expect(shellKind(undefined)).toBeUndefined();
  });
});

describe("added once, removed exactly", () => {
  const cases: Record<string, string> = {
    "an ordinary file": "export A=1\n# keep me\nalias ll='ls -l'\n",
    "a file without a last newline": "export A=1\nalias x=y",
    "an empty file": "",
    "CRLF lines": "export A=1\r\nexport B=2\r\n",
    "a file with bytes that aren't UTF-8": "export N=\xff\xfe caf\u00e9\n",
    "blank lines at the end": "export A=1\n\n\n",
  };
  for (const [name, text] of Object.entries(cases)) {
    test(`${name}: every other byte untouched, the line there once, and the file as it was after removal`, () => {
      const before = name.includes("UTF-8") ? Buffer.from(text, "latin1") : b(text);
      const once = addLine(before, CMD, false)!;
      expect(once.subarray(0, before.length).equals(before)).toBe(true);
      expect(hasLine(once, CMD)).toBe(true);
      expect(addLine(once, CMD, false)).toBeUndefined();
      const r = removeLine(once, CMD);
      expect(r.removed).toBe(true);
      expect(r.emptyMade).toBe(false);
      expect(r.file.equals(before)).toBe(true);
    });
  }

  test("a line of another home, or one the person edited, is not MOSS's and stays", () => {
    const other = `${posixCommand("/home/p/.moss-dev/bin", HOME)} ${LINE_MARK}\n`;
    const edited = `${CMD} ${LINE_MARK} # mine now\n`;
    const text = b(`${other}${edited}`);
    expect(hasLine(text, CMD)).toBe(false);
    const r = removeLine(text, CMD);
    expect(r.removed).toBe(false);
    expect(r.file.equals(text)).toBe(true);
  });

  test("two copies of the line both go", () => {
    const line = `${CMD} ${LINE_MARK}\n`;
    const r = removeLine(b(`a\n${line}b\n${line}`), CMD);
    expect(r.file.toString()).toBe("a\nb\n");
  });

  test("a file MOSS made is empty after removal and says so; one the person had (even empty) doesn't", () => {
    const made = addLine(Buffer.alloc(0), CMD, true)!;
    expect(made.toString()).toBe(`${CMD} ${MADE_MARK}\n`);
    expect(removeLine(made, CMD)).toMatchObject({ removed: true, emptyMade: true });
    const theirs = addLine(Buffer.alloc(0), CMD, false)!;
    expect(removeLine(theirs, CMD)).toMatchObject({ removed: true, emptyMade: false });
    // Made by MOSS, then the person added a line: the file stays, with their line.
    const grown = Buffer.concat([made, b("export MINE=1\n")]);
    const r = removeLine(grown, CMD);
    expect(r.emptyMade).toBe(false);
    expect(r.file.toString()).toBe("export MINE=1\n");
  });
});
