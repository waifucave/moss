// CI only: lane XC's fake holder (packages/core/src/mount/fake-holder.ts, fetched from its branch on the runner) served
// with what the e2e rows need beyond its own command line: the hello's `watch`, `mount.tree`'s `watched`, and the
// engine's notifications. A real engine forwards each change its watch on the holder reports as `mount.invalidate`;
// here the e2e script plays that watch by writing lines to the control file:
//   invalidate <path>      → mount.invalidate {paths: [path]}
//   unwatched <path>       → mount.unwatched {path}
//   end <reason>           → mount.end {reason}
//
//   bun native/mount/ci/holder.ts --socket P --root DIR [--watch mount|subtrees|none] [--watched] [--delay-ms N]
//       [--silent-after N] [--read-only] [--control FILE]      (the token: the first line of stdin)
// The workflow copies this file beside the fake holder (packages/core/src/mount/ci-holder.ts, never committed there), so
// both resolve the protocol package the same way.
import { FakeHolder, MountRefusal, SocketOut } from "./fake-holder.ts";
import { encodeLine, LineDecoder } from "@waifucave/moss-protocol";
import { existsSync, readFileSync } from "node:fs";

const arg = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const socket = arg("--socket"), root = arg("--root");
if (!socket || !root) { console.error("usage: holder.ts --socket P --root DIR [--watch W] [--watched] [--delay-ms N] [--silent-after N] [--read-only] [--control F]"); process.exit(2); }
const token = ((await new Response(Bun.stdin.stream()).text()).split("\n")[0] ?? "").trim();
const watch = (arg("--watch") ?? "none") as "mount" | "subtrees" | "none";
const delayMs = Number(arg("--delay-ms") ?? 0);
const silentAfter = arg("--silent-after") === undefined ? undefined : Number(arg("--silent-after"));
const control = arg("--control");
const holder = new FakeHolder({ root, token, watch, watched: process.argv.includes("--watched"), readOnly: process.argv.includes("--read-only") });

let out: SocketOut | undefined;
let taken = false;
let answered = 0;
// The control file's "failwrites" line: every mount.write from then on is refused (EIO), as a far computer that can no
// longer write the file; "okwrites" ends it.
let failWrites = false;
const calls = new Map<string, number>();
Bun.listen<{ decoder: LineDecoder }>({
  unix: socket,
  socket: {
    open(s) { if (taken) { s.end(); return; } taken = true; s.data = { decoder: new LineDecoder() }; out = new SocketOut(s); },
    drain() { out?.drain(); },
    close() { console.log(`calls ${JSON.stringify(Object.fromEntries(calls))}`); },
    async data(_s, chunk) {
      for (const line of _s.data.decoder.push(chunk)) {
        let msg: { id?: number | string; method?: string; params?: unknown };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === undefined || typeof msg.method !== "string") continue;
        if (silentAfter !== undefined && answered >= silentAfter) continue;
        answered++;
        calls.set(msg.method, (calls.get(msg.method) ?? 0) + 1);
        void (async () => {
          let reply: unknown;
          try {
            if (failWrites && msg.method === "mount.write") throw new MountRefusal("EIO", "the far computer refused the write");
            reply = { jsonrpc: "2.0", id: msg.id, result: await holder.handle(msg.method!, msg.params) };
          }
          catch (e) {
            const r = e instanceof MountRefusal ? e : new MountRefusal("EIO", "failed");
            reply = { jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: r.message, data: { errno: r.errno, message: r.message } } };
          }
          if (delayMs) await Bun.sleep(delayMs);
          out?.write(encodeLine(reply));
        })();
      }
    },
  },
});

if (control) {
  let done = 0;
  setInterval(() => {
    if (!existsSync(control) || !out) return;
    const lines = readFileSync(control, "utf8").split("\n").filter((l) => l !== "");
    for (const l of lines.slice(done)) {
      const [verb, ...rest] = l.split(" ");
      if (verb === "failwrites") { failWrites = true; continue; }
      if (verb === "okwrites") { failWrites = false; continue; }
      const p = rest.join(" ");
      const note = verb === "invalidate" ? { method: "mount.invalidate", params: { paths: [p] } }
        : verb === "unwatched" ? { method: "mount.unwatched", params: { path: p } }
        : verb === "end" ? { method: "mount.end", params: { reason: p } } : undefined;
      if (note) out.write(encodeLine({ jsonrpc: "2.0", ...note }));
    }
    done = lines.length;
  }, 10);
}
console.log(`holder: ${socket} over ${root}, watch ${watch}`);
