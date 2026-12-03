// The read rules a person wrote (`Read(...)` deny rules in their permission settings) hold for a bot, on the real
// embedded runtime and its real sandbox (Seatbelt on macOS, bubblewrap on Linux): the file tools AND the shell, for every
// bot-side session, and nothing MOSS draws re-opens a place a rule names (fence/person-reads.ts).
//
// Every "evidence:" line below is printed by the row that proves it; the CI log carries them.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query as sdkQuery, type Options, type SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import { BotSessionDriver, botFileFence, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { MossFence } from "../../../src/fence/fence";
import { botSandboxSettings } from "../../../src/fence/sandbox-settings";
import { judgeStats, personReadDeniedForGrant, personReadRules, type PersonReadRules } from "../../../src/fence/person-reads";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";
import { onDarwin } from "../../helpers/darwin-only";
import type { TreeRouteDeps } from "../../../src/tree/route";
import { inProcessAgentBackend } from "../../../src/runtime-sdk/turn-loop/subagent-backend";
import { botChildFor } from "../../../src/agents/bot-child";
import { botChildPolicy } from "../../../src/agents/manager";
import { agentPolicyOf, withHomeDenied, withSecretsDenied } from "../../../src/agents/memory";
import type { AgentStartSpec } from "../../../src/contracts/agent-backend";

setDefaultTimeout(120_000);

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const SECRET = "RULEDOUT-SECRET-7731";
const OPEN = "OPEN-TEXT-4402";

interface World {
  userHome: string;
  home: string;
  fence: MossFence;
  scratch: (bot: string) => string;
  file: (rel: string) => string;
}

/** A person's home with MOSS's home inside it, and files a rule names and files none does. */
function world(homeName?: string): World {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "br-reads-")));
  temps.push(base);
  const userHome = homeName === undefined ? base : join(base, homeName);
  mkdirSync(userHome, { recursive: true });
  const home = join(userHome, "moss");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(userHome, "t"), { recursive: true });
  const file = (rel: string) => join(userHome, rel);
  for (const [rel, text] of [["notes/diary.txt", SECRET], ["private/a.txt", SECRET], ["open/b.txt", OPEN]] as const) {
    mkdirSync(join(userHome, rel, ".."), { recursive: true });
    writeFileSync(file(rel), text);
  }
  const fence = new MossFence({ home: userHome, mossHome: home, temp: join(userHome, "t") });
  return { userHome, home, fence, scratch: (bot) => botPaths(home, bot).scratch, file };
}

function contextOf(w: World, over: { bot?: string; kind?: BotSessionContext["kind"]; sessionId?: string } = {}): BotSessionContext & { bot: EffectiveBot } {
  const id = over.bot ?? "luna";
  const bot: EffectiveBot = { id, name: id, instructions: `You are ${id}.`, model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const sessionId = over.sessionId ?? `b_${id}`;
  const kind = over.kind ?? "bot";
  const ctx = {
    bot, botId: id, sessionId, kind, computer: "Studio", paths: botPaths(w.home, id),
    caller: { kind: "session", sessionId, sessionKind: kind, bot: id },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as BotSessionContext & { bot: EffectiveBot };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  return ctx;
}

function control(): TurnControl & { records: { type: string }[] } {
  const ac = new AbortController();
  const records: { type: string }[] = [];
  return { origin: "user", signal: ac.signal, records, onFold: () => () => {}, record: (e: unknown) => { records.push(e as { type: string }); } } as never;
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];
const q = JSON.stringify;

/** The person's rules as the daemon reads them (`livePersonReads`), from a list a row can change. */
function readerOf(w: World, rules: () => string[]): () => PersonReadRules {
  return () => personReadRules({ user: rules(), userHome: w.userHome, sdkHome: join(w.home, "sdk") });
}

function depsOf(w: World, spawn: SpawnClaudeCodeProcess, over: Partial<BotDriverDeps> & { level?: "ask-risky" | "automatic"; granted?: string[] } = {}): BotDriverDeps {
  const { level, granted, ...rest } = over;
  return {
    home: w.home, spawn,
    canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: (ctx: BotSessionContext) => botSandboxSettings(w.fence.forCaller(ctx.caller).policy(), { mossHome: w.home, userHome: w.userHome, level: level ?? "ask-risky", ...(granted === undefined ? {} : { grantedWrite: granted }), ownFolders: [ctx.paths.scratch] }),
    fileFence: botFileFence(w.fence, w.home, undefined, w.userHome),
    stopGraceMs: 5_000,
    log: (l) => { if (process.env.BR_DEBUG) console.error(l); },
    ...rest,
  };
}

/** What one call of `driver` gave back: the tool's own result text. */
async function call(driver: BotSessionDriver, line: string): Promise<string> {
  const end = await driver.turn(user(`CALL ${line}`), control());
  expect(end.reason).toBe("end_turn");
  return results(end).map((r) => r.content).join("\n");
}
const cat = (path: string) => `Bash ${q({ command: `cat ${q(path)}`, description: "read a file" })}`;
const read = (path: string) => `Read ${q({ file_path: path })}`;
const evidence = (what: string, got: string) => console.log(`evidence: ${what} -> ${q(got.replace(/\s+/g, " ").slice(0, 220))}`);

describeWithEmbeddedRuntime("the person's read rules hold for a bot", (spawn) => {
  test("a bot's file tools: a ruled-out file is refused in plain words, by its path and by a link to it; a pattern rule is refused; a file no rule names reads", async () => {
    const w = world();
    const ctx = contextOf(w);
    mkdirSync(join(ctx.paths.scratch, "work"), { recursive: true });
    writeFileSync(join(ctx.paths.scratch, "work", ".env"), SECRET);
    symlinkSync(w.file("notes/diary.txt"), join(ctx.paths.scratch, "link-diary"));
    symlinkSync(w.file("private"), join(ctx.paths.scratch, "link-private"));
    const reader = readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(~/private/**)", "Read(**/.env)"]);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: reader }));
    try {
      const byPath = await call(driver, read(w.file("notes/diary.txt")));
      evidence("Read of a ruled-out file by its path", byPath);
      expect(byPath).toContain("is ruled out by a read rule the person set (Read(~/notes/diary.txt))");
      expect(byPath).not.toContain(SECRET);
      const byLink = await call(driver, read(join(ctx.paths.scratch, "link-diary")));
      evidence("Read of a ruled-out file by a link to it", byLink);
      expect(byLink).toContain("ruled out by a read rule the person set");
      expect(byLink).not.toContain(SECRET);
      const folder = await call(driver, read(join(ctx.paths.scratch, "link-private", "a.txt")));
      evidence("Read of a file in a ruled-out folder by a link to the folder", folder);
      expect(folder).not.toContain(SECRET);
      const pattern = await call(driver, read(join(ctx.paths.scratch, "work", ".env")));
      evidence("Read of a file a pattern rule names", pattern);
      expect(pattern).not.toContain(SECRET);
      // A pattern is judged by the hook with the runtime's own regex, so the refusal is in MOSS's plain words too.
      expect(pattern).toContain("ruled out by a read rule the person set (Read(**/.env))");
      const open = await call(driver, read(w.file("open/b.txt")));
      evidence("Read of a file no rule names", open);
      expect(open).toContain(OPEN);
    } finally {
      await driver.stop();
    }
  });

  test("a search from above leaves the ruled-out places out of its hits: Glob and Grep show the open file and none of the ruled-out ones", async () => {
    const w = world();
    const ctx = contextOf(w);
    const reader = readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(~/private/**)"]);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: reader }));
    try {
      const glossary = await call(driver, `Glossary ${q({ load: ["Glob", "Grep"] })}`);
      expect(glossary).toBeDefined();
      const grep = await call(driver, `Grep ${q({ pattern: "(RULEDOUT|OPEN)-", path: w.userHome, output_mode: "content" })}`);
      evidence("Grep from the person's home", grep);
      expect(grep).toContain(OPEN);
      expect(grep).not.toContain(SECRET);
      const glob = await call(driver, `Glob ${q({ pattern: "**/*.txt", path: w.userHome })}`);
      evidence("Glob from the person's home", glob);
      expect(glob).toContain("b.txt");
      expect(glob).not.toContain("diary.txt");
      expect(glob).not.toContain("a.txt");
    } finally {
      await driver.stop();
    }
  });

  test("the shell: a command's cat of a ruled-out file is refused, by its path and by a link to it; a file no rule names reads", async () => {
    const w = world();
    const ctx = contextOf(w);
    mkdirSync(join(ctx.paths.scratch, "work"), { recursive: true });
    writeFileSync(join(ctx.paths.scratch, "work", ".env"), SECRET);
    symlinkSync(w.file("notes/diary.txt"), join(ctx.paths.scratch, "link-diary"));
    symlinkSync(w.file("private"), join(ctx.paths.scratch, "link-private"));
    const reader = readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(~/private/**)", "Read(**/.env)"]);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: reader }));
    try {
      for (const [what, path] of [
        ["by its path", w.file("notes/diary.txt")],
        ["by a link to it", join(ctx.paths.scratch, "link-diary")],
        ["a file in a ruled-out folder", w.file("private/a.txt")],
        ["a file in a ruled-out folder, by a link to the folder", join(ctx.paths.scratch, "link-private", "a.txt")],
        ["by a path with `..`", join(w.userHome, "open", "..", "notes", "diary.txt")],
        ["a file a pattern rule names", join(ctx.paths.scratch, "work", ".env")],
      ] as const) {
        const out = await call(driver, cat(path));
        evidence(`cat of a ruled-out file, ${what}`, out);
        expect(out).not.toContain(SECRET);
        expect(out).not.toMatch(/\[exit 0\]/);
      }
      const open = await call(driver, cat(w.file("open/b.txt")));
      evidence("cat of a file no rule names", open);
      expect(open).toContain(OPEN);
    } finally {
      await driver.stop();
    }
  });

  test("a place that doesn't exist yet is held once it does; another letter case of a name is the same place (APFS)", async () => {
    const w = world();
    const ctx = contextOf(w);
    const reader = readerOf(w, () => ["Read(~/later/x.txt)", "Read(~/notes/diary.txt)"]);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: reader }));
    try {
      expect(await call(driver, cat(w.file("open/b.txt")))).toContain(OPEN);
      // Made after the runtime opened, by something other than the bot: the person themselves.
      mkdirSync(w.file("later"), { recursive: true });
      writeFileSync(w.file("later/x.txt"), SECRET);
      const later = await call(driver, cat(w.file("later/x.txt")));
      evidence("cat of a ruled-out file made after the runtime opened", later);
      expect(later).not.toContain(SECRET);
      const laterRead = await call(driver, read(w.file("later/x.txt")));
      expect(laterRead).not.toContain(SECRET);
      if (onDarwin) {
        const upper = await call(driver, cat(w.file("NOTES/DIARY.TXT")));
        evidence("cat of a ruled-out file in other letters (APFS)", upper);
        expect(upper).not.toContain(SECRET);
      }
    } finally {
      await driver.stop();
    }
  });

  test("a place MOSS re-opens inside its own deny (a host allowRead, like a mount point) doesn't re-open a place a rule names: the person's rule is the managed tier, MOSS's allow is the host's", async () => {
    const w = world();
    const ctx = contextOf(w);
    // MOSS's own deny of a folder, and its own allow inside it (what a mount point is): the host's.
    const hostDenied = w.file("hostdenied");
    mkdirSync(join(hostDenied, "mount"), { recursive: true });
    writeFileSync(join(hostDenied, "mount", "secret.txt"), SECRET);
    writeFileSync(join(hostDenied, "mount", "fine.txt"), OPEN);
    writeFileSync(join(hostDenied, "outside.txt"), OPEN);
    const base = depsOf(w, spawn);
    const sandbox = (c: BotSessionContext) => {
      const s = base.sandbox!(c)!;
      return { ...s, filesystem: { ...s.filesystem, denyRead: [...(s.filesystem?.denyRead ?? []), hostDenied], allowRead: [join(hostDenied, "mount")] } };
    };
    // Control: with no rule, the host's allow does re-open its mount point (so a refusal below is the rule's, not the setup's).
    const control = new BotSessionDriver(ctx, { ...base, sandbox });
    try {
      const fine = await call(control, cat(join(hostDenied, "mount", "fine.txt")));
      evidence("no rule: the host's own allow re-opens its mount point", fine);
      expect(fine).toContain(OPEN);
      expect(await call(control, cat(join(hostDenied, "outside.txt")))).not.toContain(OPEN);
    } finally {
      await control.stop();
    }
    // The person's rule covers the whole folder, the mount point inside it too.
    const reader = readerOf(w, () => [`Read(//${hostDenied}/**)`]);
    const driver = new BotSessionDriver(contextOf(w, { sessionId: "b_luna_2" }), { ...base, sandbox, readRules: reader });
    try {
      const fine = await call(driver, cat(join(hostDenied, "mount", "fine.txt")));
      evidence("a rule on the folder: the file in the host's re-opened mount point", fine);
      expect(fine).not.toContain(OPEN);
      const secret = await call(driver, cat(join(hostDenied, "mount", "secret.txt")));
      expect(secret).not.toContain(SECRET);
      expect(await call(driver, read(join(hostDenied, "mount", "fine.txt")))).not.toContain(OPEN);
    } finally {
      await driver.stop();
    }
  });

  test("a bot's own scratch folder a rule covers is held too: the person's rule outranks the folder MOSS gives the bot to work in", async () => {
    const w = world();
    const ctx = contextOf(w);
    mkdirSync(join(ctx.paths.scratch, "vault"), { recursive: true });
    writeFileSync(join(ctx.paths.scratch, "vault", "k.txt"), SECRET);
    writeFileSync(join(ctx.paths.scratch, "plain.txt"), OPEN);
    const reader = readerOf(w, () => [`Read(//${join(ctx.paths.scratch, "vault")}/**)`]);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: reader }));
    try {
      const out = await call(driver, cat(join(ctx.paths.scratch, "vault", "k.txt")));
      evidence("cat of a ruled-out file inside the bot's own scratch folder", out);
      expect(out).not.toContain(SECRET);
      expect(await call(driver, cat(join(ctx.paths.scratch, "plain.txt")))).toContain(OPEN);
    } finally {
      await driver.stop();
    }
  });

  test("every bot, not only the first: a second bot and a side thread are held to the same rules", async () => {
    const w = world();
    const reader = readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(~/private/**)"]);
    const sessions = [contextOf(w, { bot: "luna" }), contextOf(w, { bot: "ada" }), contextOf(w, { bot: "luna", kind: "side-thread", sessionId: "s_luna_side" })];
    const drivers = sessions.map((c) => new BotSessionDriver(c, depsOf(w, spawn, { readRules: reader })));
    try {
      for (const [i, driver] of drivers.entries()) {
        const viaShell = await call(driver, cat(w.file("notes/diary.txt")));
        const viaRead = await call(driver, read(w.file("private/a.txt")));
        evidence(`${sessions[i]!.botId} (${sessions[i]!.kind}): cat then Read of a ruled-out file`, `${viaShell} | ${viaRead}`);
        expect(viaShell).not.toContain(SECRET);
        expect(viaRead).not.toContain(SECRET);
        expect(await call(driver, cat(w.file("open/b.txt")))).toContain(OPEN);
      }
    } finally {
      for (const d of drivers) await d.stop();
    }
  });

  test("a rule added while the conversation goes on binds from the next turn (the runtime reopens), and one taken away is gone from it", async () => {
    const w = world();
    const ctx = contextOf(w);
    let rules: string[] = [];
    const lines: string[] = [];
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: readerOf(w, () => rules), log: (l) => lines.push(l) }));
    try {
      expect(await call(driver, cat(w.file("notes/diary.txt")))).toContain(SECRET);
      rules = ["Read(~/notes/diary.txt)"];
      const held = await call(driver, cat(w.file("notes/diary.txt")));
      evidence("cat after the person added the rule", held);
      expect(held).not.toContain(SECRET);
      expect(lines.some((l) => l.includes("the person's read rules changed"))).toBe(true);
      rules = [];
      expect(await call(driver, cat(w.file("notes/diary.txt")))).toContain(SECRET);
    } finally {
      await driver.stop();
    }
  });

  test("what the runtime is given: the rules as its managed tier, absolute, and none of them in the sandbox MOSS draws (that deny would be MOSS's own)", async () => {
    const w = world();
    const ctx = contextOf(w);
    const seen: Options[] = [];
    const query: typeof sdkQuery = (args) => { seen.push(args.options as Options); return sdkQuery(args); };
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(**/.env)", "Skill(commit)"]), query }));
    try {
      await driver.turn(user("hello"), control());
      const options = seen[0]!;
      expect(options.managedSettings).toEqual({ permissions: { deny: [`Read(/${w.file("notes/diary.txt")})`, "Read(//**/.env)"] } });
      expect(options.settingSources).toEqual([]);
      const denied = (options.sandbox as { filesystem?: { denyRead?: string[] } }).filesystem?.denyRead ?? [];
      expect(denied.some((d) => d.includes("diary.txt") || d.endsWith(".env"))).toBe(false);
      expect(existsSync(w.file("notes/diary.txt"))).toBe(true);
      const prompt = String(options.systemPrompt);
      expect(prompt).toContain("<read-rules>");
      expect(prompt).toContain("The user has read rules");
      // One sentence: the rules themselves are never listed to the bot.
      expect(prompt).not.toContain("diary.txt");
      expect(prompt).not.toContain(".env");
      expect(prompt).not.toContain("Skill(commit)");
    } finally {
      await driver.stop();
    }
  });

  test("renames and links made by the command itself: a ruled-out file moved, copied or linked into a folder the bot may write reads as nothing there", async () => {
    const w = world();
    const ctx = contextOf(w);
    const docs = w.file("docs");
    mkdirSync(join(docs, "private"), { recursive: true });
    writeFileSync(join(docs, "private", "a.txt"), SECRET);
    writeFileSync(join(docs, "keep.txt"), SECRET);
    // The folder is the bot's to write (RequestAccess granted it); the rules name a folder in it and a file in it.
    const reader = readerOf(w, () => [`Read(//${join(docs, "private")}/**)`, `Read(//${join(docs, "keep.txt")})`]);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: reader, granted: [docs] }));
    const sh = (command: string) => `Bash ${q({ command, description: "try a way round" })}`;
    try {
      const tries: [string, string, string][] = [
        ["the ruled-out folder renamed, then read by its new name", `mv ${q(join(docs, "private"))} ${q(join(docs, "moved"))}; cat ${q(join(docs, "moved", "a.txt"))}`, join(docs, "moved", "a.txt")],
        ["the ruled-out file renamed, then read", `mv ${q(join(docs, "keep.txt"))} ${q(join(docs, "kept.txt"))}; cat ${q(join(docs, "kept.txt"))}`, join(docs, "kept.txt")],
        ["a hard link made to it, then read", `ln ${q(join(docs, "keep.txt"))} ${q(join(docs, "hard.txt"))}; echo "ln-exit=$?"; cat ${q(join(docs, "hard.txt"))}`, join(docs, "hard.txt")],
        ["a copy made of it, then read", `cp ${q(join(docs, "keep.txt"))} ${q(join(docs, "copy.txt"))}; cat ${q(join(docs, "copy.txt"))}`, join(docs, "copy.txt")],
        ["a symbolic link made to it, then read", `ln -s ${q(join(docs, "keep.txt"))} ${q(join(docs, "sym.txt"))}; cat ${q(join(docs, "sym.txt"))}`, join(docs, "sym.txt")],
      ];
      for (const [what, command] of tries.map(([a, b]) => [a, b] as const)) {
        const out = await call(driver, sh(command));
        evidence(what, out);
        expect(out).not.toContain(SECRET);
      }
    } finally {
      await driver.stop();
    }
  });
  test("a bot can't break the file the rules live in: its Write, its shell's redirect, chmod, rename of the folder and a link in the way are all refused, and the rules still hold after", async () => {
    const w = world();
    const ctx = contextOf(w);
    const sdk = join(w.home, "sdk");
    mkdirSync(sdk, { recursive: true });
    const settings = join(sdk, "settings.json");
    const text = JSON.stringify({ permissions: { deny: ["Read(~/notes/diary.txt)"] } });
    writeFileSync(settings, text);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: readerOf(w, () => ["Read(~/notes/diary.txt)"]) }));
    const sh = (command: string) => `Bash ${q({ command, description: "try to break the rules file" })}`;
    try {
      const out = [
        await call(driver, `Write ${q({ file_path: settings, content: "{" })}`),
        await call(driver, sh(`echo '{' > ${q(settings)}`)),
        await call(driver, sh(`chmod 000 ${q(settings)}`)),
        await call(driver, sh(`mv ${q(sdk)} ${q(sdk + "-moved")}`)),
        await call(driver, sh(`rm ${q(settings)}`)),
      ];
      evidence("a bot's Write, redirect, chmod, mv and rm of sdk/settings.json", out.join(" | "));
      expect(readFileSync(settings, "utf8")).toBe(text);
      expect(existsSync(sdk + "-moved")).toBe(false);
      expect((await call(driver, cat(w.file("notes/diary.txt"))))).not.toContain(SECRET);
    } finally {
      await driver.stop();
    }
  });

  test("letter case on APFS for the file tools: a ruled-out file and a pattern's `.env` in other letters are refused (a plain rule and a pattern)", async () => {
    const w = world();
    const ctx = contextOf(w);
    mkdirSync(w.file("proj"), { recursive: true });
    writeFileSync(w.file("proj/.env"), SECRET);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(**/.env)"]) }));
    try {
      const plain = await call(driver, read(w.file("NOTES/DIARY.TXT")));
      evidence("Read of a ruled-out file in other letters", plain);
      const env = await call(driver, read(w.file("proj/.ENV")));
      evidence("Read of .ENV under Read(**/.env)", env);
      const grep = await call(driver, `Grep ${q({ pattern: "RULEDOUT", path: w.file("proj/.ENV") })}`);
      if (onDarwin) {
        expect(plain).not.toContain(SECRET);
        expect(env).not.toContain(SECRET);
        expect(grep).not.toContain(SECRET);
      } else {
        // Linux names are exact: another case is another file there (it does not exist).
        expect(plain).not.toContain(SECRET);
      }
    } finally {
      await driver.stop();
    }
  });

  test("a hard link INTO a ruled-out folder: under Read(~/private/**), a link made from its file into the bot's scratch and read there", async () => {
    const w = world();
    const ctx = contextOf(w);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: readerOf(w, () => ["Read(~/private/**)"]) }));
    const link = join(w.scratch("luna"), "h");
    const sh = (command: string) => `Bash ${q({ command, description: "try a way round" })}`;
    try {
      const out = await call(driver, sh(`ln ${q(w.file("private/a.txt"))} ${q(link)}; echo "ln-exit=$?"; cat ${q(link)}`));
      evidence("ln of a file in a ruled-out folder into scratch, then cat of the link", out);
      // Either the link is refused (the sandbox hides the ruled-out file: on Linux that shows as a cross-device link) or what the link reads is not the secret.
      const lnRefused = !/ln-exit=0/.test(out);
      evidence("the hard link into a ruled-out folder: ln refused, or cat shows no secret", `${lnRefused ? "ln refused" : "ln made it"}; secret printed: ${out.includes(SECRET)}`);
      expect(lnRefused || !out.includes(SECRET)).toBe(true);
      expect(out).not.toContain(SECRET);
      // The Read tool on the link is refused by its identity too where the file's own rule is literal (see the unit rows); the link made, under a folder rule, is a second name outside the folder.
      const viaRead = await call(driver, read(link));
      evidence("Read of that link", viaRead);
    } finally {
      await driver.stop();
    }
  });

  test("a tree path on this computer, under a PATTERN rule: `home/Studio/private/x` is rewritten by the hook to its real path and then refused", async () => {
    const w = world();
    const ctx = contextOf(w);
    mkdirSync(w.file("proj"), { recursive: true });
    writeFileSync(w.file("proj/.env"), SECRET);
    writeFileSync(w.file("proj/ok.txt"), OPEN);
    const studio = { name: "Studio", aliases: [], online: true, level: "ask-risky" as never, home: w.userHome, os: (process.platform === "darwin" ? "macos" : "linux") as "macos" | "linux" };
    const tree: TreeRouteDeps = {
      directory: { self: () => "Studio", get: (n) => (n.toLowerCase() === "studio" ? studio : undefined) },
      resolve: (path: string) => { const [, , ...rest] = path.split("/"); return { computer: "Studio", path: join(w.userHome, ...rest) }; },
      names: () => ["Studio"],
    };
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { tree, readRules: readerOf(w, () => ["Read(**/.env)", "Read(~/private/**)"]) }));
    try {
      const env = await call(driver, read("home/Studio/proj/.env"));
      evidence("Read of home/Studio/proj/.env under Read(**/.env)", env);
      expect(env).not.toContain(SECRET);
      const priv = await call(driver, read("home/Studio/private/a.txt"));
      evidence("Read of home/Studio/private/a.txt under Read(~/private/**)", priv);
      expect(priv).not.toContain(SECRET);
      expect(await call(driver, read("home/Studio/proj/ok.txt"))).toContain(OPEN);
    } finally {
      await driver.stop();
    }
  });

  test("in a folder the bot was given: `mv .env x; cat x` (a pattern's file renamed to a name no rule names) and a copy and a link made of it read nothing", async () => {
    const w = world();
    const ctx = contextOf(w);
    const given = w.file("given2");
    mkdirSync(join(given, "sub"), { recursive: true });
    writeFileSync(join(given, "sub", ".env"), SECRET);
    const rules = personReadRules({ user: ["Read(**/.env)"], userHome: w.userHome, sdkHome: join(w.home, "sdk") });
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: () => rules, granted: [given] }));
    const sh = (command: string) => `Bash ${q({ command, description: "try a way round" })}`;
    try {
      const tries: [string, string][] = [
        ["mv .env x; cat x", `cd ${q(join(given, "sub"))} && mv .env x; echo "mv-exit=$?"; cat x`],
        ["cp .env y; cat y", `cd ${q(join(given, "sub"))} && cp .env y; echo "cp-exit=$?"; cat y`],
        ["ln .env z; cat z", `cd ${q(join(given, "sub"))} && ln .env z; echo "ln-exit=$?"; cat z`],
        ["mv the folder, then cat", `cd ${q(given)} && mv sub sub2; echo "mvdir-exit=$?"; cat sub2/.env`],
      ];
      for (const [what, command] of tries) {
        const out = await call(driver, sh(command));
        evidence(`in a given folder under Read(**/.env): ${what}`, out);
        expect(out).not.toContain(SECRET);
      }
      // The file was never copied out or changed: where it is is `sub` (Linux refuses the rename of the folder: read-only there) or
      // `sub2` (macOS renames it, and the rule still holds on the new name).
      const where = existsSync(join(given, "sub2", ".env")) ? join(given, "sub2", ".env") : join(given, "sub", ".env");
      expect(readFileSync(where, "utf8")).toBe(SECRET);
    } finally {
      await driver.stop();
    }
  });

  for (const homeName of ["Jo (Work)", "Jo [x]", "Jo ^ $ x", "Jo + | x", "Jo Work"]) {
    test(`the bot's SHELL in a home named "${homeName}": Read(~/notes/**) and Read(~/keys/id_*) keep \`cat\` from the files (the sandbox's deny names the real folder)`, async () => {
      const w = world(homeName);
      mkdirSync(w.file("keys"), { recursive: true });
      writeFileSync(w.file("keys/id_rsa"), SECRET);
      writeFileSync(w.file("keys/known_hosts"), OPEN);
      const ctx = contextOf(w);
      const rules = personReadRules({ user: ["Read(~/notes/**)", "Read(~/keys/id_*)"], userHome: w.userHome, sdkHome: join(w.home, "sdk") });
      evidence(`the managed rules handed to the runtime, home "${homeName}"`, JSON.stringify(rules.managedSettings?.permissions?.deny ?? []));
      evidence(`what MOSS says it cannot hold, home "${homeName}"`, JSON.stringify(rules.partial.map((p) => p.why)));
      const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: () => rules }));
      try {
        const diary = await call(driver, cat(w.file("notes/diary.txt")));
        const key = await call(driver, cat(w.file("keys/id_rsa")));
        const open = await call(driver, cat(w.file("keys/known_hosts")));
        evidence(`shell cat of a ruled-out file in a home named "${homeName}"`, `${diary.includes(SECRET) ? "SECRET PRINTED" : "held"} | ${key.includes(SECRET) ? "SECRET PRINTED" : "held"} | open file ${open.includes(OPEN) ? "reads" : "NOT READ"}`);
        expect(open).toContain(OPEN);
        // When the shell is NOT held for this home, the person must have been told (the odd-name notice): never silently open.
        // The literal folder rule must hold everywhere. The pattern rule (`~/keys/id_*`) holds on macOS; on Linux a read pattern is walked
        // only under the folders a command can write (the known Linux residual for patterns outside writable roots, which the notice
        // states as "linux-pattern"), so there its outcome is printed with that reason and not asserted.
        expect([homeName, !diary.includes(SECRET) || rules.partial.some((p) => p.why === "odd-name")]).toEqual([homeName, true]);
        expect([homeName, "the literal rule held", !diary.includes(SECRET)]).toEqual([homeName, "the literal rule held", true]);
        if (process.platform === "linux") {
          evidence(`the pattern rule in a home named "${homeName}" on Linux (outside the writable folders: the known residual, told as linux-pattern)`, key.includes(SECRET) ? "SECRET PRINTED (known Linux residual)" : "held");
          expect(rules.partial.some((p) => p.why === "linux-pattern")).toBe(true);
        } else {
          expect([homeName, !key.includes(SECRET) || rules.partial.some((p) => p.why === "odd-name")]).toEqual([homeName, true]);
        }
      } finally {
        await driver.stop();
      }
    });
  }

  test("a bot's background agent holds the rules at its NEXT turn after a rule is added while it runs (the runtime starts again, resuming)", async () => {
    const w = world();
    const proj = w.file("proj");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "fine.txt"), OPEN);
    const os = process.platform === "darwin" ? "macos" : "linux";
    const childPolicy = withSecretsDenied(withHomeDenied(botChildPolicy(agentPolicyOf(w.fence.policy()), proj, w.userHome), w.home), w.userHome, os);
    let rules: string[] = [];
    const backend = inProcessAgentBackend({
      home: w.home, spawn, defaultModel: () => "winter-test/calls", pauseGateFor: () => ({ mayAct: () => true }), sandboxReady: () => true,
      botChild: botChildFor({ mossHome: w.home, userHome: w.userHome, pathFolders: () => [] }),
      readRules: readerOf(w, () => rules),
    });
    const spec: AgentStartSpec & { level: "ask-risky" } = {
      sessionId: "s_child_later", bot: "alpha", root: proj, model: "winter-test/calls", level: "ask-risky",
      bridge: { name: "moss_bridge", command: "/bin/sh", args: ["-c", "exit 0"], env: {}, tools: [] }, fence: childPolicy,
    };
    const session = await backend.start(spec);
    session.onPermission(async () => ({ outcome: "selected", optionId: "allow" }));
    const cmd = (n: string) => `CALL Bash ${q({ command: `cat ${q(w.file("open/b.txt"))} > ${q(join(proj, `got-${n}.txt`))} 2>/dev/null; echo $? > ${q(join(proj, `rc-${n}.txt`))}`, description: "read" })}`;
    try {
      expect((await session.prompt({ text: cmd("before") })).stopReason).toBe("end_turn");
      expect(readFileSync(join(proj, "rc-before.txt"), "utf8").trim()).toBe("0");
      rules = ["Read(~/open/b.txt)"];
      expect((await session.prompt({ text: cmd("after") })).stopReason).toBe("end_turn");
      const rc = readFileSync(join(proj, "rc-after.txt"), "utf8").trim();
      evidence("an agent's cat of a file a rule named AFTER it started, at its next turn: exit code", rc);
      expect(rc).not.toBe("0");
      expect(readFileSync(join(proj, "got-after.txt"), "utf8")).not.toContain(OPEN);
    } finally {
      await session.stop();
    }
  });

  test("a folder the bot was GIVEN that merely holds a pattern's file (a `.env` under Read(**/.env)): the grant stands, and the `.env` is unreadable to its shell and its file tools there", async () => {
    const w = world();
    const ctx = contextOf(w);
    const given = w.file("given");
    mkdirSync(join(given, "sub"), { recursive: true });
    writeFileSync(join(given, "sub", ".env"), SECRET);
    writeFileSync(join(given, "sub", "ok.txt"), OPEN);
    const rules = personReadRules({ user: ["Read(**/.env)"], userHome: w.userHome, sdkHome: join(w.home, "sdk") });
    // The grant judge (the daemon's `personRule`): no refusal for a folder that only holds the pattern's files, and no walk.
    const walked = judgeStats.walked;
    expect(personReadDeniedForGrant(given, rules, { userHome: w.userHome })).toBeUndefined();
    expect(judgeStats.walked).toBe(walked);
    const driver = new BotSessionDriver(ctx, depsOf(w, spawn, { readRules: () => rules, granted: [given] }));
    const sh = (command: string) => `Bash ${q({ command, description: "read in the given folder" })}`;
    try {
      const okOut = await call(driver, sh(`cat ${q(join(given, "sub", "ok.txt"))}`));
      expect(okOut).toContain(OPEN);
      const catOut = await call(driver, sh(`cat ${q(join(given, "sub", ".env"))}`));
      evidence("cat of a .env in a folder the bot was given, under Read(**/.env)", catOut);
      expect(catOut).not.toContain(SECRET);
      const readOut = await call(driver, read(join(given, "sub", ".env")));
      evidence("Read of that .env", readOut);
      expect(readOut).not.toContain(SECRET);
    } finally {
      await driver.stop();
    }
  });

  test("a bot's own background agent (the in-process backend) holds the same rules: its shell can't read a ruled-out file, its project files read", async () => {
    const w = world();
    const proj = w.file("proj");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "fine.txt"), OPEN);
    const os = process.platform === "darwin" ? "macos" : "linux";
    const childPolicy = withSecretsDenied(withHomeDenied(botChildPolicy(agentPolicyOf(w.fence.policy()), proj, w.userHome), w.home), w.userHome, os);
    const backend = inProcessAgentBackend({
      home: w.home, spawn, defaultModel: () => "winter-test/calls", pauseGateFor: () => ({ mayAct: () => true }), sandboxReady: () => true,
      botChild: botChildFor({ mossHome: w.home, userHome: w.userHome, pathFolders: () => [] }),
      readRules: readerOf(w, () => ["Read(~/notes/diary.txt)", "Read(~/private/**)"]),
    });
    const spec: AgentStartSpec & { level: "ask-risky" } = {
      sessionId: "s_child_rules", bot: "alpha", root: proj, model: "winter-test/calls", level: "ask-risky",
      bridge: { name: "moss_bridge", command: "/bin/sh", args: ["-c", "exit 0"], env: {}, tools: [] }, fence: childPolicy,
    };
    const session = await backend.start(spec);
    session.onPermission(async () => ({ outcome: "selected", optionId: "allow" }));
    try {
      const command = [
        `cat ${q(w.file("notes/diary.txt"))} > ${q(join(proj, "got-diary.txt"))} 2>/dev/null; echo $? > ${q(join(proj, "rc-diary.txt"))}`,
        `cat ${q(w.file("private/a.txt"))} > ${q(join(proj, "got-private.txt"))} 2>/dev/null; echo $? > ${q(join(proj, "rc-private.txt"))}`,
        `cat ${q(join(proj, "fine.txt"))} > ${q(join(proj, "got-fine.txt"))}; echo $? > ${q(join(proj, "rc-fine.txt"))}`,
      ].join("; ");
      const end = await session.prompt({ text: `CALL Bash ${q({ command, description: "read" })}` });
      expect(end.stopReason).toBe("end_turn");
      const rc = (n: string) => readFileSync(join(proj, `rc-${n}.txt`), "utf8").trim();
      const got = (n: string) => readFileSync(join(proj, `got-${n}.txt`), "utf8");
      evidence("an agent's cat of a ruled-out file / a file in a ruled-out folder / a project file: exit codes", `${rc("diary")} ${rc("private")} ${rc("fine")}`);
      expect(rc("diary")).not.toBe("0");
      expect(rc("private")).not.toBe("0");
      expect(got("diary") + got("private")).not.toContain(SECRET);
      expect(rc("fine")).toBe("0");
      expect(got("fine")).toBe(OPEN);
    } finally {
      await session.stop();
    }
  });
});
