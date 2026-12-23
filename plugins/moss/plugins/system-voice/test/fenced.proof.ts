// The host half and its program in the Seatbelt profile the engine gives this plugin (`hostProcessFence`, `pluginFenceProfile`): it writes down a sentence and
// speaks one there, with no network of its own. Run by test/probe.sh on a runner's Mac only, with a recording of the sentence.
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
const t = performance.now();
const ready = await v.ready({ language: "en" });
const heard = await v.listen({ audio: Uint8Array.from(Buffer.from(${JSON.stringify(audio)}, "base64")), format: "pcm16-16k", language: "en" }, ctx);
const ms = Math.round(performance.now() - t);
const said = await new Response(await v.speak({ text: "The build is green.", language: "en" }, ctx)).arrayBuffer();
const net = await fetch("https://example.com", { signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
console.log("[fenced] " + JSON.stringify({ ready, heard, ms, spoken: said.byteLength, network: net }));
if (!/rename the function/i.test(heard.text) || said.byteLength < 20000 || net) process.exit(1);
`;
const p = Bun.spawn(["/usr/bin/sandbox-exec", "-p", profile, process.execPath, "-e", script], { cwd: plugin, stdout: "inherit", stderr: "inherit", env: { HOME: user, TMPDIR: tmp, PATH: "/usr/bin:/bin" } });
process.exit(await p.exited);
