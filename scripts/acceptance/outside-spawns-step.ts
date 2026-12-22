// A plugin's own spawned program (`host.outside.spawns`, `api.outside.spawn`): a folder plugin that declares one spawn, an
// echo (`cat` on macOS and Linux; on Windows the run's own Bun running a one-line echo script), gets its OK; its host half
// spawns it, writes a marker to its input, reads the marker back from its output, stops it (`outside.stop`) and sees `exited`
// say it was stopped; then spawns it again, writes a marker, closes its input and sees its output end and `exited` say it
// ended with code 0 (an exit after the input was closed is one that was asked for). No window is involved: the plugin's own
// command answers what its host half saw. Kept apart from run.ts (which starts a run when loaded) so the verdict is unit-tested.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, leave, until, type ExampleCtx } from "./example-steps";

export const OUTSIDE_SPAWNS_STEP = "a plugin's own spawned program: its OK card says it runs a program as you outside MOSS's sandbox, keeps it running and talks to it through its input and output; its host half's outside.spawn gives working streams (a marker written to its input comes back on its output), outside.stop stops it and exited says so, and a second spawn whose input is closed ends with its output ending and exited saying code 0";

export const SPAWNS_ID = "acc-spawns";
/** The spawn's name in the manifest. */
export const SPAWNS_NAME = "echo";
/** The marker the host half writes and must read back. */
export const SPAWNS_MARKER = "ACCEPTANCE-SPAWN-MARKER";

/** The host half: `report` spawns the echo, round-trips the marker, stops it, then spawns it again and closes its input. */
const HOST = [
  "// The acceptance run's spawns fixture (written by the run).",
  "let api;",
  "export async function start(a) { api = a; }",
  "export async function stop() {}",
  "const enc = new TextEncoder();",
  "const dec = new TextDecoder();",
  "const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what + \" didn't happen within \" + ms + \" ms\")), ms))]);",
  "async function readUntil(reader, marker) {",
  "  let text = \"\";",
  "  while (!text.includes(marker)) {",
  "    const x = await within(reader.read(), 15000, \"the output\");",
  "    if (x.done) break;",
  "    text += dec.decode(x.value, { stream: true });",
  "  }",
  "  return text.includes(marker);",
  "}",
  "export async function report(args) {",
  "  const out = {};",
  "  try {",
  `    const a = await api.outside.spawn(args.program, args.args, { name: "${SPAWNS_NAME}" });`,
  "    const w = a.stdin.getWriter();",
  "    const r = a.stdout.getReader();",
  `    await w.write(enc.encode("${SPAWNS_MARKER} one\\n"));`,
  `    out.echoed = await readUntil(r, "${SPAWNS_MARKER} one");`,
  `    await api.outside.stop("${SPAWNS_NAME}");`,
  "    out.stopped = await within(a.exited, 15000, \"exited after the stop\");",
  `    const b = await api.outside.spawn(args.program, args.args, { name: "${SPAWNS_NAME}" });`,
  "    const w2 = b.stdin.getWriter();",
  "    const r2 = b.stdout.getReader();",
  `    await w2.write(enc.encode("${SPAWNS_MARKER} two\\n"));`,
  "    await w2.close();",
  "    let text = \"\";",
  "    for (;;) {",
  "      const x = await within(r2.read(), 15000, \"the output's end\");",
  "      if (x.done) break;",
  "      text += dec.decode(x.value, { stream: true });",
  "    }",
  `    out.second = text.includes("${SPAWNS_MARKER} two");`,
  "    out.ended = await within(b.exited, 15000, \"exited after the input closed\");",
  "  } catch (e) { out.error = String((e && e.message) || e).slice(0, 300); }",
  "  return out;",
  "}",
  "",
].join("\n");

export interface SpawnsFixture { dir: string; program: string; args: string[] }

/** The plugin (`src/acc-spawns`): the echo is `/bin/cat` on macOS and Linux, and on Windows `bun` (the run's own, an absolute path)
 *  running a one-line script that pipes its input to its output. */
export function writeSpawns(src: string, bin: string, bun: string, windows: boolean = process.platform === "win32"): SpawnsFixture {
  const dir = join(src, SPAWNS_ID);
  mkdirSync(join(dir, "host"), { recursive: true });
  let program = "/bin/cat";
  let args: string[] = [];
  if (windows) {
    mkdirSync(bin, { recursive: true });
    const script = join(bin, "acc-spawns-echo.js");
    writeFileSync(script, "process.stdin.pipe(process.stdout);\n");
    program = bun;
    args = [script];
  }
  writeFileSync(join(dir, "moss.json"), `${JSON.stringify({
    manifest: 1, id: SPAWNS_ID, name: "Spawns echo", version: "1.0.0", engines: { moss: "^1.0.0" },
    host: { entry: "host/index.js", runtime: "bun", process: "own", outside: { spawns: [{ name: SPAWNS_NAME, program }] } },
    contributes: {
      commands: [{ name: "report", description: "Spawns its echo and says what its streams did", handler: "report", args: { type: "object", properties: { program: { type: "string", maxLength: 1024 }, args: { type: "array", maxItems: 4, items: { type: "string", maxLength: 1024 } } }, additionalProperties: false } }],
    },
  }, null, 2)}\n`);
  writeFileSync(join(dir, "package.json"), "{\"type\":\"module\"}\n");
  writeFileSync(join(dir, "host", "index.js"), HOST);
  return { dir, program, args };
}

/** What `report` answered: what its host half saw, or why a call failed. */
export interface SpawnsReport {
  echoed?: boolean;
  stopped?: { code: number | null; signal: string | null; why?: string };
  second?: boolean;
  ended?: { code: number | null; signal: string | null; why?: string };
  error?: string;
}

/** What is wrong with the row; empty when the OK card named the spawn, the marker came back, the stop was seen by `exited`, and
 *  a program whose input was closed ended with code 0. */
export function spawnsWrong(o: { card: string; report: SpawnsReport | undefined }): string[] {
  const wrong: string[] = [];
  if (!o.card.includes("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running, talking to it through its input and output")) wrong.push("its OK card doesn't say it runs a program as you outside the sandbox and talks to it through its input and output");
  const r = o.report;
  if (r === undefined) return [...wrong, "its report gave nothing"];
  if (r.error !== undefined) wrong.push(`the host half failed: ${r.error}`);
  if (r.echoed !== true) wrong.push("the marker written to the program's input didn't come back on its output");
  if (r.stopped === undefined) wrong.push("exited gave nothing after outside.stop");
  else if (r.stopped.code !== null || !(r.stopped.why ?? "").includes("outside.stop")) wrong.push(`exited after outside.stop said ${JSON.stringify(r.stopped)}, not a null code with why naming outside.stop`);
  if (r.second !== true) wrong.push("the second spawn's marker didn't come back before its output ended");
  if (r.ended === undefined) wrong.push("exited gave nothing after the input was closed");
  else if (r.ended.code !== 0 || r.ended.signal !== null || r.ended.why !== undefined) wrong.push(`exited after the input was closed said ${JSON.stringify(r.ended)}, not code 0`);
  return wrong;
}

const stateOf = async (ctx: ExampleCtx, id: string) => (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin.state;

/** The row: installs the fixture from its folder over the core's door, and reads what its host half saw through the plugin's own command. */
export async function outsideSpawnsStep(ctx: ExampleCtx): Promise<string> {
  const { rpc } = ctx;
  const done: string[] = [];
  const fixture = writeSpawns(join(ctx.root, "spawns-src"), join(ctx.root, "spawns-bin"), process.execPath);
  try {
    const installed = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: fixture.dir } }, 60_000);
    if (installed.id !== SPAWNS_ID) fail(`the fixture installed as ${installed.id}`);
    const ok = await until(`${SPAWNS_ID}'s OK card`, 60_000, async () => (await rpc.request<{ cards: { id: string; kind: string; pluginId?: string }[] }>("card.list", {})).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === SPAWNS_ID));
    const text = JSON.stringify((await rpc.request<{ card: unknown }>("card.get", { id: ok.id })).card);
    await ctx.pressCard(`${SPAWNS_ID}'s OK card`, (c) => c.id === ok.id);
    await until(`${SPAWNS_ID} running after its OK`, 60_000, async () => ((await stateOf(ctx, SPAWNS_ID)) === "running" ? true : undefined));
    done.push(`installed from its folder behind one OK card ${ok.id}`);
    const ran = await rpc.request<{ result?: SpawnsReport }>("command.run", { name: `${SPAWNS_ID}.report`, args: { program: fixture.program, args: fixture.args } }, 120_000);
    const wrong = spawnsWrong({ card: text, report: ran.result });
    if (wrong.length > 0) fail(wrong.join("; "));
    done.push(`outside.spawn of ${fixture.program}: a marker written to its input came back on its output; outside.stop ended it and exited said ${JSON.stringify(ran.result!.stopped)}; a second spawn with its input closed ended with exited ${JSON.stringify(ran.result!.ended)}`);
    return done.join("; ");
  } finally {
    await leave(ctx, SPAWNS_ID);
  }
}
