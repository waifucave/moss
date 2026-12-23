// The host half and its program in the Seatbelt profile the engine gives this plugin (`hostProcessFence`, `pluginFenceProfile`): it writes down a sentence and
// speaks one there, with no network of its own (the engine gives it at most its proxy). German has no model on the runner yet: the first `listen`
// in it has macOS fetch it, as at a person's first press in his language. What it spoke is written down again, which only works at the 24 kHz it says it speaks at.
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
const raw = (language) => new Response(Bun.spawn([v.PROGRAM, "ready", "--language", language], { stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).json();
const t = performance.now();
const ready = await v.ready({ language: "en" });
const heard = await v.listen({ audio: Uint8Array.from(Buffer.from(${JSON.stringify(audio)}, "base64")), format: "pcm16-16k", language: "en" }, ctx);
const ms = Math.round(performance.now() - t);
const to16 = (bytes) => {
  const from = new Int16Array(bytes.slice(0, bytes.byteLength & ~1)), to = new Int16Array(Math.floor((from.length * 2) / 3));
  for (let i = 0; i < to.length; i++) { const x = i * 1.5, a = Math.floor(x); to[i] = Math.round(from[a] + ((from[a + 1] ?? from[a]) - from[a]) * (x - a)); }
  return new Uint8Array(to.buffer);
};
// As MOSS Voice asks for a coding session's answer.
const said = await new Response(await v.speak({ text: "Please rename the function and run the tests again.", voice: "default", format: "pcm16-24k" }, ctx)).arrayBuffer();
const again = await v.listen({ audio: to16(said), format: "pcm16-16k", language: "en" }, ctx);
const german = await new Response(await v.speak({ text: "Bitte starte die Tests noch einmal.", language: "de" }, ctx)).arrayBuffer();
const before = await raw("de");
const first = performance.now();
const deutsch = await v.listen({ audio: to16(german), format: "pcm16-16k", language: "de" }, ctx);
const firstMs = Math.round(performance.now() - first);
const after = await raw("de");
const net = await fetch("https://example.com", { signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
console.log("[fenced] " + JSON.stringify({ ready, heard, ms, spoken_seconds_at_24k: said.byteLength / 48000, spoken_heard_again: again.text, german_before: before.why || "ready", german: deutsch.text, german_ms: firstMs, german_after: after.why || "ready", network: net }));
if (!/rename the function/i.test(heard.text) || !/rename the function/i.test(again.text) || before.why !== "model" || !/Tests/i.test(deutsch.text) || after.ready !== true || net) process.exit(1);
`;
const p = Bun.spawn(["/usr/bin/sandbox-exec", "-p", profile, process.execPath, "-e", script], { cwd: plugin, stdout: "inherit", stderr: "inherit", env: { HOME: user, TMPDIR: tmp, PATH: "/usr/bin:/bin" } });
process.exit(await p.exited);
