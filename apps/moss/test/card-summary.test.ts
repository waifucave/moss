// The path cut of a card line (src/main/card-summary.ts, MOSS's copy of MOSS Code's): the separator is the path's own shape.
import { describe, expect, test } from "bun:test";
import { summarize, shortenPath, underHome } from "../src/main/card-summary";

describe("a long path", () => {
  test("a POSIX path is cut as before", () => {
    expect(shortenPath("/Users/me/Projects/some-very-long-client-name/another-long-folder/yet-another-folder/deep/a.md")).toBe("/Users/me/…(4 folders)/deep/a.md");
    expect(shortenPath("~/a/b.md")).toBe("~/a/b.md");
  });
  test("a long Windows path is cut on its own backslashes, by its shape and not this environment's", () => {
    const long = "C:\\Users\\me\\Projects\\some-very-long-client-name\\another-long-folder\\yet-another-folder\\.git\\modules\\x\\config";
    expect(shortenPath(long)).toBe("C:\\Users\\me\\…(4 folders)\\.git\\…(1 folder)\\x\\config");
    const unc = "\\\\fileserver\\share\\Projects\\some-very-long-client-name\\another-long-folder\\yet-another-folder\\deep\\a.md";
    expect(shortenPath(unc)).toBe("\\\\fileserver\\share\\…(4 folders)\\deep\\a.md");
    expect(shortenPath("~\\Projects\\some-very-long-client-name\\another-long-folder\\yet-another-folder\\deep\\a.md")).toBe("~\\Projects\\some-very-long-client-name\\…(2 folders)\\deep\\a.md");
    expect(shortenPath("C:\\Users\\me\\a.md")).toBe("C:\\Users\\me\\a.md");
    // A POSIX path is cut as before.
    expect(shortenPath("/Users/me/Projects/some-very-long-client-name/another-long-folder/yet-another-folder/deep/a.md")).toBe("/Users/me/…(4 folders)/deep/a.md");
  });
  test("a Windows home is replaced by ~ with its own separators", () => {
    expect(underHome("C:\\Users\\me\\Documents\\a.md", "C:\\Users\\me")).toBe("~\\Documents\\a.md");
    expect(underHome("C:\\Users\\me", "C:\\Users\\me\\")).toBe("~");
  });
});

test("a nested message and a recipient never share a preview", () => {
  const preview = (msg: unknown) => summarize({ kind: "tool", fields: { what: { type: "text", text: "Send" }, detail: { type: "code", language: "json", code: JSON.stringify({ msg }) } } })!.preview;
  expect(preview({ text: "Hello To · bob" })).not.toEqual(preview({ text: "Hello", to: "bob" }));
});
