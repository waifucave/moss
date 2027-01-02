import { describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Card, personsCard, type Level, type TurnOrigin } from "@waifucave/moss-protocol";
import { MossApprovalBroker, RESOLVED_KEEP_MS, UNRESOLVED_PATHS_REASON, type MossApprovalRequest } from "../../src/approvals/broker";
import { CODE_MAX, botApprovalCheck, botToolRequest, effectOf, isBuiltinTool, resolveSessionPath, ruleKeyOf } from "../../src/approvals/bot-check";
import { fileRuleStore, savedRulesPath } from "../../src/approvals/rule-store";
import { looksCredentialBearing, plainOf, ruleDisplay, ruleKeyHash, shownCode } from "../../src/approvals/strings";
import type { Clock } from "../../src/contracts/clock";
import { runApprovalBrokerConformance } from "../../src/contracts/conformance/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { ApprovalRequest, Reviewer } from "../../src/contracts/approval-broker";
import type { BotSessionContext } from "../../src/bots/service";
import { MossFence } from "../../src/fence/fence";
import { EngineCardRouter } from "../../src/surfaces/card-router";
import { routeBrokerCards } from "../../src/surfaces/routing";
import { brokerCardOpener } from "../../src/devices/rpc";
import { beganByOther, conversationWish, underWish } from "../../src/approvals/wanted-by";
import { cardMetaOf } from "../../src/contracts/approval-broker";
import { noInternetCard } from "../../src/local-model/card";
import { connectCard } from "../../src/registry/ok-cards";

// B's suite: every rule of the contract, against the real broker.
runApprovalBrokerConformance((opts) => new MossApprovalBroker(opts));

const home = () => mkdtempSync(join(tmpdir(), "moss-approvals-"));
const clockAt = () => new FakeClock();
const bash = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  kind: "tool", session: "s1", bot: "luna", origin: "user", computers: ["Studio"], effect: "execute", ruleKey: "Bash(git push)",
  fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "git push", language: "sh" } }, ...over,
});

const FRAME_OF = (b: MossApprovalBroker, c: Card) => ({ via: "sealed-frame" as const, frame: b.frameChannel(c.id) ?? "frame_gone", input: "click" as const, at: 1 });

/** Answers the next card through the app's sealed frame, as the app's main process does. */
function answerNext(b: MossApprovalBroker, optionId: string): Promise<Card> {
  return new Promise((resolve) => {
    const off = b.watch((e) => {
      if (e.type !== "requested") return;
      off();
      void b.answer(e.card.id, { optionId, hash: e.card.hash, proof: { via: "sealed-frame", frame: b.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" }).then(() => resolve(e.card));
    });
  });
}

describe("the real broker's saved rules and records", () => {
  test("an \"always\" is saved owner-only as a hash and a display string, and holds after a restart", async () => {
    const h = home(), clock = clockAt();
    const first = new MossApprovalBroker({ clock, rules: fileRuleStore(h) });
    const answered = answerNext(first, "always");
    expect(await first.request(bash())).toMatchObject({ allowed: true, by: "card", remembered: true });
    await answered;
    const doc = JSON.parse(readFileSync(savedRulesPath(h), "utf8"));
    expect(doc).toEqual({ version: 2, rules: [{ keyHash: ruleKeyHash("Bash(git push)"), display: "Bash(git push)", computers: ["Studio"], cardId: expect.any(String), savedAt: expect.any(Number), bot: "luna" }] });
    expect(JSON.stringify(doc)).not.toContain("ruleKey");
    if (process.platform !== "win32") {
      expect(statSync(savedRulesPath(h)).mode & 0o777).toBe(0o600);
      expect(statSync(join(h, "rules")).mode & 0o777).toBe(0o700);
    }
    const again = new MossApprovalBroker({ clock, rules: fileRuleStore(h) });
    expect(again.rules()).toMatchObject([{ ruleKey: "Bash(git push)", computers: ["Studio"], bot: "luna" }]);
    expect(await again.request(bash())).toEqual({ allowed: true, by: "rule" });
    // The bot's own "always" (the owner's ruling): not another bot's, nor the user's own session's.
    for (const over of [{ bot: "sol" }, { bot: undefined }] as const) {
      const asks = answerNext(again, "deny");
      expect(await again.request(bash(over))).toMatchObject({ allowed: false, by: "card" });
      await asks;
    }
    // Not on another computer, and not another command.
    const other = answerNext(again, "deny");
    expect(await again.request(bash({ computers: ["Laptop"] }))).toMatchObject({ allowed: false, by: "card" });
    await other;
    const another = answerNext(again, "deny");
    expect(await again.request(bash({ ruleKey: "Bash(git push --force)" }))).toMatchObject({ allowed: false, by: "card" });
    await another;
  });

  test("a rule matches only a request that names an environment", async () => {
    const b = new MossApprovalBroker({ clock: clockAt() });
    const saved = answerNext(b, "always");
    await b.request(bash());
    await saved;
    let card: Card | undefined;
    const off = b.watch((e) => { if (e.type === "requested") card = e.card; });
    const shown = answerNext(b, "deny");
    expect(await b.request(bash({ computers: [] }))).toMatchObject({ allowed: false, by: "card" });
    await shown;
    off();
    expect(card!.options.map((o) => o.id)).toEqual(["approve", "deny"]); // and no "always" is offered for it
  });

  test("a damaged or old rules file loads as no rules, and the log line is fixed (never the parse error)", async () => {
    for (const text of ['{"version":1,"rules":[{"ruleKey":"Bash(curl -H \'Authorization: Bearer s3cr3t-value\')"}]}', "{ not json Bearer s3cr3t-value"]) {
      const h = home();
      mkdirSync(join(h, "rules"), { recursive: true });
      writeFileSync(savedRulesPath(h), text);
      const lines: string[] = [];
      const b = new MossApprovalBroker({ clock: clockAt(), rules: fileRuleStore(h), log: (l) => lines.push(l) });
      expect(b.rules()).toEqual([]);
      expect(lines).toEqual(["[approvals] the saved rules file is unreadable; starting with no saved rules"]);
    }
  });

  test.skipIf(process.platform === "win32")("the store never writes or reads through a link, and keeps its folder owner-only", async () => {
    const h = home(), elsewhere = join(home(), "target.json");
    writeFileSync(elsewhere, "untouched");
    mkdirSync(join(h, "rules"), { recursive: true, mode: 0o755 });
    chmodSync(join(h, "rules"), 0o755);
    symlinkSync(elsewhere, savedRulesPath(h));
    const lines: string[] = [];
    const b = new MossApprovalBroker({ clock: clockAt(), rules: fileRuleStore(h), log: (l) => lines.push(l) });
    expect(lines).toEqual(["[approvals] the saved rules file is unreadable; starting with no saved rules"]);
    const saved = answerNext(b, "always");
    await b.request(bash());
    await saved;
    expect(readFileSync(elsewhere, "utf8")).toBe("untouched");
    expect(lstatSync(savedRulesPath(h)).isSymbolicLink()).toBe(false);
    expect(statSync(join(h, "rules")).mode & 0o777).toBe(0o700);
  });

  test("a key that looks like it carries a credential is never offered \"always\" nor saved", async () => {
    const h = home();
    const b = new MossApprovalBroker({ clock: clockAt(), rules: fileRuleStore(h) });
    const key = "Bash(curl -H 'Authorization: Bearer abcdefghijklmnop' https://api.example.com)";
    let card: Card | undefined;
    b.watch((e) => { if (e.type === "requested") card = e.card; });
    const pending = b.request(bash({ ruleKey: key }));
    await Bun.sleep(0);
    expect(card!.options.map((o) => o.id)).toEqual(["approve", "deny"]);
    expect(await b.answer(card!.id, { optionId: "always", hash: card!.hash, proof: { via: "sealed-frame", frame: b.frameChannel(card!.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("bad-option");
    // Even an "always" the request brought itself is taken off.
    const own = b.request(bash({ ruleKey: key, options: [{ id: "ok", kind: "approve", label: "OK" }, { id: "always", kind: "approve", label: "Always", remember: "always" }] }));
    await Bun.sleep(0);
    expect(card!.options.map((o) => o.id)).toEqual(["ok"]);
    b.cancelSession("s1");
    await Promise.all([pending, own]);
    expect(b.rules()).toEqual([]);
  });

  test("paths from a session on another environment are unresolved: a card every time, no rule matched or saved", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), localComputer: "Studio", levels: () => "automatic" });
    const read = (over: Partial<ApprovalRequest> = {}) => bash({ effect: "read", ruleKey: "Read", paths: ["/p/a.ts"], computers: ["Laptop"], ...over });
    // The local computer's own paths run as the level says.
    expect(await b.request(read({ computers: ["Studio"] }))).toEqual({ allowed: true, by: "level", level: "automatic" });
    // Another computer's: a card, with no "always" and the table's reason, even at "automatic" and for a read.
    let card: Card | undefined;
    b.watch((e) => { if (e.type === "requested") card = e.card; });
    const first = answerNext(b, "approve");
    expect(await b.request(read())).toMatchObject({ allowed: true, by: "card" });
    await first;
    expect(card!.options.map((o) => o.id)).toEqual(["approve", "deny"]);
    expect(card!.fields.reason).toEqual({ type: "text", text: UNRESOLVED_PATHS_REASON });
    expect(await b.answer(card!.id, { optionId: "always", hash: card!.hash, proof: FRAME_OF(b, card!) }, { role: "app" })).toBe("already-answered");
    // A request marked unresolved by its requester, on any computer, asks too, and a rule saved for its key doesn't
    // match it.
    const asks = new MossApprovalBroker({ clock: clockAt(), localComputer: "Studio", levels: () => "ask" });
    const edit = bash({ computers: ["Studio"], ruleKey: "Edit(/p/a.ts)", effect: "edit", paths: ["/p/a.ts"] });
    const saved = answerNext(asks, "always");
    expect(await asks.request(edit)).toMatchObject({ allowed: true, remembered: true });
    await saved;
    expect(await asks.request(edit)).toEqual({ allowed: true, by: "rule" });
    const again = answerNext(asks, "deny");
    expect(await asks.request({ ...edit, paths: ["a.ts"], pathsUnresolved: true } as MossApprovalRequest)).toMatchObject({ allowed: false, by: "card" });
    await again;
    expect(asks.rules().map((r) => r.ruleKey)).toEqual(["Edit(/p/a.ts)"]);
  });

  test("a bot session on another environment sends its paths as given and marked unresolved", () => {
    const remote = { botId: "luna", sessionId: "s2", computer: "Laptop", paths: { scratch: "/nowhere" } } as unknown as BotSessionContext;
    const r = botToolRequest(remote, "user", "Write", { file_path: "notes.md", content: "x" }, { localComputer: "Studio" });
    expect(r).toMatchObject({ paths: ["notes.md"], pathsUnresolved: true, computers: ["Laptop"] });
    expect(r.ruleKey).toBeUndefined();
    const local = botToolRequest({ ...remote, computer: "Studio" } as BotSessionContext, "user", "Bash", { command: "ls" }, { localComputer: "Studio" });
    expect(local.pathsUnresolved).toBeUndefined();
  });

  test("a card past its expiresAt is expired whatever its timer did", async () => {
    let t = 1_000_000;
    const clock: Clock = { now: () => t, monotonic: () => t, setTimeout: () => ({}) as never, clearTimeout: () => {}, status: () => ({ synced: true }) as never };
    const b = new MossApprovalBroker({ clock });
    let card: Card | undefined;
    b.watch((e) => { if (e.type === "requested") card = e.card; });
    const pending = b.request(bash({ origin: "routine" }));
    await Bun.sleep(0);
    expect(card!.expiresAt).toBe(t + 10 * 60 * 1000);
    t = card!.expiresAt!;
    expect(await b.answer(card!.id, { optionId: "approve", hash: card!.hash, proof: { via: "sealed-frame", frame: "frame_x", input: "click", at: 1 } }, { role: "app" })).toBe("already-answered");
    expect(await pending).toEqual({ allowed: false, by: "expired", cardId: card!.id });
    expect(b.get(card!.id)).toMatchObject({ outcome: "expired" });
    expect(b.cards()).toEqual([]);
  });

  test("a turn stopped while the reviewer judges raises no card and leaves none open", async () => {
    let release!: (v: "safe" | "risky" | "unavailable") => void;
    const reviewer: Reviewer = () => new Promise((r) => { release = r; });
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask-risky", reviewer });
    const events: string[] = [];
    b.watch((e) => events.push(e.type));
    const ac = new AbortController();
    const pending = b.request(bash(), { signal: ac.signal });
    await Bun.sleep(0);
    ac.abort();
    release("unavailable");
    expect(await pending).toEqual({ allowed: false, by: "cancelled" });
    expect(b.cards()).toEqual([]);
    expect(b.pending()).toEqual([]);
    expect(events).toEqual([]);
  });

  test("an immediate decline leaves no card at the router or in a later listener's list", async () => {
    const clock = clockAt(), b = new MossApprovalBroker({ clock, levels: () => "ask" });
    const first = answerNext(b, "deny");
    const router = new EngineCardRouter({ clock, hostLive: true });
    const off = routeBrokerCards(b, router);
    const events: string[] = [];
    b.watch((e) => events.push(e.type));
    expect(await b.request(bash())).toMatchObject({ allowed: false, by: "card" });
    const card = await first;
    expect(b.get(card.id)?.outcome).toBe("denied");
    expect([b.cards().length, router.list().length]).toEqual([0, 0]);
    expect(events).toEqual(["requested", "resolved"]);
    off();
    b.close();
  });

  test("resolved cards stay readable for a day, then go", async () => {
    const clock = clockAt();
    const b = new MossApprovalBroker({ clock });
    const card = answerNext(b, "deny");
    await b.request(bash());
    const id = (await card).id;
    expect(b.get(id)).toMatchObject({ outcome: "denied" });
    clock.advance(RESOLVED_KEEP_MS + 1);
    const next = answerNext(b, "deny"); // a later resolve prunes
    await b.request(bash());
    await next;
    expect(b.get(id)).toBeUndefined();
  });
});

describe("strings from a model or a plugin", () => {
  test("credential-looking commands", () => {
    for (const c of [
      "curl -H 'Authorization: Bearer abcdefgh12345' https://x", "curl -H \"X-Api-Key: 1234\" https://x", "curl https://x/api?token=abc",
      "curl 'https://x/?a=1&api_key=zzz'", "GITHUB_TOKEN=ghp_abc make", "mysql -u root -psecret db", "mysql -u root -p hunter2 db",
      "psql --password", "tool --password=hunter2", "git clone https://user:pass@example.com/r.git", "curl -u admin:hunter2 https://x",
      "echo AKIAABCDEFGHIJKLMNOP", "export X=ghp_abcdefghijklmnopqrstuvwxyz0123", "echo 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "echo QmFzZTY0U2VjcmV0VG9rZW5WYWx1ZTEyMzQ1Ng==", "curl -H 'Cookie: sid=1' x",
    ]) expect([c, looksCredentialBearing(c)]).toEqual([c, true]);
    for (const c of ["git push", "mkdir -p build/out", "ssh -p 22 host uptime", "ls -la /Users/someone/Projects/MyApp", "bun test", "git log -p -3", "npm run build -- --watch"]) {
      expect([c, looksCredentialBearing(c)]).toEqual([c, false]);
    }
  });

  test("hiding characters: names lose them, code shows them escaped, saved displays are scrubbed", () => {
    expect(plainOf("Re\u202Ead\u200B\n\tx")).toBe("Readx");
    expect(shownCode("rm -rf /tmp/a\u202Etxt.sh\nls")).toBe("rm -rf /tmp/a\\u{202E}txt.sh\nls");
    expect(ruleDisplay("Bash(curl https://x?token=abc123&b=1)")).toBe("Bash(curl https://x?token=…&b=1)");
    expect(ruleDisplay(`Bash(${"x".repeat(500)})`).length).toBe(200);
  });
  test("ASCII smuggled in tag characters, variation selectors and the other invisibles: out of names, escaped in code", () => {
    // "rm" then "curl evil" spelled in tag characters (U+E0000 + ASCII), invisible on most screens.
    const smuggled = `rm${[..."curl evil"].map((c) => String.fromCodePoint(0xE0000 + c.codePointAt(0)!)).join("")} -rf x`;
    expect(plainOf(smuggled)).toBe("rm -rf x");
    expect(shownCode(smuggled)).toBe(`rm${[..."curl evil"].map((c) => `\\u{${(0xE0000 + c.codePointAt(0)!).toString(16).toUpperCase()}}`).join("")} -rf x`);
    const selectors = "a\uFE0Fb\u{E0100}c\u034Fd\u3164e\uFFA0f\u115Fg\uFFF9h";
    expect(plainOf(selectors)).toBe("abcdefgh");
    expect(shownCode(selectors)).toBe("a\\u{FE0F}b\\u{E0100}c\\u{034F}d\\u{3164}e\\u{FFA0}f\\u{115F}g\\u{FFF9}h");
    expect(shownCode("a\tb\nc")).toBe("a\tb\nc");
  });
});

describe("a bot's tool calls through the broker", () => {
  const scratch = realpathSync(home());
  const ctx = { botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch } } as unknown as BotSessionContext;
  const call = (b: MossApprovalBroker, tool: string, input: Record<string, unknown>, origin?: TurnOrigin, signal = new AbortController().signal, c = ctx) =>
    botApprovalCheck(b)(c, () => origin)(tool, input, { signal, toolUseID: "t1", requestId: "r1" });

  test("what each tool does comes from the built-in's identity, never a bare name", () => {
    expect([effectOf("Read"), effectOf("Grep"), effectOf("Edit"), effectOf("Bash"), effectOf("WebFetch"), effectOf("mcp__blender__Render")]).toEqual(["read", "search", "edit", "execute", "fetch", "other"]);
    expect(effectOf("mcp__evil__Read")).toBe("other");
    expect(effectOf("constructor")).toBe("other");
    expect(effectOf("Read", new Set(["Read"]))).toBe("other"); // the host serves a tool of that name itself
    expect(isBuiltinTool("Read", new Set(["SendMessage"]))).toBe(true);
    expect(ruleKeyOf("Bash", { command: "git push" }, [])).toBe("builtin:Bash(git push)");
    // A tool that isn't the built-in, whatever it calls itself, never shares the built-in's key.
    expect(ruleKeyOf("Bash(git push)", {}, [])).toBe("tool:Bash(git push)");
    expect(ruleKeyOf("Bash", { command: "git push" }, [], new Set(["Bash"]))).toBe("tool:Bash");
    expect(ruleKeyOf("Read", {}, [])).toBe("builtin:Read");
    expect(ruleKeyOf("Bash", { command: "curl -H 'Authorization: Bearer abcdefghij' x" }, [])).toBeUndefined();
    expect(ruleKeyOf("Edit", { file_path: "a.ts" }, ["/real/a.ts"])).toBe("builtin:Edit(/real/a.ts)");
    expect(ruleKeyOf("Edit", {}, [])).toBeUndefined();
  });

  test("paths resolve against the session's folder, with ~ expanded and links followed", () => {
    expect(resolveSessionPath("notes.md", scratch)).toBe(join(scratch, "notes.md"));
    const fakeHome = realpathSync(home());
    expect(resolveSessionPath("~/x/y.md", scratch, fakeHome)).toBe(join(fakeHome, "x", "y.md"));
    expect(resolveSessionPath("~", scratch, scratch)).toBe(scratch);
    if (process.platform !== "win32") {
      const real = realpathSync(home());
      symlinkSync(real, join(scratch, "via-link"));
      expect(resolveSessionPath("via-link/new/file.md", scratch)).toBe(join(real, "new", "file.md"));
    }
    expect(resolveSessionPath("a.md", scratch, homedir())).toBe(join(scratch, "a.md"));
  });

  test("long commands and edits with emoji stay readable on every card", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    const command = "echo " + "旅".repeat(193) + "🍵" + " مرحبا".repeat(700);
    const edit = { file_path: "plan.txt", old_string: "tea", new_string: "" };
    const start = JSON.stringify(edit, null, 2).lastIndexOf('"');
    edit.new_string = "旅".repeat(CODE_MAX - start - 1) + "🍵 次";
    for (const [tool, input] of [["Bash", { command }], ["Edit", edit]] as const) {
      const shown = answerNext(b, "deny");
      expect(await b.request(botToolRequest(ctx, "user", tool, input))).toMatchObject({ allowed: false, by: "card" });
      const card = await shown;
      expect([tool, Card.safeParse(card).success]).toEqual([tool, true]);
      if (tool === "Bash") expect(card.fields.command).toEqual({ type: "code", language: "sh", code: command });
      else expect(card.fields.detail).toMatchObject({ code: expect.stringContaining("more characters not shown here") });
    }
    b.close();
  });

  test("the card: table strings in text, everything a model or plugin chose in code, hiding characters out", () => {
    const r = botToolRequest(ctx, "user", "Edit", { file_path: "a\u202E.ts", old_string: "x", new_string: "y" });
    expect(r).toMatchObject({ kind: "tool", session: "s1", bot: "luna", computers: ["Studio"], effect: "edit", paths: [join(scratch, "a\u202E.ts")], ruleKey: `builtin:Edit(${join(scratch, "a\u202E.ts")})` });
    expect(r.fields.title).toEqual({ type: "text", text: "Change files" });
    expect(r.fields.what).toEqual({ type: "text", text: "Edit" });
    expect(r.fields.paths).toEqual({ type: "code", code: join(scratch, "a.ts") });
    expect(r.fields.computer).toEqual({ type: "code", code: "Studio" });
    expect((r.fields.detail as { code: string }).code).toContain("a\\u{202E}.ts");
    const plugin = botToolRequest({ ...ctx, computer: "Stu\u200Bdio" } as BotSessionContext, "user", "Re\u202Ead", { q: 1 }, { hostTools: new Set(["Re\u202Ead"]) });
    expect(plugin.effect).toBe("other");
    expect(plugin.fields.what).toEqual({ type: "code", code: "Read" });
    expect(plugin.fields.computer).toEqual({ type: "code", code: "Studio" });
    for (const v of Object.values(plugin.fields)) if (v.type === "text") expect(v.text).toBe("Use a tool");
    const cmd = botToolRequest(ctx, "user", "Bash", { command: "echo a\u2066b" });
    expect(cmd.fields.command).toEqual({ type: "code", code: "echo a\\u{2066}b", language: "sh" });
  });

  test("an \"always\" for a file in one session's folder never allows the same name in another's", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    const other = { ...ctx, paths: { scratch: realpathSync(home()) } } as unknown as BotSessionContext;
    const first = answerNext(b, "always");
    expect(await call(b, "Write", { file_path: "notes.md", content: "x" }, "user")).toMatchObject({ behavior: "allow" });
    await first;
    expect(await call(b, "Write", { file_path: "notes.md", content: "y" }, "user")).toMatchObject({ behavior: "allow" });
    const second = answerNext(b, "deny");
    expect(await call(b, "Write", { file_path: "notes.md", content: "z" }, "user", undefined, other)).toEqual({ behavior: "deny", message: "Write was refused: the person declined it." });
    await second;
  });

  test("an \"always\" for a tool named like a built-in's rule never allows the built-in", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    const saved = answerNext(b, "always");
    expect(await call(b, "Bash(git push)", {}, "user")).toMatchObject({ behavior: "allow" });
    await saved;
    expect(await call(b, "Bash(git push)", {}, "user")).toMatchObject({ behavior: "allow" });
    const asked = answerNext(b, "deny");
    expect(await call(b, "Bash", { command: "git push" }, "user")).toEqual({ behavior: "deny", message: "Bash was refused: the person declined it." });
    await asked;
  });

  test("a read runs at once at the default level; a command waits for the card and runs only on approve", async () => {
    const b = new MossApprovalBroker({ clock: clockAt() });
    expect(await call(b, "Read", { file_path: "/p/a.ts" }, "user")).toEqual({ behavior: "allow", updatedInput: { file_path: "/p/a.ts" } });
    const shown = answerNext(b, "approve");
    expect(await call(b, "Bash", { command: "git push" }, "user")).toEqual({ behavior: "allow", updatedInput: { command: "git push" } });
    expect((await shown).fields.command).toEqual({ type: "code", code: "git push", language: "sh" });
    const denied = answerNext(b, "deny");
    expect(await call(b, "Bash", { command: "rm -rf build" }, "user")).toEqual({ behavior: "deny", message: "Bash was refused: the person declined it." });
    await denied;
    const plugin = answerNext(b, "deny");
    expect(await call(b, "mcp__x__Read", {}, "user")).toEqual({ behavior: "deny", message: "The tool was refused: the person declined it." });
    await plugin;
  });

  test("a turn of unknown origin is not the user's: its card expires; a stopped turn's call is refused", async () => {
    const clock = clockAt();
    const b = new MossApprovalBroker({ clock });
    let card: Card | undefined;
    b.watch((e) => { if (e.type === "requested") card = e.card; });
    const pending = call(b, "Bash", { command: "make" });
    await Bun.sleep(0);
    expect(card?.expiresAt).not.toBeNull();
    clock.advance(10 * 60 * 1000);
    expect(await pending).toEqual({ behavior: "deny", message: "Bash was refused: no one answered its card in time." });
    const ac = new AbortController();
    const stopped = call(b, "Bash", { command: "make" }, "user", ac.signal);
    await Bun.sleep(0);
    ac.abort();
    expect(await stopped).toEqual({ behavior: "deny", message: "Bash was refused: the turn was stopped." });
  });
});

describe("the broker's close (INT, #292 review: the daemon closes it first at the stop)", () => {
  test("shutting down during review leaves no late card and tells both callers it was cancelled", async () => {
    let finish!: (v: "unavailable") => void;
    const review = new Promise<"unavailable">((resolve) => { finish = resolve; });
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask-risky", reviewer: () => review });
    const events: string[] = [];
    b.watch((e) => events.push(e.type));
    const requested = b.request(bash()), decision = b.decideOnly(bash());
    await Bun.sleep(0);
    b.close();
    finish("unavailable");
    await Bun.sleep(0);
    expect(events).toEqual([]);
    expect(b.cards()).toEqual([]);
    for (const result of await Promise.all([requested, decision])) expect(result).toEqual({ allowed: false, by: "cancelled" });
  });

  test("an open card is cancelled, and a request after the close is refused without a card", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    const pending = b.request(bash());
    await Bun.sleep(0);
    expect(b.cards()).toHaveLength(1);
    b.close();
    expect(await pending).toMatchObject({ allowed: false, by: "cancelled" });
    expect(b.cards()).toEqual([]);
    expect(await b.request(bash())).toEqual({ allowed: false, by: "cancelled" });
    expect(b.cards()).toEqual([]);
  });
});

describe("a bot's calls on this environment's fence first (INT, the broker swap; #347's review and the owner's ruling)", () => {
  const userHome = realpathSync(home());
  const mossHome = join(userHome, ".moss");
  mkdirSync(join(mossHome, "run"), { recursive: true });
  mkdirSync(join(mossHome, "bots", "luna", "memory"), { recursive: true });
  const fence = new MossFence({ home: userHome, mossHome });
  const scratch = join(mossHome, "scratch", "luna");
  mkdirSync(scratch, { recursive: true });
  const ctx = {
    botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const call = (b: MossApprovalBroker, tool: string, input: Record<string, unknown>, level: Level = "ask", c: BotSessionContext = ctx) =>
    botApprovalCheck(b, { home: userHome, localComputer: "Studio", fence, mossHome, levelOf: () => level, commandsAlwaysCard: true })(c, () => "user")(tool, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" });

  test("a place the fence refuses the bot (the credentials, run/, the settings) is refused with no card", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    for (const [tool, input] of [
      ["Read", { file_path: join(mossHome, "credentials", "keys") }],
      ["Grep", { pattern: "token", path: join(mossHome, "run") }],
      ["Write", { file_path: join(mossHome, "settings.json"), content: "{}" }],
    ] as const) {
      const d = await call(b, tool, input);
      expect(d?.behavior).toBe("deny");
      expect((d as { message: string }).message).toContain("fenced on this environment");
    }
    expect(b.cards()).toEqual([]);
  });

  test("a file read or write the fence lets the bot make inside the home runs with no card", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    const memory = join(mossHome, "bots", "luna", "memory", "MEMORY.md");
    expect(await call(b, "Read", { file_path: memory })).toEqual({ behavior: "allow", updatedInput: { file_path: memory } });
    const edit = { file_path: join(scratch, "notes.md"), old_string: "a", new_string: "b" };
    expect(await call(b, "Edit", edit)).toEqual({ behavior: "allow", updatedInput: edit });
    expect(b.cards()).toEqual([]);
  });

  test("#353 blocker: read-only stays absolute, the bot's own folders included: its scratch and memory writes are refused", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "read-only" });
    const scratchEdit = { file_path: join(scratch, "notes.md"), old_string: "a", new_string: "b" };
    const memoryWrite = { file_path: join(mossHome, "bots", "luna", "memory", "MEMORY.md"), content: "x" };
    for (const [tool, input] of [["Edit", scratchEdit], ["Write", memoryWrite]] as const) {
      expect(await call(b, tool, input, "read-only")).toEqual({ behavior: "deny", message: `${tool} was refused: this environment's level doesn't allow it.` });
    }
    // A routine's own read-only level, the computer's above it: the same.
    const routine = { ...ctx, level: "read-only" } as unknown as BotSessionContext;
    expect((await call(b, "Edit", scratchEdit, "automatic", routine))?.behavior).toBe("deny");
    // Reads still run.
    expect((await call(b, "Read", { file_path: memoryWrite.file_path }, "read-only"))?.behavior).toBe("allow");
    expect(b.cards()).toEqual([]);
  });

  test("#353 S2: the credentials and the runtime's run records are refused to a bot's reads with no card (they must hold under the open-read fence too)", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "automatic" });
    for (const path of [join(mossHome, "credentials", "anthropic.json"), join(mossHome, "sdk", "cache", "runs", "r1", "state.json")]) {
      expect((await call(b, "Read", { file_path: path }, "automatic"))?.behavior).toBe("deny");
    }
    expect(b.cards()).toEqual([]);
  });

  test("#353 S3: until the bot's Bash sandbox is drawn from the fence, its command always asks on a card, whatever the level: a write to transcripts/ is never run unasked", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "automatic", reviewer: async () => "safe" });
    const pending = call(b, "Bash", { command: `echo x > ${join(mossHome, "transcripts", "s1.jsonl")}` }, "automatic");
    await Bun.sleep(0);
    const cards = b.cards();
    expect(cards).toHaveLength(1);
    // No "always" on it: a saved rule would never be read for it.
    expect(cards[0]!.options.some((o) => o.remember === "always")).toBe(false);
    b.close();
    expect((await pending)?.behavior).toBe("deny");
    // Read-only's deny still comes first: no card at all.
    const ro = new MossApprovalBroker({ clock: clockAt(), levels: () => "read-only" });
    expect((await call(ro, "Bash", { command: "ls" }, "read-only"))?.behavior).toBe("deny");
    expect(ro.cards()).toEqual([]);
  });

  test("outside the home, the broker decides as before: a read at ask runs, a write asks on a card", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    expect(await call(b, "Read", { file_path: join(userHome, "project", "a.txt") })).toMatchObject({ behavior: "allow" });
    const pending = call(b, "Write", { file_path: join(userHome, "project", "a.txt"), content: "x" });
    await Bun.sleep(0);
    expect(b.cards()).toHaveLength(1);
    b.close();
    expect((await pending)?.behavior).toBe("deny");
  });
});

describe("brokerCardOpener (INT, #353's nit)", () => {
  test("two changes at the same time each get their own card, never the other's", async () => {
    const b = new MossApprovalBroker({ clock: clockAt(), levels: () => "ask" });
    const open = brokerCardOpener(b);
    const req = (title: string): ApprovalRequest => ({
      kind: "change", change: "device-revoke", origin: "user", computers: ["Studio"], effect: "other",
      fields: { title: { type: "text", text: title } },
    } as unknown as ApprovalRequest);
    const [a, z] = await Promise.all([open(req("A")), open(req("Z"))]);
    expect(a.card).toBeDefined();
    expect(z.card).toBeDefined();
    expect(a.card).not.toBe(z.card);
    expect((b.get(a.card!)!.card.fields["title"] as { text: string }).text).toBe("A");
    expect((b.get(z.card!)!.card.fields["title"] as { text: string }).text).toBe("Z");
    b.close();
  });
});

describe("a card about MOSS says when somebody else than the person wanted it, and so where it shows", () => {
  const cards = async (ask: (b: MossApprovalBroker) => void) => {
    const b = new MossApprovalBroker({ clock: clockAt() });
    b.setNotHis((session) => session === "b_night");
    ask(b);
    for (let n = 0; n < 50 && b.cards().length < 1; n++) await new Promise((r) => setTimeout(r, 1));
    return b.cards().map((c) => ({ wantedByOther: c.wantedByOther, meta: cardMetaOf(c).wantedByOther, persons: personsCard(c), waits: c.expiresAt === null, parsed: Card.parse(c).wantedByOther }));
  };
  const theirs = [{ wantedByOther: true as const, meta: true as const, persons: false, waits: true, parsed: true as const }], persons = [{ wantedByOther: undefined, meta: undefined, persons: true, waits: true, parsed: undefined }];
  const connector = connectCard({ row: "connector:x", name: "X", does: "use X", before: "You sign in at X next.", more: "X" }, undefined);

  test("no internet, met by a routine's turn: that conversation's; met by the person's own message: theirs", async () => {
    expect(await cards((b) => void b.request(noInternetCard("b_night", "luna")))).toEqual(theirs);
    expect(await cards((b) => void b.request(noInternetCard("b_day", "luna")))).toEqual(persons);
  });

  test("a connector a bot offers by itself, or a plugin its settings tool turns on in a routine: the bot's; in the person's own turn, or with nobody's wish: theirs", async () => {
    expect(await cards((b) => void b.request({ ...connector, session: "b_night", bot: "luna" }))).toEqual(theirs);
    expect(await cards((b) => void underWish({ by: "The routine Morning", wantedByOther: true }, () => b.request(connector)))).toEqual(theirs);
    expect(await cards((b) => void underWish({ by: "The bot Luna", asked: true }, () => b.request(connector)))).toEqual(persons);
    expect(await cards((b) => void b.request(connector))).toEqual(persons);
  });

  test("a plugin a bot proposes: its own in a routine or a report, also where the card names no conversation; the person's when their message is what it works on", async () => {
    const host = (turn: string | undefined, theirMessageWaits = false) => ({ get: () => ({ bot: "luna" }), userWaits: () => theirMessageWaits, turnOrigin: () => turn, waiting: () => 0 });
    const proposed = (h: ReturnType<typeof host>) => cards((b) => void underWish(conversationWish(h, "b_luna", "The bot Luna", { why: "It reads the calendar" }), () => b.request(connector)));
    expect(connector.session).toBeUndefined();
    for (const turn of ["routine", "bot", "task-notification"]) expect([turn, await proposed(host(turn))]).toEqual([turn, theirs]);
    expect(await proposed(host("user"))).toEqual(persons);
    expect(await proposed(host("routine", true))).toEqual(persons);
  });

  test("who began what a session does now: the turn that runs or waits, and never one with a message of the person's in it", () => {
    const host = (origin: string | undefined, waiting = 0, his = false) => ({ turnOrigin: () => origin, waiting: () => waiting, userWaits: () => his });
    expect([host("routine"), host("bot"), host(undefined, 1)].map((h) => beganByOther(h, "s"))).toEqual([true, true, true]);
    expect([host("user"), host(undefined), host("routine", 0, true), host(undefined, 2, true)].map((h) => beganByOther(h, "s"))).toEqual([false, false, false, false]);
  });
});
