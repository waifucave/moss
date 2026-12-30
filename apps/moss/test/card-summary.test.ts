// The path cut of a card line (src/main/card-summary.ts, MOSS's copy of MOSS Code's): the separator is the path's own shape.
import { describe, expect, test } from "bun:test";
import { askHtml, ownCardPage, previewHtml } from "../src/main/sealed-pages";
import { shortenPath, summarize, underHome } from "../src/main/card-summary";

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

test("a long browser act says it is shortened and keeps the full act behind the disclosure", () => {
  const act = (code: string) => summarize({ kind: "tool", fields: {
    what: { type: "code", code: "Browser: click and type on example.test" },
    command: { type: "code", code },
  } })!;
  const prefix = 'Type "a" into the field "'.padEnd(110, "x");
  expect(act(prefix).shortened).toBe(false);
  for (const suffix of [" first", " second"]) {
    const s = act(prefix + suffix);
    expect(s.shortened).toBe(true);
    expect(previewHtml(s)).toContain("Shortened here.");
    expect(previewHtml(s, "ja")).toContain("ここでは省略しています");
    const html = ownCardPage({ cardId: "example", token: "", origin: "user", issuedAt: 0, expiresAt: null, options: [], summary: s,
      fields: { command: { type: "code", code: prefix + suffix } } });
    const details = html.indexOf('<details class="all">');
    expect(details).toBeGreaterThan(html.indexOf("Shortened here."));
    expect(html.slice(details, html.indexOf("</details>", details))).toContain(suffix);
  }
});

test("a long requested path counts missing characters without splitting a pair", () => {
  const file_path = "a".repeat(79) + "🌿more";
  const s = summarize({ kind: "tool", fields: {
    what: { type: "text", text: "Read" }, paths: { type: "code", code: "/notes" },
    detail: { type: "code", code: JSON.stringify({ file_path }) },
  } })!;
  expect(s.asked).toBe("a".repeat(79));
  expect(askHtml(s)).toContain("(5 more characters)");
  expect(askHtml(s, "ja")).toContain("ほか5文字");
  expect(s.shortened).toBe(true);
});
