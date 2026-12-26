import { describe, expect, test } from "bun:test";
import { byLine, MAX_COLOURED, pieces } from "@waifucave/moss-plugin-sdk/code-colours";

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
    expect(kinds("git log --for-each # x", "sh")).toEqual([["call", "git"], ["string", "log"], ["string", "--for-each"], ["comment", "# x"]]);
  });

  test("a text with signs (Markdown): a heading, a list's sign, code within a line and an address; its words stay plain, and so does a sum's star", () => {
    expect(kinds("## How a price is made\n\n- Ask `notes/prices.md` and **them**\n  2. see [it](https://shop.example/a)", "md")).toEqual([["call", "## How a price is made"], ["keyword", "-"], ["string", "`notes/prices.md`"], ["keyword", "2."], ["string", "https://shop.example/a"]]);
    expect(kinds("two * three - one, #4\n***", "md")).toEqual([]);
    expect(kinds("```ts\nconst a = 1;\n```\n# After", "md")).toEqual([["string", "```ts\nconst a = 1;\n```"], ["call", "# After"]]);
    for (const text of ["", "```", "` a", "``` a\nb", "  - ", "# \n#", "[a](", "`".repeat(3_000), "- ".repeat(3_000), "\n".repeat(3_000)]) expect(pieces(text, "md")!.map((p) => p.text).join("")).toBe(text);
  });

  test("a Markdown's headings and strong words are strong, over a line's end too; a star of a sum and a name with lines in it are not", () => {
    const strong = (t: string) => pieces(t, "md")!.flatMap((p) => (p.strong ? [p.text] : []));
    expect(strong("# The hall\n- **Shut** the __door__, 2 ** 3 and a_b__c\n**not\nclosed**")).toEqual(["# The hall", "**Shut**", "__door__"]);
    expect(byLine(pieces("**a** b\n## c", "md")!)).toEqual([[{ text: "**a**", strong: true }, { text: " b" }], [{ text: "## c", is: "call", strong: true }]]);
  });

  test("a shell command: each command's own word, what it is given, variables and the shell's words, inside each other and over lines", () => {
    expect(kinds('for f in "$dir"/*; do echo $f | grep -c 3; done', "sh")).toEqual([["keyword", "for"], ["keyword", "in"], ["string", '"'], ["type", "$dir"], ["string", '"/*'], ["keyword", "do"], ["call", "echo"], ["type", "$f"], ["call", "grep"], ["string", "-c"], ["number", "3"], ["keyword", "done"]]);
    expect(kinds("T=$(git rev-parse a/b) FOO=1 bun run x > out.txt 2>&1", "sh")).toEqual([["call", "git"], ["string", "rev-parse"], ["string", "a/b"], ["string", "1"], ["call", "bun"], ["string", "run"], ["string", "x"], ["string", "out.txt"]]);
    expect(kinds('if [ -f a ]; then echo "in $(date +%s) \'x\'"; fi', "sh")).toEqual([["keyword", "if"], ["call", "["], ["string", "-f"], ["string", "a"], ["string", "]"], ["keyword", "then"], ["call", "echo"], ["string", '"in '], ["call", "date"], ["string", "+%s"], ["string", " 'x'\""], ["keyword", "fi"]]);
    expect(kinds("cat <<'EOF'\nls $x\nEOF\nls", "sh")).toEqual([["call", "cat"], ["string", "'EOF'"], ["string", "ls $x\nEOF"], ["call", "ls"]]);
    expect(kinds("export A=b; go() { ls; }; (cd x && make)", "sh")).toEqual([["keyword", "export"], ["string", "b"], ["call", "go"], ["call", "ls"], ["call", "cd"], ["string", "x"], ["call", "make"]]);
  });

  test("a line at a time, a string over several lines keeps its colour in each; nothing is lost where quotes and brackets never close", () => {
    const code = "git commit -m 'one\n\ntwo' && ls";
    expect(byLine(pieces(code, "sh")!)).toEqual([[{ text: "git", is: "call" }, { text: " " }, { text: "commit", is: "string" }, { text: " " }, { text: "-m", is: "string" }, { text: " " }, { text: "'one", is: "string" }], [], [{ text: "two'", is: "string" }, { text: " && " }, { text: "ls", is: "call" }]]);
    for (const c of ['echo "a $(b "c', "case x in a) go", ")) }} ;; <<", "$(".repeat(5_000), "a\\", "cat <<X\nnever"]) expect(pieces(c, "sh")!.map((p) => p.text).join("")).toBe(c);
  });

  test("a command for Windows' own shells wears the colours of any other", () => {
    for (const mark of ["powershell", "pwsh", "cmd"]) {
      const cut = pieces("cd shop; .\\start.cmd --port 4000", mark)!;
      expect(cut.filter((p) => p.is === "call").map((p) => p.text)).toEqual(["cd", ".\\start.cmd"]);
      expect(cut.map((p) => p.text).join("")).toBe("cd shop; .\\start.cmd --port 4000");
    }
    expect(pieces("$env:PORT = 4000; npm start", "powershell")!.filter((p) => p.is === "call").map((p) => p.text)).toEqual(["npm"]);
  });

  test("an unknown language, none, or a very long block stays plain", () => {
    expect(pieces("x = 1", "brainfog")).toBeUndefined();
    expect(pieces("x = 1", undefined)).toBeUndefined();
    expect(pieces("1".repeat(MAX_COLOURED + 1), "ts")).toBeUndefined();
  });
});
