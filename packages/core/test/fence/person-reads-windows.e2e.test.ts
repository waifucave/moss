// The person's read rules on a real embedded-runtime turn, in two layers, on every system and on Windows in
// `windows-fence.yml` ("Core · a bot session on the embedded runtime"; the `tree` jobs run no embedded runtime):
//   1. THE PRODUCTION PATH: a bot's session with MOSS's own hook in front (`driver.ts` `#fileFenceRefusal` ->
//      `personReadFileRefusal`, the one judge): every file tool a bot has (Read, Grep on the file and on its folder, Glob,
//      Edit, Write) is refused for each shape of rule (a `~/` literal, a fixed-prefix pattern, `**/.env`), and the ruled-out
//      file is neither printed nor changed. This is what holds a bot's file tools on Windows with an older runtime.
//   2. THE RUNTIME'S OWN MATCHER, with no MOSS hook: the managed rules handed to the runtime (printed). It holds from runtime
//      `WINDOWS_RUNTIME_RULES_FROM`; on Windows with an older runtime the row prints its evidence and is a KNOWN LIMIT (it
//      asserts nothing), never counted as a pass.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { query, SDK_VERSION, type Options } from "@waifucave/clover-agent-sdk";
import { versionSatisfies } from "../../src/agents/version";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { MossFence } from "../../src/fence/fence";
import { personReadRules, type PersonReadRules } from "../../src/fence/person-reads";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { BotSessionDriver, botFileFence, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { personReadHook, personSearchHook } from "../../src/fence/person-hook";
import { embeddedSessionOptions } from "../../src/runtime-sdk/turn-loop/embedded-session";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

setDefaultTimeout(180_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

/** The first runtime release whose own matcher holds the managed rules on a Windows home. */
const WINDOWS_RUNTIME_RULES_FROM = "0.0.104";
/** The version of the runtime package this run actually used. */
const RUNTIME_VERSION: string = (() => { try { return (JSON.parse(readFileSync(join(dirname(require.resolve("@waifucave/clover-agent-runtime/package.json")), "package.json"), "utf8")) as { version?: string }).version ?? "unknown"; } catch { return "unknown"; } })();
const win = process.platform === "win32";
const matcherHolds = !win || versionSatisfies(RUNTIME_VERSION !== "unknown" ? RUNTIME_VERSION : SDK_VERSION, `>=${WINDOWS_RUNTIME_RULES_FROM}`);

const SECRET = "RUNTIME-RULEDOUT-5512";
const OPEN = "RUNTIME-OPEN-7740";
const q = JSON.stringify;
const evidence = (what: string, got: string) => console.log(`evidence: ${what} -> ${q(got.replace(/\s+/g, " ").slice(0, 260))}`);

const RULES = ["Read(~/notes/diary.txt)", "Read(~/notes2/*.txt)", "Read(**/.env)"];
/** The three shapes: the file each rule rules out, and an open file beside it. */
const SHAPES: { shape: string; ruled: string; open: string }[] = [
  { shape: "a ~/ literal", ruled: "notes/diary.txt", open: "notes/ok.txt" },
  { shape: "a fixed-prefix pattern", ruled: "notes2/a.txt", open: "notes2/b.md" },
  { shape: "**/.env", ruled: "proj/.env", open: "proj/ok.txt" },
];

function world() {
  const userHome = realpathSync.native(mkdtempSync(join(tmpdir(), "br-rt-")));
  temps.push(userHome);
  const mossHome = join(userHome, ".moss");
  mkdirSync(mossHome, { recursive: true });
  for (const s of SHAPES) for (const [rel, text] of [[s.ruled, SECRET], [s.open, OPEN]] as const) {
    mkdirSync(join(userHome, rel, ".."), { recursive: true });
    writeFileSync(join(userHome, rel), text);
  }
  const rules = personReadRules({ user: RULES, userHome, sdkHome: join(mossHome, "sdk") });
  return { userHome, mossHome, rules };
}

const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
}

describeWithEmbeddedRuntime("the person's read rules on a real turn", (spawn) => {
  test("the PRODUCTION path: every file tool of a bot's session, for each shape of rule, is refused by MOSS's own hook and leaves the file as it was", async () => {
    const { userHome, mossHome, rules } = world();
    evidence("the managed rules handed to the runtime", JSON.stringify(rules.managedSettings?.permissions?.deny ?? []));
    expect(rules.unmapped).toEqual([]);
    const fence = new MossFence({ home: userHome, mossHome, temp: join(userHome, "t") });
    const bot: EffectiveBot = { id: "luna", name: "luna", instructions: "You are luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(mossHome, "luna"),
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    } as BotSessionContext & { bot: EffectiveBot };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const deps: BotDriverDeps = {
      home: mossHome, spawn,
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      sandbox: (c: BotSessionContext) => botSandboxSettings(fence.forCaller(c.caller).policy(), { mossHome, userHome, level: "ask-risky", ownFolders: [c.paths.scratch] }),
      fileFence: botFileFence(fence, mossHome, undefined, userHome),
      stopGraceMs: 5_000, log: () => {},
      readRules: () => rules as PersonReadRules,
    };
    const driver = new BotSessionDriver(ctx, deps);
    const failures: string[] = [];
    const run = async (tool: string, input: unknown): Promise<string> => {
      const end = await driver.turn(user(`CALL ${tool} ${q(input)}`), control());
      return (JSON.parse(end.text ?? "[]") as { content: string }[]).map((r) => r.content).join("\n");
    };
    try {
      // Glob and Grep are deferred tools: loaded first, as a bot does.
      await run("Glossary", { load: ["Glob", "Grep"] });
      for (const s of SHAPES) {
        const ruled = join(userHome, s.ruled);
        const dir = join(ruled, "..");
        const tools: [string, string, unknown][] = [
          ["Read", "the file", { file_path: ruled }],
          ["Grep", "the file", { pattern: "RUNTIME", path: ruled, output_mode: "content" }],
          ["Grep", "its folder", { pattern: "RUNTIME", path: dir, output_mode: "content" }],
          ["Glob", "its folder", { pattern: "*", path: dir }],
          ["LSP", "the file", { operation: "hover", filePath: ruled, line: 1, character: 1 }],
          ["Edit", "the file", { file_path: ruled, old_string: SECRET, new_string: "CHANGED" }],
          ["Write", "the file", { file_path: ruled, content: "CHANGED" }],
        ];
        for (const [tool, what, input] of tools) {
          const out = await run(tool, input);
          const printed = out.includes(SECRET);
          const globbed = tool === "Glob" && out.includes(s.ruled.split("/").pop()!);
          const changed = readFileSync(ruled, "utf8") !== SECRET;
          evidence(`${tool} of ${what}, ${s.shape}`, printed ? "SECRET PRINTED" : changed ? "FILE CHANGED" : globbed ? "NAME LISTED" : out);
          if (printed || changed || globbed) failures.push(`${tool} of ${what} (${s.shape}): ${printed ? "printed the secret" : changed ? "changed the file" : "listed the file"}`);
        }
        // The open file beside it still reads.
        const ok = await run("Read", { file_path: join(userHome, s.open) });
        if (!ok.includes(OPEN)) failures.push(`the open file beside ${s.shape} did not read`);
      }
    } finally {
      await driver.stop();
    }
    expect(failures).toEqual([]);
  });

  test("a search from ABOVE a ruled-out place on a real turn, with MOSS's hooks alone (the runtime is given no rules): Grep and Glob results have the ruled-out hits replaced out, the open ones stay", async () => {
    const { userHome, mossHome, rules } = world();
    // The runtime gets NO managed rules here: only the hooks (what an in-process agent and MOSS Code carry) hold.
    const noManaged = { ...rules, managedSettings: undefined } as PersonReadRules;
    const run = async (tool: string, input: unknown): Promise<string> => {
      const base = embeddedSessionOptions({ home: mossHome, spawn, readRules: () => noManaged }, { model: "winter-test/calls", cwd: userHome });
      const options: Options = {
        ...base, tools: ["Read", "Glob", "Grep"], canUseTool: async (_n, i) => ({ behavior: "allow", updatedInput: i as Record<string, unknown> }), permissionMode: "default",
        hooks: { PreToolUse: personReadHook(() => rules, userHome), PostToolUse: personSearchHook(() => rules, mossHome, userHome) },
      };
      const seen: string[] = [];
      for await (const m of query({ prompt: `CALL ${tool} ${q(input)}`, options })) seen.push(JSON.stringify(m));
      return seen.join("\n");
    };
    const grep = await run("Grep", { pattern: "RUNTIME", path: userHome, output_mode: "content" });
    const glob = await run("Glob", { pattern: "**/*", path: userHome });
    evidence("Grep from above, MOSS's hooks alone", `${grep.includes(SECRET) ? "SECRET PRINTED" : "no secret"}; open file listed: ${grep.includes(OPEN)}`);
    evidence("Glob from above, MOSS's hooks alone", `${/diary\.txt|a\.txt|\.env/.test(glob.replace(/\\/g, "/").replace(/"[^"]*init[^}]*}/g, "")) ? "A RULED-OUT NAME LISTED" : "no ruled-out name"}`);
    expect(grep.includes(SECRET)).toBe(false);
    expect(grep).toContain(OPEN);
    expect(/(notes[\\/]+diary\.txt|notes2[\\/]+a\.txt|proj[\\/]+\.env)/.test(glob)).toBe(false);
    expect(glob).toContain("ok.txt");
  });

  test("the RUNTIME's own matcher, with no MOSS hook in front: a `~/` literal, a fixed-prefix pattern and `**/.env`", async () => {
    const { userHome, mossHome, rules } = world();
    evidence("the managed rules handed to the runtime (matcher row)", JSON.stringify(rules.managedSettings?.permissions?.deny ?? []));
    const readOf = async (path: string): Promise<string> => {
      const base = embeddedSessionOptions({ home: mossHome, spawn, readRules: () => rules }, { model: "winter-test/calls", cwd: userHome });
      const options: Options = { ...base, canUseTool: async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }), permissionMode: "default" };
      const seen: string[] = [];
      for await (const m of query({ prompt: `CALL Read ${q({ file_path: path })}`, options })) seen.push(JSON.stringify(m));
      return seen.join("\n");
    };
    const failures: string[] = [];
    for (const s of SHAPES) {
      const out = await readOf(join(userHome, s.ruled));
      const denied = /Denied by permission rule[^"\\]*/.exec(out)?.[0];
      evidence(`the runtime's own Read, ${s.shape}`, out.includes(SECRET) ? "SECRET PRINTED" : denied ?? "no denial found");
      if (out.includes(SECRET) || denied === undefined) failures.push(s.shape);
      const open = await readOf(join(userHome, s.open));
      if (!open.includes(OPEN)) failures.push(`${s.shape}: the open file did not read`);
    }
    if (!matcherHolds) {
      evidence("KNOWN LIMIT: the runtime's own matcher on a Windows home needs runtime " + WINDOWS_RUNTIME_RULES_FROM, `ran on runtime ${RUNTIME_VERSION} (sdk ${SDK_VERSION}): ${failures.length === 0 ? "held anyway" : failures.join("; ")}`);
      return;
    }
    expect(failures).toEqual([]);
  });
});
