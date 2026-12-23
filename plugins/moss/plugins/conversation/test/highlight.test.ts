import { describe, expect, test } from "bun:test";
import { MAX_COLOURED, pieces } from "@waifucave/moss-plugin-sdk/code-colours";

const kinds = (code: string, language: string) => (pieces(code, language) ?? []).flatMap((p) => (p.is ? [[p.is, p.text]] : []));

describe("colours in a code block", () => {
  test("the words are never changed: the pieces join back to the code", () => {
    const code = 'import { a } from "b"; // note\nconst n = 0x1f + 2.5;\n/* two\nlines */ function go(x: Thing) { return `${x}`; }\n';
    for (const language of ["ts", "python", "rust", "go", "swift", "sh", "sql", "json"]) expect(pieces(code, language)!.map((p) => p.text).join("")).toBe(code);
  });

  test("tells words, strings, numbers, calls, types and comments apart", () => {
    expect(kinds('const n = open("a//b", 12); // done', "ts")).toEqual([["keyword", "const"], ["call", "open"], ["string", '"a//b"'], ["number", "12"], ["comment", "// done"]]);
    expect(kinds("def go(self):  # why\n    return Thing(1)", "python")).toEqual([["keyword", "def"], ["call", "go"], ["keyword", "self"], ["comment", "# why"], ["keyword", "return"], ["type", "Thing"], ["number", "1"]]);
    expect(kinds("a.default = b['if']", "js")).toEqual([["string", "'if'"]]);
    expect(kinds("git log --for-each # x", "sh")).toEqual([["call", "git"], ["comment", "# x"]]);
    expect(kinds('for f in "$dir"/*; do echo $f | grep -c 3; done', "sh")).toEqual([["keyword", "for"], ["keyword", "in"], ["string", '"$dir"'], ["keyword", "do"], ["call", "echo"], ["type", "$f"], ["call", "grep"], ["number", "3"], ["keyword", "done"]]);
  });

  test("an unknown language, none, or a very long block stays plain", () => {
    expect(pieces("x = 1", "brainfog")).toBeUndefined();
    expect(pieces("x = 1", undefined)).toBeUndefined();
    expect(pieces("1".repeat(MAX_COLOURED + 1), "ts")).toBeUndefined();
  });
});
