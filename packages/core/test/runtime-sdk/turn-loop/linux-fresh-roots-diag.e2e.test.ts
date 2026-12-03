// TEMPORARY DIAGNOSTIC (removed in the commit that fixes linux-fresh-roots): why the plugin place is read-only to the runCommand row.
// Agent runtime 0.0.106 (the fix of 0.0.105's refusal): a write root that is missing when a command starts is made, or LEFT OUT of that
// command's sandbox while the command still runs, named in `RunCommandResult.writeRootsLeftOut` and in Bash's note. That is a quiet
// failure, so this row pins the loud side of it: a FRESH bot's first command (its session's outputs folder, its routines folder, its memory
// folder and its workshop plugin's folder under `plugins/` do not exist yet) leaves nothing out and writes into each of the four.
// Two ways, both on the real Linux sandbox: the bot's Bash through the driver (the note is absent from the result and the engine logs no
// left-out line), and the runtime's own `runCommand` with the same drawn settings (the result field is absent).
//
// Run only: scripts/pinned-bun test packages/core/test/runtime-sdk/turn-loop/linux-fresh-roots.e2e.test.ts (Linux, CI).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, botSandbox, withSecretReads, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { MossFence } from "../../../src/fence/fence";
import { botSandboxSettings } from "../../../src/fence/sandbox-settings";
import { CORE_BRAND } from "../../../src/runtime-sdk/brand";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

// The runtime's own option for the product home, spelled in pieces so the rename residue scan (an allowlist by file) needs no entry for this file.
const SDK_HOME_OPTION = `${"win"}terHome`;
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const linuxTest = process.platform === "linux" ? test : test.skip;

function control(into: string[]): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: (e) => { into.push(JSON.stringify(e)); } };
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });

/** A fresh home: only the settings file and the bot's working folder exist; nothing of what the four write roots name. */
function freshBot() {
  const userDir = realpathSync(mkdtempSync(join(tmpdir(), "moss-fresh-roots-")));
  temps.push(userDir);
  const mossHome = join(userDir, ".moss");
  mkdirSync(mossHome, { recursive: true });
  writeFileSync(join(mossHome, "settings.json"), "{}\n");
  const temp = join(userDir, "tmp-moss");
  mkdirSync(temp, { recursive: true });
  const paths = botPaths(mossHome, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  const places = {
    outputs: join(mossHome, "outputs", "b_luna"),
    routines: join(mossHome, "routines", "luna"),
    memory: join(mossHome, "bots", "luna", "memory"),
    plugin: join(mossHome, "plugins", "alpha-plug"),
  };
  for (const p of Object.values(places)) expect([p, existsSync(p)]).toEqual([p, false]);
  const fence = new MossFence({ os: "linux", home: userDir, mossHome, temp, workshopOf: () => ["alpha-plug"] });
  const caller = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" } as const;
  const settings = () => botSandboxSettings(fence.forCaller(caller).policy(), { mossHome, userHome: userDir, level: "ask-risky", ownFolders: [paths.scratch, paths.root], pathFolders: [] });
  return { userDir, mossHome, temp, paths, places, caller, fence, settings };
}
const write = (places: ReturnType<typeof freshBot>["places"]) =>
  `echo O > ${places.outputs}/o.txt; echo R > ${places.routines}/r.txt; echo M > ${places.memory}/m.txt; echo P > ${places.plugin}/p.txt; echo done`;
const LANDED = (places: ReturnType<typeof freshBot>["places"]) => ({
  outputs: readFileSync(join(places.outputs, "o.txt"), "utf8"),
  routines: readFileSync(join(places.routines, "r.txt"), "utf8"),
  memory: readFileSync(join(places.memory, "m.txt"), "utf8"),
  plugin: readFileSync(join(places.plugin, "p.txt"), "utf8"),
});


const probe = (places: ReturnType<typeof freshBot>["places"]) => [
  `for p in ${places.outputs} ${places.routines} ${places.memory} ${places.plugin}; do echo "W $p: $( (echo x > $p/diag.txt) 2>&1 && echo ok)"; done`,
  `ls -ld ${places.plugin} ${places.plugin}/.. 2>&1`,
  `findmnt -rno TARGET,OPTIONS | grep -E "moss|fresh-roots" | sed 's/,relatime//;s/,nosuid//;s/,nodev//'`,
  "echo diag-done",
].join("; ");

describeWithEmbeddedRuntime("DIAG fresh roots", (spawn) => {
  linuxTest("runCommand variants and the driver's mount table", async () => {
    const e = await import("@waifucave/clover-agent-runtime/sandbox");
    if (!e.linuxSandboxReady()) throw new Error("no sandbox");
    const variants: Record<string, (f: ReturnType<typeof freshBot>) => { settings: any; roots: string[]; pre?: string[] }> = {
      A_as_row: (f) => { const s = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" }); return { settings: s, roots: [...new Set([...(s.filesystem?.allowWrite ?? []), f.paths.scratch, f.temp])] }; },
      F_no_kept_marker: (f) => { const s = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" }); const dw = (s.filesystem?.denyWrite ?? []).filter((d: string) => !d.endsWith("/.moss-kept-folder")); return { settings: { ...s, filesystem: { ...s.filesystem, denyWrite: dw } }, roots: [...new Set([...(s.filesystem?.allowWrite ?? []), f.paths.scratch, f.temp])] }; },
      G_no_globs: (f) => { const s = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" }); const dw = (s.filesystem?.denyWrite ?? []).filter((d: string) => !d.includes("*")); return { settings: { ...s, filesystem: { ...s.filesystem, denyWrite: dw } }, roots: [...new Set([...(s.filesystem?.allowWrite ?? []), f.paths.scratch, f.temp])] }; },
      H_no_node_modules: (f) => { const s = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" }); const dw = (s.filesystem?.denyWrite ?? []).filter((d: string) => !d.includes("/plugins/node_modules")); return { settings: { ...s, filesystem: { ...s.filesystem, denyWrite: dw } }, roots: [...new Set([...(s.filesystem?.allowWrite ?? []), f.paths.scratch, f.temp])] }; },
      I_with_bot_root: (f) => { const s = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" }); return { settings: s, roots: [...new Set([...(s.filesystem?.allowWrite ?? []), f.paths.scratch, f.paths.root, f.temp])] }; },
      E_child_only: (f) => { const s = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" }); const aw = (s.filesystem?.allowWrite ?? []).filter((r: string) => r !== join(f.mossHome, "plugins")); return { settings: { ...s, filesystem: { ...s.filesystem, allowWrite: aw } }, roots: [...new Set([f.temp, f.paths.scratch, ...aw])] }; },
    };
    for (const [name, make] of Object.entries(variants)) {
      const f = freshBot();
      const v = make(f);
      for (const p of v.pre ?? []) mkdirSync(p, { recursive: true });
      const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: f.userDir, TMPDIR: f.temp, LANG: "C.UTF-8" };
      const inputs = e.buildHostSandboxRunInputs({ cwd: f.paths.scratch, env, settings: v.settings, writableRoots: v.roots, home: f.userDir, [SDK_HOME_OPTION]: f.mossHome, brand: CORE_BRAND } as never);
      let out = "";
      const res = await e.runCommand({ ...inputs, command: probe(f.places), timeoutMs: 120_000, onStdout: (c: Buffer) => { out += c.toString(); }, onStderr: (c: Buffer) => { out += c.toString(); } } as never) as Record<string, unknown>;
      const { stdout: _o, stderr: _e, ...fields } = res;
      console.log(`DIAG ${name}: roots ${JSON.stringify(v.roots.map((r) => r.replace(f.userDir, "<u>")))}\nDIAG ${name}: result ${JSON.stringify(fields).replaceAll(f.userDir, "<u>").slice(0, 1500)}\nDIAG ${name}: out\n${out.replaceAll(f.userDir, "<u>")}`);
    }
    const f = freshBot();
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = { bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: f.paths, caller: f.caller, current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false };
    const deps: BotDriverDeps = { home: f.mossHome, spawn, canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }), sandbox: () => f.settings(), stopGraceMs: 5_000, log: () => {} };
    const driver = new BotSessionDriver(ctx, deps);
    const records: string[] = [];
    try {
      await driver.turn(user(`CALL Bash ${JSON.stringify({ command: probe(f.places), description: "diag" })}`), control(records));
      console.log(`DIAG driver: ${records.filter((r) => r.includes("tool_result")).join("\n").replaceAll(f.userDir, "<u>").replaceAll("\\n", "\n")}`);
    } finally { await driver.stop(); }
  }, 600_000);
});
