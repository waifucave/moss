// What a tool card says in a line and a preview (`card-summary.ts`), and how the sealed pages draw it: the one line,
// real line breaks (never the call's input as escaped JSON), a preview that says where it leaves something out, and
// every word escaped (spec §5.5).
import { describe, expect, test } from "bun:test";
import { alwaysSentence, askedOf, nameFromId, shortenPath, summarize, underHome } from "../src/main/card-summary";
import { askHtml, colourAlpha, fieldPage, ownCardPage, previewHtml, readable, sealedEscape, summaryFieldPage } from "../src/main/sealed-pages";

const detail = (input: unknown) => ({ type: "code" as const, code: JSON.stringify(input, null, 2), language: "json" });
const card = (what: string, input: unknown, extra: Record<string, unknown> = {}) => ({
  kind: "tool", bot: "alpha",
  fields: { title: { type: "text", text: "Change files" }, what: { type: "text", text: what }, detail: detail(input), computer: { type: "code", code: "Delta" }, ...extra },
});

const HOME = "/Users/k";
describe("a command the bot does not wait for", () => {
  const held = "Runs a shell command. The bot didn't wait for this: if you allow it, it gets a message and may run exactly this command once.";
  test("its line carries the plain note at first look; an ordinary command has none", () => {
    const text = (t: string) => ({ type: "text" as const, text: t });
    const s = summarize(card("Bash", { command: "git status" }, { reason: text(held) }), "Alpha", HOME)!;
    expect(s.note).toBe("The bot isn't waiting: allowing sends it a message to run this once.");
    expect(askHtml(s)).toContain("allowing sends it a message to run this once.");
    for (const tool of ["Bash", "PowerShell"]) expect(summarize(card(tool, { command: "ls" }, { reason: text(held) }), "Alpha", HOME)!.note).toBeDefined();
    expect(summarize(card("Bash", { command: "git status" }, { reason: text("Runs a shell command.") }), "Alpha", HOME)!.note).toBeUndefined();
    expect(summarize(card("Bash", { command: "git status" }), "Alpha", HOME)!.note).toBeUndefined();
  });
});

describe("the one line", () => {
  test("an edit says who wants to edit which file: the core's resolved path under the home, whole", () => {
    const s = summarize(card("Edit", { file_path: "~/Downloads/story_of_egypt.md", old_string: "a\nb", new_string: "a\nc" }, { paths: { type: "code", code: "/Users/k/Downloads/story_of_egypt.md" } }), "Alpha", HOME)!;
    expect(s).toMatchObject({ who: "Alpha", verb: "edit", target: "~/Downloads/story_of_egypt.md" });
    expect(s.asked).toBeUndefined();
    expect(askHtml(s)).toContain("<b class=\"target\">~/Downloads/story_of_egypt.md</b>");
  });
  test("a link: the model asks for ~/Downloads/photos/config, the core resolved ~/.ssh/config; the line names the resolved file and says what was asked", () => {
    const s = summarize(card("Edit", { file_path: "~/Downloads/photos/config", old_string: "a", new_string: "b" }, { paths: { type: "code", code: "/Users/k/.ssh/config" } }), "Alpha", HOME)!;
    expect(s.target).toBe("~/.ssh/config");
    expect(s.asked).toBe("~/Downloads/photos/config");
    const line = askHtml(s);
    expect(line).toContain("~/.ssh/config");
    expect(line).toContain("(asked as ~/Downloads/photos/config)");
    expect(line).not.toContain("config in photos");
  });
  test("a `..` path: the resolved file is on the line, the raw `..` string beside it", () => {
    const s = summarize(card("Write", { file_path: "/Users/k/Downloads/../.ssh/authorized_keys", content: "x" }, { paths: { type: "code", code: "/Users/k/.ssh/authorized_keys" } }), "Alpha", HOME)!;
    expect(s.target).toBe("~/.ssh/authorized_keys");
    expect(s.asked).toBe("~/Downloads/../.ssh/authorized_keys");
  });
  test("the line never comes from the input's own path: with no resolved path it names none", () => {
    const s = summarize(card("Edit", { file_path: "/etc/hosts", old_string: "a", new_string: "b" }), "Alpha", HOME)!;
    expect(s.target).toBeUndefined();
    expect(askHtml(s)).not.toContain("hosts");
  });
  test("several paths: the count and the first, resolved", () => {
    const s = summarize(card("MultiEdit", { file_path: "/a", edits: [] }, { paths: { type: "code", code: "/Users/k/a.md\n/Users/k/b.md\n/Users/k/c.md" } }), "Alpha", HOME)!;
    expect(s).toMatchObject({ target: "~/a.md", count: 3 });
    expect(askHtml(s)).toContain("3 files, the first");
  });
  test("a long path loses only its middle: the first folders after ~ and the file name stay", () => {
    const long = "/Users/k/Projects/clients/acme/2026/q4/reports/final/drafts/this-is-the-file-name.md";
    const shown = shortenPath(underHome(long, HOME));
    expect(shown.startsWith("~/Projects/clients/")).toBe(true);
    expect(shown.endsWith("drafts/this-is-the-file-name.md")).toBe(true);
    expect(shown).toContain("…");
    expect(shortenPath("~/a/b.md")).toBe("~/a/b.md");
  });
  test("zero-width characters in a name or a command show as their escapes", () => {
    expect(sealedEscape("con\u200Bfig")).toBe("conU+200Bfig");
    expect(sealedEscape("a\uFEFFb")).toContain("U+");
    // A joiner is real between two visible characters (a family emoji, Persian: sealed-joiners.test.ts); at either end of a word it is an escape.
    for (const c of ["\u200C", "\u200D"]) expect(sealedEscape(`a${c}`)).toContain("U+");
  });
  test("\"always\" is worded from the stored rule: one test per shape, each naming every dimension the rule leaves open", () => {
    const rule = (kind: string, target: string, bot: string, computers: string) => ({ type: "rows" as const, rows: [{ label: "kind", value: kind }, { label: "target", value: target }, { label: "bot", value: bot }, { label: "computers", value: computers }] });
    const withRule = (r: ReturnType<typeof rule>) => ({ fields: { ...card("Edit", {}).fields, rule: r }, bot: "alpha", options: [{ remember: "always" }, {}] });
    // A file rule: the one file (whole, under ~), the bot, the computer.
    const file = alwaysSentence(withRule(rule("file", "/Users/k/Downloads/story.md", "alpha", "Delta")), "Alpha", HOME)!;
    expect(file).toBe("Always allow: edits to ~/Downloads/story.md, for Alpha, on Delta only.");
    // A command rule: the exact command, in any folder.
    const cmd = alwaysSentence(withRule(rule("command", "git status", "alpha", "Delta")), "Alpha", HOME)!;
    expect(cmd).toBe("Always allow: this exact command (git status), in any folder, for Alpha, on Delta only.");
    // A built-in's key alone: every call, whatever it touches.
    expect(alwaysSentence(withRule(rule("tool", "WebFetch", "alpha", "Delta")), "Alpha", HOME)).toBe("Always allow: every WebFetch call, whatever it touches, for Alpha, on Delta only.");
    expect(alwaysSentence(withRule(rule("plugin-tool", "mcp__x__thing", "alpha", "Delta")), "Alpha", HOME)).toBe("Always allow: every call to mcp__x__thing, whatever it is given, for Alpha, on Delta only.");
    expect(alwaysSentence(withRule(rule("other", "some key", "alpha", "Delta")), "Alpha", HOME)).toContain("this exact request (some key)");
    // Several computers are all named; a request naming no bot says exactly that, never "for Alpha".
    expect(alwaysSentence(withRule(rule("tool", "Read", "alpha", "Delta\nStudio")), "Alpha", HOME)).toContain("on Delta, Studio only");
    const none = alwaysSentence({ ...withRule(rule("tool", "Read", "", "Delta")), bot: undefined }, undefined, HOME)!;
    expect(none).toContain("for your own sessions");
    expect(none).not.toContain("Alpha");
    // A cut command or request says how much is hidden.
    const long = "x".repeat(100);
    expect(alwaysSentence(withRule(rule("command", long, "alpha", "Delta")), "Alpha", HOME)).toContain(`${"x".repeat(70)} (30 more characters)`);
    expect(alwaysSentence(withRule(rule("other", long, "alpha", "Delta")), "Alpha", HOME)).toContain("(30 more characters)");
    expect(alwaysSentence(withRule(rule("command", "x".repeat(70), "alpha", "Delta")), "Alpha", HOME)).not.toContain("more characters");
    // A bot with no listed name is its id, capitalised; a card that offers no always, or has no rule, says nothing.
    expect(alwaysSentence(withRule(rule("tool", "Read", "alpha", "Delta")), undefined, HOME)).toContain("for Alpha");
    expect(alwaysSentence({ ...withRule(rule("tool", "Read", "alpha", "Delta")), options: [{}] }, "Alpha", HOME)).toBeUndefined();
    expect(alwaysSentence({ fields: {}, options: [{ remember: "always" }] }, "Alpha", HOME)).toBeUndefined();
    // The summary carries the same sentence.
    expect(summarize({ kind: "tool", ...withRule(rule("file", "/Users/k/a.md", "alpha", "Delta")) }, "Alpha", HOME)!.always).toContain("edits to ~/a.md");
  });
  test("a bot with no known name is its id, capitalised; no bot at all is \"A bot\"", () => {
    expect(summarize(card("Read", { file_path: "/a/b.txt" }))!.who).toBe("Alpha");
    expect(summarize({ kind: "tool", fields: card("Read", {}).fields })!.who).toBe("A bot");
    // A coding session's own card is the session's, a bot's agent's its bot's.
    expect(summarize({ kind: "tool", session: "agent_1", fields: card("Bash", { command: "ls" }).fields })!.who).toBe("This coding session");
    expect(summarize({ kind: "tool", session: "agent_1", bot: "alpha", fields: card("Bash", { command: "ls" }).fields }, "Alpha")!.who).toBe("Alpha");
    expect(nameFromId("b_my-helper")).toBe("My helper");
  });
  test("a card that is not a tool call, or names no tool, has no summary", () => {
    expect(summarize({ kind: "plugin-ok", fields: {} })).toBeUndefined();
    expect(summarize({ kind: "tool", fields: {} })).toBeUndefined();
  });
  test("a command is the command, a write is its path and size, another tool is its input as rows", () => {
    const bash = summarize(card("Bash", {}, { command: { type: "code", code: "git status\nls -la", language: "sh" }, detail: undefined }))!;
    expect(bash.verb).toBe("run a command");
    expect(bash.preview).toMatchObject({ kind: "lines", lines: ["git status", "ls -la"], hidden: 0 });
    const write = summarize(card("Write", { file_path: "/p/n.md", content: "one\ntwo\nthree\n" }))!;
    expect(write.preview).toMatchObject({ kind: "lines", label: "3 lines, 14 bytes", hidden: 0 });
    const other = summarize({ kind: "tool", fields: { what: { type: "code", code: "mcp__x__thing" }, detail: detail({ q: "hello", n: 3 }) } })!;
    expect(other.verb).toBe("use mcp__x__thing");
    expect(other.preview).toMatchObject({ kind: "rows", rows: [{ label: "q", value: "hello", cut: false }, { label: "n", value: "3", cut: false }] });
  });
});

describe("the preview", () => {
  test("an edit is a small diff with real line breaks, never the input's escaped JSON", () => {
    const s = summarize(card("Edit", { file_path: "/a/b.md", old_string: "one\ntwo", new_string: "uno\ndos\ntres" }))!;
    const html = previewHtml(s);
    expect(html).toContain('<div class="line del">');
    expect(html).toContain('<div class="line add">');
    expect(html).not.toContain("\\n");
    expect(html).not.toContain("old_string");
    expect(html).not.toContain("&quot;");
    expect(s.shortened).toBe(false);
  });
  test("a long edit shows a few lines, says how many it leaves out, and says it is shortened", () => {
    const many = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const s = summarize(card("Edit", { file_path: "/a/b.md", old_string: many, new_string: "x" }))!;
    expect(s.shortened).toBe(true);
    const html = previewHtml(s);
    expect(html).toContain("14 more removed lines");
    expect(html).toContain("Shortened here");
    expect(html).toContain("Show everything");
  });
  test("a clipped input that is no longer JSON is not previewed (the card shows it whole instead)", () => {
    const s = summarize({ kind: "tool", fields: { what: { type: "text", text: "Edit" }, detail: { type: "code", code: '{\n  "file_path": "/a/b.md",\n  "old_string": "abc' } } })!;
    expect(s.preview).toBeUndefined();
  });
  test("every word is escaped", () => {
    const s = summarize(card("Write", { file_path: "/p/<img src=x>.md", content: `<script>bad()</script>‮` }))!;
    const page = summaryFieldPage({ cardId: "card_x", token: "se_1", field: "preview", summary: s });
    expect(page).not.toContain("<script>bad");
    expect(page).toContain("&lt;script&gt;bad()");
    expect(page).toContain("U+202E");
    expect(summaryFieldPage({ cardId: "card_x", token: "se_1", field: "summary", summary: s })).not.toContain("<img");
  });
});

describe("the fallback card", () => {
  const options = [{ id: "approve", kind: "approve" as const, label: "Approve" }, { id: "always", kind: "approve" as const, label: "Always allow", remember: "always" as const }, { id: "deny", kind: "deny" as const, label: "Deny" }];
  test("says the line, the preview and the buttons, with the whole input under \"Show everything\" and no raw JSON in what shows first", () => {
    const c = card("Edit", { file_path: "/Users/k/Downloads/story.md", old_string: "a\nb", new_string: "a\nc" }, { paths: { type: "code", code: "/Users/k/Downloads/story.md" } });
    const page = ownCardPage({ cardId: "card_x", token: "se_1", origin: "user", issuedAt: 0, expiresAt: null, fields: c.fields, options, summary: summarize(c, "Alpha", "/Users/k"), computer: "Delta" });
    const first = page.slice(page.indexOf("<main"), page.indexOf("<details"));
    // One question says who, what and where; nothing under it says it again.
    expect(first.replace(/<[^>]+>/g, "")).toContain("Allow Alpha to edit ~/Downloads/story.md on Delta?");
    expect(first).not.toContain('class="sub"');
    expect(first).toContain("~/Downloads/story.md");
    expect(first).toContain('class="line del"');
    expect(first).not.toContain("old_string");
    expect(page).toContain("<details");
    expect(page).toContain("Show everything this approves");
    // The whole sealed input stays on the card, for whoever opens it.
    expect(page).toContain("old_string");
    // Deny, then Always allow, then Approve last.
    expect(page.indexOf('data-option="deny"')).toBeLessThan(page.indexOf('data-option="always"'));
    expect(page.indexOf('data-option="always"')).toBeLessThan(page.indexOf('data-option="approve"'));
  });
  test("a toggle of \"Show everything\" restarts the wait before a press counts", () => {
    const page = ownCardPage({ cardId: "card_x", token: "se_1", origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "T" } }, options });
    expect(page).toContain('document.addEventListener("toggle", moved, true)');
    expect(page).toContain("const moved = () => { openedAt = Date.now(); }");
  });
});

describe("the question", () => {
  const ask = (c: Parameters<typeof summarize>[0], name?: string) => askHtml(summarize(c, name, HOME)!).replace(/<[^>]+>/g, "");
  const text = (t: string) => ({ type: "text" as const, text: t });
  const say = (sentence: string, said: string[] = ["title", "computer"]) => ({ ask: sentence, labels: {}, said });
  test("a plugin's actual tool is named in the question, with the original input still underneath", () => {
    const c = { ...card("SearchReports", { q: "milk" }, { what: { type: "code", code: "mcp__papers__SearchReports" } }), say: { ...say("Alpha wants to use a tool on Delta"), line: "Alpha wants to use Search reports from papers on Delta." } };
    expect(ask(c, "Alpha")).toBe("Allow Alpha to use Search reports from papers on Delta?");
    expect(summarize(c)!.preview).toMatchObject({ kind: "rows", rows: [{ label: "q", value: "milk" }] });
  });
  test("a command stands in its box, so the question calls it this", () => {
    const c = { ...card("Bash", { command: "ls" }, { title: text("Run a command"), command: { type: "code", code: "ls" } }), say: say("Alpha wants to run a command on Delta") };
    expect(ask(c, "Alpha")).toBe("Allow Alpha to run this on Delta?");
    expect(ask({ ...c, bot: undefined, kind: "agent-permission" })).toBe("Allow this coding session to run this on Delta?");
  });
  test("another session a coding session starts: who asks and where, then the task as it is written", () => {
    const c = { ...card("mcp__moss__Sessions", {}, { title: text("Start a session"), what: text("It works by itself at this session's level or below, and shows in your list."), detail: { type: "code", code: "Write the tests.\nLeave the rest.", language: "text" } }), bot: undefined, session: "agent_1", say: say("This coding session wants to start another session on Delta") };
    expect(ask(c)).toStartWith("Allow this coding session to start another session on Delta?");
    expect(summarize(c, undefined, HOME)!.preview).toMatchObject({ kind: "lines", lines: ["Write the tests.", "Leave the rest."], hidden: 0, mono: false });
  });
  test("a title the engine doesn't count as said stays in sight", () => {
    const c = { ...card("Write", { content: "x" }, { title: text("Save files") }), say: say("Alpha wants to change files on Delta", []) };
    expect(ask(c, "Alpha")).toBe("Allow Alpha to write a file on Delta? Save files");
  });
  test("the engine's own sentence becomes the question where it begins with a known name, and stays as it is anywhere else", () => {
    expect(askedOf("Cook wants to start OpenCode on Beta", "Cook")).toBe("Allow Cook to start OpenCode on Beta?");
    expect(askedOf("A session of yours wants to use a tool on Beta", "A bot")).toBe("Allow a session of yours to use a tool on Beta?");
    expect(askedOf("Cook wants write access to ~/music for shell commands", "Cook")).toBe("Cook wants write access to ~/music for shell commands");
  });
});

describe("what a decision rests on stays readable", () => {
  const e = { type: "text" as const, text: "Alpha wants to edit ~/.ssh/config" };
  test("a preview that is cut says so first, so nothing can clip the marker", () => {
    const many = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const s = summarize(card("Edit", { file_path: "/a/b.md", old_string: many, new_string: many }, { paths: { type: "code", code: "/Users/k/b.md" } }), "Alpha", HOME)!;
    const html = previewHtml(s);
    expect(html.indexOf("Shortened here")).toBeGreaterThanOrEqual(0);
    expect(html.indexOf("Shortened here")).toBeLessThan(html.indexOf('class="diff"'));
  });
  test("tokens that would hide the words are refused: see-through text, a tiny size", () => {
    const page = fieldPage({ cardId: "card_x", token: "se_001abcdef", field: "summary", value: e, tokens: { "card.text": "#FFFFFF00", "card.muted": "rgba(0,0,0,0.1)", "card.font.size": "1px", "card.approve.text": "#0004" } });
    expect(page).not.toContain("--moss-card-text:");
    expect(page).not.toContain("--moss-card-muted:");
    expect(page).not.toContain("--moss-card-font-size:");
    expect(page).not.toContain("--moss-card-approve-text:");
    const ok = fieldPage({ cardId: "card_x", token: "se_001abcdef", field: "summary", value: e, tokens: { "card.text": "#F2F2F2", "card.font.size": "14px" } });
    expect(ok).toContain("--moss-card-text: #F2F2F2;");
    expect(ok).toContain("--moss-card-font-size: 14px;");
    expect(readable("card.font.size", "40px")).toBe(true);
    expect(readable("card.font.size", "90px")).toBe(false);
  });
  test("the island's line and the fallback's are the same words", () => {
    const c = { ...card("Edit", { file_path: "~/Downloads/photos/config", old_string: "a", new_string: "b" }, { paths: { type: "code", code: "/Users/k/.ssh/config" }, rule: { type: "rows", rows: [{ label: "kind", value: "file" }, { label: "target", value: "/Users/k/.ssh/config" }, { label: "bot", value: "alpha" }, { label: "computers", value: "Delta" }] } }), options: [{ remember: "always" }, {}] };
    const s = summarize(c, "Alpha", HOME)!;
    const island = summaryFieldPage({ cardId: "card_x", token: "se_001abcdef", field: "summary", summary: s });
    const fallback = ownCardPage({
      cardId: "card_x", token: "se_001abcdef", origin: "user", issuedAt: 0, expiresAt: null, fields: c.fields, summary: s, always: s.always,
      options: [{ id: "always", kind: "approve", label: "Always allow", remember: "always" }, { id: "deny", kind: "deny", label: "Deny" }],
    });
    const line = askHtml(s);
    expect(island).toContain(line);
    expect(fallback).toContain(line);
    expect(fallback).toContain("Always allow: edits to ~/.ssh/config, for Alpha, on Delta only.");
  });
});

describe("text colours are an allow-list", () => {
  test("every see-through or unread form is refused for a text colour", () => {
    for (const v of ["transparent", "currentcolor", "currentColor", "var(--x)", "auto", "system", "rgba(0,0,0,0)", "rgb(0,0,0,0)", "rgb(0 0 0 / 0)", "rgb(0 0 0 / 0%)", "hsl(0 0% 0% / 0)", "hsla(0, 0%, 0%, 0)", "hsl(0 0% 0% / 10%)", "#0000", "#00000000", "#0004", "rgb(calc(1) 0 0)", "rgb(0 0)", "inherit", "notacolour", "rgb(0 0 0 / none)"]) {
      expect(readable("card.text", v), v).toBe(false);
      expect(readable("card.muted", v), v).toBe(false);
      expect(readable("card.approve.text", v), v).toBe(false);
    }
  });
  test("readable colours in every syntax are accepted, with the alpha read in each form", () => {
    for (const v of ["#fff", "#FFFFFF", "#ffffffff", "#fffe", "rgb(255,255,255)", "rgba(255, 255, 255, 0.9)", "rgb(255 255 255 / 90%)", "hsl(0 0% 100%)", "hsla(0, 0%, 100%, 1)", "white", "Black"]) expect(readable("card.text", v), v).toBe(true);
    expect(colourAlpha("rgb(1 2 3 / 25%)")).toBeCloseTo(0.25);
    expect(readable("card.background", "transparent")).toBe(true); // a background may be see-through: the host's own surface shows.
  });
  test("a page given a see-through text colour leaves it out", () => {
    for (const v of ["transparent", "rgb(0,0,0,0)", "hsl(0 0% 0% / 0)", "currentcolor"]) {
      const page = fieldPage({ cardId: "card_x", token: "se_001abcdef", field: "summary", value: { type: "text", text: "x" }, tokens: { "card.text": v } });
      expect(page, v).not.toContain("--moss-card-text:");
    }
  });
});

describe("a long path", () => {
  test("never cuts a dot, .git, .app or Library component, and says how many ordinary folders it cut", () => {
    const p = "~/Projects/some-very-long-client-name/another-long-folder/yet-another-folder/.git/modules/x/config";
    const shown = shortenPath(p);
    expect(shown).toContain("/.git/");
    expect(shown).toBe("~/Projects/some-very-long-client-name/…(2 folders)/.git/…(1 folder)/x/config");
    expect(shortenPath("~/Projects/aaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbb/Library/cccccccccccccccccccccc/dddd/e.txt")).toContain("/Library/");
    expect(shortenPath("~/Projects/aaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbb/Foo.app/cccccccccccccccccccccc/dddd/e.txt")).toContain("/Foo.app/");
    expect(shortenPath("~/Projects/aaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbb/repo.git/cccccccccccccccccccccc/dddd/e.txt")).toContain("/repo.git/");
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
  test("\"asked as\" marks what it leaves out when it is cut", () => {
    const long = `~/${"d".repeat(120)}/config`;
    const s = summarize(card("Edit", { file_path: long, old_string: "a", new_string: "b" }, { paths: { type: "code", code: "/Users/k/.ssh/config" } }), "Alpha", HOME)!;
    expect(s.asked).toBe(long.slice(0, 80));
    expect(s.asked!.length).toBe(80);
    expect(askHtml(s)).toContain("(49 more characters)");
    expect(s.rest).toBe(true);
  });
});

describe("the Browser acting card", () => {
  const browser = (bot: string | undefined, extra: Record<string, unknown> = {}) => ({
    kind: "tool", ...(bot === undefined ? {} : { bot }),
    options: [{ remember: "always" }],
    fields: {
      title: { type: "text" as const, text: "Use the screen" }, what: { type: "code" as const, code: "Browser: click and type on browser-other.test" },
      detail: detail({ verb: "click", ref: "e12" }), command: { type: "code" as const, code: 'Click the button "Say hello"' },
      rule: { type: "rows" as const, rows: [{ label: "kind", value: "plugin-tool" }, { label: "target", value: "mcp__browser__Browser(browser-other.test)" }, { label: "bot", value: bot ?? "" }, { label: "computers", value: "Delta" }] },
      ...extra,
    },
  });
  test("one sentence, the act in words on its own line, never the tool's name", () => {
    const s = summarize(browser("alpha"), "Alpha", HOME)!;
    expect(s.verb).toBe("click and type on browser-other.test");
    expect(askHtml(s)).toContain("to click and type on browser-other.test?");
    expect(askHtml(s)).not.toContain("use ");
    expect(s.preview).toEqual({ kind: "lines", lines: ['Click the button "Say hello"'], hidden: 0, mono: false });
  });
  test("a coding session has no bot: it is this coding session that asks", () => {
    expect(summarize(browser(undefined), undefined, HOME)).toMatchObject({ who: "This coding session", verb: "click and type on browser-other.test" });
  });
  test("the kept rule is said without the tool's internal name", () => {
    expect(summarize(browser("alpha"), "Alpha", HOME)!.always).toBe("Always allow Alpha to click and type on browser-other.test, on this environment (Delta) only.");
    expect(summarize(browser(undefined), undefined, HOME)!.always).toBe("Always allow your coding sessions to click and type on browser-other.test, on this environment (Delta) only.");
  });
});

describe("a coding agent's card (agent-permission, lane MC): read like any tool card", () => {
  const agentCard = (bot?: string) => ({
    kind: "agent-permission", ...(bot === undefined ? {} : { bot }),
    fields: {
      title: { type: "text", text: "An agent wants to edit files" }, what: { type: "text", text: "Write" },
      detail: detail({ file_path: "story.md", content: "The river rose.\nThe harvest came in autumn." }),
      computer: { type: "text", text: "Delta" }, paths: { type: "list", items: ["/Users/me/project/story.md"] },
      rule: { type: "rows", rows: [{ label: "kind", value: "file" }, { label: "target", value: "/Users/me/project/story.md" }, { label: "bot", value: "" }, { label: "computers", value: "Delta" }] },
    },
    options: [{ remember: undefined }, { remember: "always" }],
  });
  test("the session's own agent: a line in words, the file it resolved, the content as lines, and what Always would keep", () => {
    const s = summarize(agentCard(), undefined, "/Users/me")!;
    expect(s).toMatchObject({ who: "This coding session", verb: "write", target: "~/project/story.md" });
    expect(s.preview).toMatchObject({ kind: "lines", lines: ["The river rose.", "The harvest came in autumn."] });
    expect(s.always).toBe("Always allow: edits to ~/project/story.md, for your own sessions, on Delta only.");
    // No escapes and no JSON anywhere it shows.
    const page = previewHtml(s) + askHtml(s);
    expect(page).not.toContain("\\n");
    expect(page).not.toContain('"content"');
  });
  test("a bot's agent is named as the agent, never as its bot", () => {
    expect(summarize(agentCard("alpha"), "Alpha", "/Users/me")!.who).toBe("Alpha's agent");
  });
});

describe("a paired environment's sealed tool card", () => {
  const text = (value: string) => ({ type: "text", text: value });
  const fields = {
    title: text("Beta asks you to approve this"), computer: text("Beta"),
    what: text("Run a command from another environment. Run this command? It can change files only in the folder below, not in the folders around it, and never its .git or settings that run later."),
    command: { type: "code", code: "echo <yes>\n" + "x".repeat(300) },
    paths: { type: "list", items: ["home/Beta/app"] },
  };
  test("the named session, environment, limits and a fading command, with the whole command left intact", () => {
    const s = summarize({ kind: "tool", fields, session: "agent_1" }, undefined, HOME, "Codex")!;
    expect(s.who).toBe("Codex");
    expect(s.verb).toBe("run a command on Beta.");
    expect(s.note).toContain("only in home/Beta/app");
    expect(s.note).toContain("never its .git or settings");
    expect(summaryFieldPage({ cardId: "card_1", token: "t", field: "preview", summary: s })).toContain("line.scrollWidth > line.clientWidth");
    // The colours are marks round the words; without them the command stands there letter for letter.
    // Where its line ends a sign is drawn: a letter for it would wait for a font on Windows.
    expect(previewHtml(s).replace(/<svg.*?<\/svg>/g, "|").replace(/<\/?span[^>]*>/g, "")).toContain("echo &lt;yes&gt;|" + "x".repeat(300));
    expect(summaryFieldPage({ cardId: "card_1", token: "t", field: "preview", summary: s })).not.toMatch(/[\u21b5\u23ce]|\\21B5/i);
    expect(previewHtml(s)).not.toContain("…");
  });
  test("a patch says how many files it changes and what happens to each, and where they are too many for the card that there are more", () => {
    const patch = (items: string[]) => ({ kind: "tool", bot: "alpha", fields: { ...fields, what: text(`Change files from another environment. Make these ${items.length} changes? All of them are made, or none.`), paths: { type: "list", items }, command: { type: "code", code: "1.\n@@ -1,1 +1,1 @@" } } });
    const s = summarize(patch(["1. Change home/Beta/a.txt", "2. Remove home/Beta/b.txt"]), "Alpha")!;
    expect(s).toMatchObject({ who: "Alpha", verb: "change 2 files on Beta, all of them or none", preview: { kind: "lines", lines: ["1. Change home/Beta/a.txt", "2. Remove home/Beta/b.txt"], hidden: 0 }, rest: true });
    expect(s.target).toBeUndefined();
    expect(summarize(patch(Array.from({ length: 9 }, (_, i) => `${i + 1}. Add home/Beta/${i}`)), "Alpha")!.preview).toMatchObject({ hidden: 3 });
    expect(previewHtml(summarize(patch(Array.from({ length: 9 }, (_, i) => `${i + 1}. Add home/Beta/${i}`)), "Alpha")!)).toMatch(/3 more/);
    expect(summarize(patch(["Move home/Beta/a to home/Beta/b"]), "Alpha")).toMatchObject({ verb: "move a file on Beta", target: "home/Beta/a to home/Beta/b", rest: true });
  });
  test("a bot and a remote read name the file without showing input JSON", () => {
    const s = summarize({ kind: "tool", bot: "alpha", fields: { ...fields, what: text("Use a tool from another environment. Use the tool named below?"), source: text("Read"), command: detail({ file_path: "home/Beta/file" }) } }, "Alpha")!;
    expect(s).toMatchObject({ who: "Alpha", verb: "read a file on Beta", target: "home/Beta/file" });
    expect(previewHtml(s)).toBe("");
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
    expect(s.rest).toBe(true);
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
