// The host half and its program in the Seatbelt profile the engine gives this plugin (`hostProcessFence`, `pluginFenceProfile`): it writes down a sentence and
// speaks one there, with no network of its own (the engine gives it at most its proxy). The model of the language is not there yet for this program: the first
// `listen` has macOS fetch it, as at a person's first press. What it spoke is written down again, which only works at the 24 kHz it says it speaks at.
// Run by test/probe.sh on a runner's Mac only, with a recording of the sentence.
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hostProcessFence } from "../../../../../packages/core/src/plugin-host/daemon-host";
import { pluginFenceProfile } from "../../../../../packages/core/src/registry/plugin-fence";

const recording = resolve(process.argv[2]!);
const plugin = realpathSync(join(import.meta.dir, ".."));
const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-voice-fence-")));
const user = realpathSync(process.env.HOME!);
const data = join(home, "plugin-data"), tmp = join(home, "run", "tmp");
for (const d of [data, tmp]) mkdirSync(d, { recursive: true });
const profile = pluginFenceProfile(hostProcessFence({
  mossHome: home, userHome: user, tree: plugin, tmp, data, key: "own:moss/system-voice", reads: [realpathSync(process.execPath)], outsideReads: [], helperReads: [],
  network: "none", execBun: realpathSync(process.execPath), programs: { read: [], write: [] },
}));
const audio = Buffer.from(await Bun.file(recording).arrayBuffer()).toString("base64");
const script = `
const v = await import(${JSON.stringify(join(plugin, "host/index.ts"))});
const ctx = { signal: new AbortController().signal };
const raw = () => new Response(Bun.spawn([v.PROGRAM, "ready", "--language", "en"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).json();
const before = await raw();
const t = performance.now();
const ready = await v.ready({ language: "en" });
const heard = await v.listen({ audio: Uint8Array.from(Buffer.from(${JSON.stringify(audio)}, "base64")), format: "pcm16-16k", language: "en" }, ctx);
const ms = Math.round(performance.now() - t);
const after = await raw();
// As MOSS Voice asks for a coding session's answer.
const said = await new Response(await v.speak({ text: "Please rename the function and run the tests again.", voice: "default", format: "pcm16-24k" }, ctx)).arrayBuffer();
const at24 = new Int16Array(said.slice(0, said.byteLength & ~1)), at16 = new Int16Array(Math.floor((at24.length * 2) / 3));
for (let i = 0; i < at16.length; i++) { const x = i * 1.5, a = Math.floor(x); at16[i] = Math.round(at24[a] + ((at24[a + 1] ?? at24[a]) - at24[a]) * (x - a)); }
const again = await v.listen({ audio: new Uint8Array(at16.buffer), format: "pcm16-16k", language: "en" }, ctx);
const net = await fetch("https://example.com", { signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
console.log("[fenced] " + JSON.stringify({ program_before: before.why || "ready", ready, heard, ms, program_after: after.why || "ready", spoken: said.byteLength, spoken_seconds_at_24k: at24.length / 24000, spoken_heard_again: again.text, network: net }));
if (!/rename the function/i.test(heard.text) || !/rename the function/i.test(again.text) || net) process.exit(1);
`;
const p = Bun.spawn(["/usr/bin/sandbox-exec", "-p", profile, process.execPath, "-e", script], { cwd: plugin, stdout: "inherit", stderr: "inherit", env: { HOME: user, TMPDIR: tmp, PATH: "/usr/bin:/bin" } });
process.exit(await p.exited);
