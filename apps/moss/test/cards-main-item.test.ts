// A card the app has no line of its own for (a plugin's OK, a confirm, a link, a change, an agent's call without a line) shows
// its title, the ONE thing it asks about and its buttons; every other row sits behind "Show everything this approves", whole.
// The "Always allow" sentence stays beside its button, in plain words (card-summary.ts `mainFieldNames`, `mainView`; sealed-pages.ts `ownCardPage`).
import { describe, expect, test } from "bun:test";
import { alwaysSentence, HELD_RERUN_NOTE, HELD_RUNS_NOTE, mainFieldNames, ruleSentence, summarize } from "../src/main/card-summary";
import { ownCardPage } from "../src/main/sealed-pages";
import { noInternetCard } from "../../../packages/core/src/local-model/card";

const LONG = "/private/var/folders/q2/p1t6rgxj5fj32g1dc7dmd49r0000gn/T/clv-ui-opFplT/user/.acceptance/story_of_egypt.md";
const options = [
  { id: "deny", kind: "deny" as const, label: "Deny" },
  { id: "always", kind: "approve" as const, label: "Always allow", remember: "always" as const },
  { id: "approve", kind: "approve" as const, label: "Approve" },
];
const base = { cardId: "card_x", token: "se_1", origin: "user", issuedAt: 0, expiresAt: null, options };
const text = (t: string) => ({ type: "text" as const, text: t });
const rows = (r: [string, string][]) => ({ type: "rows" as const, rows: r.map(([label, value]) => ({ label, value })) });

/** What shows before the control, and what sits inside it. */
const parts = (page: string) => {
  const open = page.indexOf("<details");
  const close = page.indexOf("</details>");
  const main = page.indexOf("<main");
  return {
    first: page.slice(main, open === -1 ? undefined : open),
    inside: open === -1 ? "" : page.slice(open, close),
    after: close === -1 ? "" : page.slice(close),
  };
};

const agentEdit = {
  title: text("An agent wants to edit files"),
  what: text("Edit"),
  computer: text("Delta"),
  source: rows([["Agent", "moss-code"], ["Started by", "You"], ["Folder", "home/work/docs-site"], ["The agent's title", `Edit ${LONG}`]]),
  paths: { type: "list" as const, items: [LONG] },
  rule: rows([["kind", "file"], ["target", LONG], ["bot", ""], ["computers", "Delta"]]),
};

describe("a card with no line of its own: the main item, the rest behind one control", () => {
  test("an agent's edit shows the title, the file (shortened, as a preview shortens it) and the buttons; the rows are behind the control", () => {
    const always = alwaysSentence({ fields: agentEdit, options }, undefined, "/Users/k")!;
    const page = ownCardPage({ ...base, fields: agentEdit, computer: "Delta", always });
    const { first, inside, after } = parts(page);
    expect(first).toContain("An agent wants to edit files");
    expect(first).toContain('data-name="paths"');
    expect(first).toContain("…(6 folders)/.acceptance/story_of_egypt.md");
    expect(first).not.toContain("clv-ui-opFplT");
    expect(first).toContain("Shortened here");
    for (const word of ["Started by", "moss-code", "docs-site", "The agent&#39;s title", "The agent's title"]) expect(first, word).not.toContain(word);
    expect(page).toContain("Show everything this approves");
    // Behind the control: the rows and the whole path, one press away.
    expect(inside).toContain("Started by");
    expect(inside).toContain("moss-code");
    expect(inside).toContain(`<li>${LONG}</li>`);
    expect(inside).toContain(`Edit ${LONG}`);
    // The always sentence stays outside the control, by its button, and the buttons keep their order.
    expect(first).not.toContain("class=\"always\"");
    expect(after.indexOf('class="always"')).toBeGreaterThanOrEqual(0);
    expect(after.indexOf('class="always"')).toBeLessThan(after.indexOf('data-option="deny"'));
    expect(after.indexOf('data-option="deny"')).toBeLessThan(after.indexOf('data-option="always"'));
    expect(after.indexOf('data-option="always"')).toBeLessThan(after.indexOf('data-option="approve"'));
  });

  test("nothing is dropped: every sealed word of the card is on the page", () => {
    const page = ownCardPage({ ...base, fields: agentEdit, computer: "Delta" });
    for (const word of ["An agent wants to edit files", "Edit", "Delta", "Agent", "moss-code", "Started by", "You", "Folder", "home/work/docs-site", "The agent&#39;s title", LONG]) expect(page, word).toContain(word);
  });

  test("a short main item is not cut and not repeated behind the control", () => {
    const page = ownCardPage({ ...base, fields: { title: text("Edit?"), paths: { type: "list", items: ["/a/b.md"] }, source: rows([["Agent", "x"]]) } });
    const { first, inside } = parts(page);
    expect(first).toContain("<li>/a/b.md</li>");
    expect(first).not.toContain("Shortened here");
    expect(inside).not.toContain("<li>/a/b.md</li>");
    expect(inside).toContain("Agent");
  });

  test("a long command is the main item cut to a preview's lines, and says so; the whole of it is behind the control", () => {
    const many = Array.from({ length: 20 }, (_, i) => `echo line ${i}`).join("\n");
    const page = ownCardPage({ ...base, fields: { title: text("Run a command?"), command: { type: "code", code: many }, risk: text("Writes files") } });
    const { first, inside } = parts(page);
    expect(first).toContain("echo line 0");
    expect(first).toContain("echo line 5");
    expect(first).not.toContain("echo line 6");
    expect(first.indexOf("Shortened here")).toBeGreaterThanOrEqual(0);
    expect(first.indexOf("Shortened here")).toBeLessThan(first.indexOf('data-name="command"'));
    // The warning is seen at first look, never behind the control.
    expect(first).toContain("Writes files");
    expect(inside).toContain("echo line 19");
    expect(inside).not.toContain("Writes files");
  });

  test("risk and reason stay in the first look on a card that holds files, and are not repeated behind the control", () => {
    const page = ownCardPage({ ...base, fields: { title: text("Share?"), paths: { type: "list", items: ["/Volumes/share/a.md"] }, risk: text("Give shell commands write access"), reason: text("The bot asked to edit it"), source: rows([["Agent", "x"]]) } });
    const { first, inside } = parts(page);
    expect(first).toContain("Give shell commands write access");
    expect(first).toContain("The bot asked to edit it");
    expect(inside).not.toContain("Give shell commands write access");
    expect(inside).not.toContain("The bot asked to edit it");
    expect(inside).toContain("Agent");
  });

  test("a short command is whole and not repeated behind the control", () => {
    const page = ownCardPage({ ...base, fields: { title: text("Run?"), command: { type: "code", code: "git status" }, risk: text("Reads") } });
    const { first, inside } = parts(page);
    expect(first).toContain("git status");
    expect(first).not.toContain("Shortened here");
    expect(inside).not.toContain("git status");
  });

  test("a long list of files shows its first few, says so, and is whole behind the control", () => {
    const items = Array.from({ length: 10 }, (_, i) => `/a/file${i}.md`);
    const page = ownCardPage({ ...base, fields: { title: text("Edit?"), paths: { type: "list", items } } });
    const { first, inside } = parts(page);
    expect(first).toContain("<li>/a/file0.md</li>");
    expect(first).not.toContain("file9.md");
    expect(first.indexOf("Shortened here")).toBeLessThan(first.indexOf('data-name="paths"'));
    expect(inside).toContain("<li>/a/file9.md</li>");
  });

  test("a link: its site and the whole link are the main item", () => {
    const page = ownCardPage({ ...base, fields: { title: text("Sign in?"), host: text("accounts.example.com"), command: { type: "code", code: "https://accounts.example.com/device?code=XYZ" }, source: text("example MCP server") } });
    const { first, inside } = parts(page);
    expect(first).toContain("accounts.example.com");
    expect(first).toContain("https://accounts.example.com/device?code=XYZ");
    expect(first).not.toContain("example MCP server");
    expect(inside).toContain("example MCP server");
  });

  test("a plugin's OK shows what it says it does; who wrote it is behind the control", () => {
    const page = ownCardPage({ ...base, fields: { title: text("word-count"), what: { type: "list", items: ["It runs code on your environments.", "Its code reaches no host."] }, source: text("Written by Someone") } });
    const { first, inside } = parts(page);
    expect(first).toContain("<li>It runs code on your environments.</li>");
    expect(first).toContain("<li>Its code reaches no host.</li>");
    expect(first).not.toContain("Written by Someone");
    expect(inside).toContain("Written by Someone");
  });

  test("a change card shows what it asks; its rows are behind the control", () => {
    const page = ownCardPage({ ...base, fields: { title: text("Delete this bot?"), what: text("Nova and its history go."), detail: rows([["Bot", "Nova"], ["Keeps", "nothing"]]) } });
    const { first, inside } = parts(page);
    expect(first).toContain("Nova and its history go.");
    expect(first).not.toContain("<dt>Keeps</dt>");
    expect(inside).toContain("<dt>Keeps</dt>");
  });

  test("the manager's start card: the title names the agent, what it asks is the main item, source and detail are formatted rows behind the control", () => {
    const fields = {
      title: text("Start Codex without a sandbox?"),
      what: text("This agent has no sandbox MOSS can count on here."),
      computer: text("Delta"),
      source: rows([["Agent's name", "Codex"], ["Started by", "You"], ["Folder", "home/work/docs-site"]]),
      detail: rows([["Why", "no sandbox"], ["Agent", "codex"], ["Version", "1.2.3"], ["Program", "/usr/local/bin/codex"]]),
    };
    // No line of the app's own (that is a tool call's): the card reads through its fields.
    expect(summarize({ kind: "change", fields, options })).toBeUndefined();
    expect(mainFieldNames((n) => n in fields)).toEqual(["what"]);
    const page = ownCardPage({ ...base, fields, computer: "Delta" });
    const { first, inside } = parts(page);
    expect(first).toContain("Start Codex without a sandbox?");
    expect(first).toContain("This agent has no sandbox MOSS can count on here.");
    expect(first).not.toContain("Started by");
    expect(first).not.toContain("/usr/local/bin/codex");
    // Behind the control, as labelled rows: never a block of JSON.
    for (const word of ["<dt>Agent&#39;s name</dt>", "<dt>Started by</dt>", "<dt>Folder</dt>", "<dt>Why</dt>", "<dt>Version</dt>", "<dt>Program</dt>", "/usr/local/bin/codex"]) expect(inside, word).toContain(word);
    // Not a call's input: its rows are headed "Details", while a tool call's input as code keeps "Everything it sends".
    expect(inside).toContain(">Details<");
    expect(inside).not.toContain("Everything it sends");
    expect(ownCardPage({ ...base, fields: { title: text("Run?"), what: text("mcp__x__Tool"), detail: { type: "code", code: "{}", language: "json" } } })).toContain(">Everything it sends<");
    expect(page).not.toContain("&quot;Program&quot;");
    expect(inside).not.toContain('{"');
  });

  test("a card with only a title and its place has no control: the head says it all", () => {
    const page = ownCardPage({ ...base, fields: { title: text("Raise Studio?"), computer: text("Studio") }, computer: "Studio" });
    expect(page).not.toContain("<details");
    expect(page).toContain("Raise Studio?");
  });

  test("the main item is chosen by the fields the card holds", () => {
    const names = (...have: string[]) => mainFieldNames((n) => have.includes(n));
    expect(names("title", "what", "paths", "command")).toEqual(["paths"]);
    expect(names("paths", "risk", "reason", "source")).toEqual(["paths", "risk", "reason"]);
    expect(names("command", "reason")).toEqual(["command", "reason"]);
    expect(names("title", "risk")).toEqual(["risk"]);
    expect(names("host", "command", "what")).toEqual(["host", "command"]);
    expect(names("what", "command", "detail")).toEqual(["command", "detail"]);
    expect(names("what", "detail", "source")).toEqual(["what"]);
    expect(names("detail", "source")).toEqual(["detail"]);
    expect(names("title", "computer")).toEqual([]);
  });
});

describe("the \"Always allow\" sentence is plain", () => {
  const rule = (kind: string, target: string, bot: string, computers: string) => ({ kind, target, bot, computers: computers.split("\n") });
  test("a session of the person's own is \"your own sessions\", and the paths are shortened as a preview shortens them", () => {
    const s = ruleSentence(rule("file", LONG, "", "Delta"), undefined, "/Users/k");
    expect(s).toBe("Always allow: edits to /private/var/…(6 folders)/.acceptance/story_of_egypt.md, for your own sessions, on Delta only.");
    expect(s).not.toContain("name no bot");
  });
  test("a file under the home reads as ~/…", () => {
    expect(ruleSentence(rule("file", "/Users/k/notes/a.md", "", "Delta"), undefined, "/Users/k")).toBe("Always allow: edits to ~/notes/a.md, for your own sessions, on Delta only.");
  });
  test("a bot's rule still names the bot and every environment", () => {
    expect(ruleSentence(rule("command", "git status", "alpha", "Delta\nStudio"), "Alpha", "/Users/k")).toBe("Always allow: this exact command (git status), in any folder, for Alpha, on Delta, Studio only.");
  });
  test("the sentence keeps the shape the acceptance run reads", () => {
    expect(ruleSentence(rule("tool", "Read", "", "Delta"))).toMatch(/Always allow: .* for \S.* on .* only\./);
  });
});

describe("a command the bot does not wait for", () => {
  const held = "Runs a shell command. The bot didn't wait for this: if you allow it, it gets a message and may run exactly this command once.";
  const bash = (tool: string, reason?: string) => ({ kind: "tool", bot: "alpha", fields: { title: text("Run a command?"), what: text(tool), detail: { type: "code" as const, code: JSON.stringify({ command: "git status" }) }, ...(reason === undefined ? {} : { reason: text(reason) }) } });
  test("its line carries the plain note at first look; an ordinary command has none", () => {
    const s = summarize(bash("Bash", held), "Alpha", "/Users/k")!;
    expect(s.note).toBe(HELD_RERUN_NOTE);
    expect(summarize(bash("PowerShell", held), "Alpha", "/Users/k")!.note).toBeDefined();
    expect(summarize(bash("Bash", "Runs a shell command."), "Alpha", "/Users/k")!.note).toBeUndefined();
    expect(summarize(bash("Bash"), "Alpha", "/Users/k")!.note).toBeUndefined();
  });
  test("one that runs by itself once allowed: the note says so, and the card shows the folder it runs in above the command", () => {
    const runs = "Runs a shell command. The bot didn't wait for this: if you allow it, it runs once, by itself, in the background, and the bot gets what it printed.";
    const card = { kind: "tool", bot: "alpha", fields: {
      title: text("Run a command?"), what: text("Bash"), command: { type: "code" as const, code: "make deploy" }, reason: text(runs),
      detail: { type: "rows" as const, rows: [{ label: "Working folder", value: "/Users/k/.moss/scratch/alpha" }] },
    } };
    const s = summarize(card, "Alpha", "/Users/k")!;
    expect(s.note).toBe(HELD_RUNS_NOTE);
    expect(s.note).toBe("The bot isn't waiting: allowing runs this once, in the background, and sends the bot what it printed.");
    expect(s.preview).toMatchObject({ kind: "lines", label: "In ~/.moss/scratch/alpha", lines: ["make deploy"] });
    // The folder row is one of the card's main items, beside the command (drawn as rows wherever the card is drawn).
    expect(mainFieldNames((n) => n in card.fields)).toEqual(["command", "detail", "reason"]);
  });
});

describe("a coding agent's card has a line of its own", () => {
  test("it reads like a tool card: who asks, the file the core resolved, and what Always would keep", () => {
    const card = { kind: "agent-permission", fields: { ...agentEdit, what: text("Edit"), detail: { type: "code" as const, code: JSON.stringify({ file_path: "/Users/k/a.md", old_string: "a", new_string: "b" }) }, paths: { type: "list" as const, items: ["/Users/k/a.md"] } }, options };
    const s = summarize(card, undefined, "/Users/k")!;
    expect(s).toMatchObject({ who: "This coding session", verb: "edit", target: "~/a.md" });
    expect(s.always).toBe("Always allow: edits to /private/var/…(6 folders)/.acceptance/story_of_egypt.md, for your own sessions, on Delta only.");
    expect(summarize({ ...card, bot: "alpha" }, "Alpha", "/Users/k")!.who).toBe("Alpha's agent");
  });
});

describe("a card MOSS can't answer from here (the engine's card about MOSS's own new key)", () => {
  test("no button is offered; one line says where it is answered, the command in code", () => {
    const fields = { title: text("Accept MOSS's new key on this environment?"), what: text("MOSS on this environment has a new answer key.") };
    const page = ownCardPage({ ...base, options: [{ id: "approve", kind: "approve", label: "Accept the new key" }, { id: "deny", kind: "deny", label: "Keep the old key" }], fields, notHere: "Answer it in MOSS Code on this environment, or run `moss device key reset moss` in a terminal." });
    const body = page.slice(page.indexOf("<main"));
    expect(body).not.toContain("seal-button");
    expect(body).not.toContain("Accept the new key");
    expect(body).toContain('data-state="not-here"');
    expect(body).toContain("Answer it in MOSS Code on this environment, or run <code>moss device key reset moss</code> in a terminal.");
    // The same card without it keeps its buttons.
    const plain = ownCardPage({ ...base, options: [{ id: "deny", kind: "deny", label: "Keep the old key" }], fields });
    expect(plain.slice(plain.indexOf("<main"))).toContain("seal-button");
  });
});

test("the no-internet card is its title, one plain sentence with no label, Wait and Allow, with nothing behind a control", () => {
  const card = noInternetCard("bot:juniper", "juniper", "LFM3-VL 2B");
  const page = ownCardPage({ ...base, fields: card.fields, options: card.options!, sentence: true });
  expect(page).toContain('<p class="ask">No internet. Use the local model instead?</p><p class="sub">LFM3-VL 2B answers until the connection is back.</p>');
  expect(page).not.toContain("<details");
  expect(page).not.toContain('class="fname"');
  expect(page.indexOf(">Wait<")).toBeLessThan(page.indexOf(">Allow<"));
});
