// CI only (lane WM's Windows prototype rows): the engine's side of ONE mount, as a stand-in. It spawns the Windows
// helper the way the engine would (the token on stdin, then the link on stdin and stdout), and answers every request
// from a plain folder through lane XC's fake holder (packages/core/src/mount/fake-holder.ts). The rows drive it with a
// control file, one command a line:
//   callers <generation> <json [{"sid":"<account SID>/<logon SID>","access":"r"|"rw"}, ...]>   → mount.callers
//   freeze | thaw                                                                              → stop / resume answering
//   slow <ms>                                                                                  → answer every request <ms> late
//   heartbeat <everyMs> <timeoutMs>                                                            → ping the helper; end it when a ping goes unanswered
//   deny <path> | allow <path>                                                                 → the holder refuses / serves that file's reads (a read rule)
//   invalidate all | invalidate <path> ...                                                     → mount.invalidate
//   end <reason>                                                                               → mount.end
//   close                                                                                      → close the link (the helper's stdin)
// `--watched-max <ms>`: the hello's `cache.watchedMaxMs` (a row's short backstop). `--cache-ttl-ms <ms>`: its short lifetimes.
// `--deadline-ms <ms>`: the hello's `deadlineMs` (1500 when not given: the rows written for that deadline keep it, whatever
// the contract's own value; the slow-link rows give theirs).
// Every request is logged as a JSON line {t, method, path, as} (and the helper's stderr as {helper}); the log is what
// the rows read their evidence from.
//   bun native/mount/ci/windows/engine.ts --helper <exe> --mount <scratch\home\Computer> --root <folder> --control <file> --log <file>
import { FakeHolder, MountRefusal } from "../../../../packages/core/src/mount/fake-holder.ts";
import { appendFileSync, existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

const arg = (k: string): string => { const i = process.argv.indexOf(k); if (i < 0 || !process.argv[i + 1]) { console.error(`missing ${k}`); process.exit(2); } return process.argv[i + 1]!; };
const helper = arg("--helper"), mount = arg("--mount"), root = arg("--root"), control = arg("--control"), log = arg("--log");
const note = (o: Record<string, unknown>) => appendFileSync(log, JSON.stringify({ t: Date.now(), ...o }) + "\n");

// --expect: the scratch folder's and home's identity (volume serial and file id), as the engine reads them.
const idOf = (p: string) => { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; };
const home = dirname(mount), scratch = dirname(home);
// `--expect` given: the identities recorded when the folders were made (the real engine's way); else read now.
const given = process.argv.indexOf("--expect");
const expect = given >= 0 && process.argv[given + 1] ? process.argv[given + 1]! : `${idOf(scratch)},${idOf(home)}`;
const token = randomBytes(32).toString("hex");
const holder = new FakeHolder({ root, token, computer: "Studio" });

// `--hostile` (R7): a holder that serves, beside the real folder, `hostile` (names Windows would read otherwise, case
// collisions, `a:b`, trailing dots and spaces, a 300-character name, entries claiming to be links to C:\ and to a UNC
// share, a file whose size changes between answers and whose reads come back longer than asked), `hostile-utf16` (a name
// that isn't valid UTF-16), and `million` (a million entries, a page at a time).
const hostile = process.argv.includes("--hostile");
const HOSTILE = ["CON", "nul.txt", "COM1", "LPT\u00b9", "CONIN$", "a:b", "trail.", "trail ", "x".repeat(300), "Case", "case", "ok.txt", "link-to-c", "link-to-unc", "growing.txt"];
const at = (type: string, size = 0, id = 7) => ({ id: String(id), type, size, mode: 0o644, mtimeMs: Date.now(), ctimeMs: Date.now(), nlink: 1, ...(type === "symlink" ? { target: "C:\\" } : {}) });
const hostileAnswer = (method: string, p: Record<string, unknown>): unknown | undefined => {
  if (!hostile) return undefined;
  const path = String(p["path"] ?? "");
  if (method === "mount.getattr") {
    if (path === "hostile" || path === "million" || path === "hostile-utf16") return { attr: at("dir") };
    if (path.startsWith("hostile/")) {
      const n = path.slice(8);
      if (n === "link-to-c" || n === "link-to-unc") return { attr: at("symlink") };
      if (n === "growing.txt") return { attr: at("file", 100 + Math.floor(Math.random() * 100000)) };
      return HOSTILE.includes(n) ? { attr: at("file", 5) } : { attr: null };
    }
    if (path.startsWith("million/")) return { attr: at("file", 1) };
  }
  if (method === "mount.readdir") {
    if (path === "hostile") return { entries: HOSTILE.map((name, i) => ({ name, attr: name.startsWith("link") ? at("symlink", 0, 100 + i) : at("file", 5, 100 + i) })) };
    if (path === "hostile-utf16") return { entries: [{ name: "fine.txt", attr: at("file") }, { name: "bad\ud800name", attr: at("file") }] };
    if (path === "million") {
      const from = Number(p["cookie"] ?? 0), limit = Math.min(Number(p["limit"] ?? 1024), 4096);
      const entries = Array.from({ length: Math.max(0, Math.min(limit, 1_000_000 - from)) }, (_, i) => ({ name: `n${String(from + i).padStart(7, "0")}`, attr: at("file", 1, 1000 + from + i) }));
      return from + entries.length < 1_000_000 ? { entries, cookie: String(from + entries.length) } : { entries };
    }
  }
  if (method === "mount.read" && path.startsWith("hostile/")) {
    // Longer than asked, and a different length each time.
    const len = Number(p["length"] ?? 0) * 2 + Math.floor(Math.random() * 64);
    return { data: Buffer.alloc(len, 65).toString("base64"), eof: false };
  }
  return undefined;
};
note({ event: "start", expect });
// A point a helper that died left behind is cleared first (MountManager's clearLeftover on Windows), by the helper, by handle.
{
  const c = Bun.spawnSync([helper, "--clear-leftover", "--mount", mount, "--expect", expect], { stdout: "pipe", stderr: "pipe" });
  note({ event: "clear-leftover", code: c.exitCode, out: (c.stdout.toString() + c.stderr.toString()).trim().slice(0, 300) });
}

// `--helper-trace` (the first-listing measurement, lane WL1): the helper told to say its `--trace` lines, which land in the log.
const child = Bun.spawn([helper, "--mount", mount, "--expect", expect, ...(process.argv.includes("--helper-trace") ? ["--trace"] : [])], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
child.stdin.write(`${token}\n`);
child.stdin.flush();
const send = (o: unknown) => { try { child.stdin.write(JSON.stringify(o) + "\n"); child.stdin.flush(); } catch { /* gone */ } };

let frozen = false;
// Requests in flight on the link, counted at this end (a row's evidence of the helper's own limit).
let inflightNow = 0, inflightMax = 0;
const denied = new Set<string>();
const deniedWrites = new Set<string>();
const hidden = new Set<string>();
const watchedMax = process.argv.indexOf("--watched-max") >= 0 ? Number(process.argv[process.argv.indexOf("--watched-max") + 1]) : null;
const deadlineMs = process.argv.indexOf("--deadline-ms") >= 0 ? Number(process.argv[process.argv.indexOf("--deadline-ms") + 1]) : 1500;
// `--cache-ttl-ms <ms>`: the hello's `cache.attrTtlMs` and `entryTtlMs` (a row whose kept copy must outlive any stall of
// the runner, so only an invalidation can change what is served).
const cacheTtl = process.argv.indexOf("--cache-ttl-ms") >= 0 ? Number(process.argv[process.argv.indexOf("--cache-ttl-ms") + 1]) : null;
let slowMs = 0;
// The heartbeat (the review's change 2): a ping every `every` ms; one unanswered after `timeout` ms ends the helper, the
// only thing that frees callers blocked on it.
const pings = new Map<number, number>();
let pingId = 1_000_000_000;
let beat: ReturnType<typeof setInterval> | null = null;
const heartbeat = (every: number, timeout: number) => {
  if (beat !== null) clearInterval(beat);
  beat = setInterval(() => {
    const now = Date.now();
    for (const [, at] of pings) {
      if (now - at > timeout) {
        note({ event: "watchdog", unansweredMs: now - at });
        try { child.kill(); } catch { /* gone */ }
        if (beat !== null) clearInterval(beat);
        return;
      }
    }
    const id = ++pingId;
    pings.set(id, now);
    send({ jsonrpc: "2.0", id, method: "mount.ping" });
  }, every);
};
(async () => {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of child.stderr) {
    buf += dec.decode(chunk);
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) { note({ helper: buf.slice(0, i).trimEnd() }); buf = buf.slice(i + 1); }
  }
})();

(async () => {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of child.stdout) {
    buf += dec.decode(chunk);
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let msg: { id?: number; method?: string; params?: Record<string, unknown> };
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && typeof msg.method !== "string") { pings.delete(msg.id); continue; }
      if (msg.id === undefined || typeof msg.method !== "string") continue;
      const p = msg.params ?? {};
      note({ method: msg.method, path: p["path"], as: p["as"], frozen });
      if (frozen) continue;
      void (async () => {
        inflightNow++;
        if (inflightNow > inflightMax) inflightMax = inflightNow;
        if (slowMs > 0 && msg.method !== "mount.hello" && msg.method !== "mount.mounted" && msg.method !== "mount.callersApplied") await new Promise((r) => setTimeout(r, slowMs));
        let reply: unknown;
        try {
          let result: unknown;
          if (msg.method === "mount.mounted") { note({ event: "mounted", params: p }); result = { ok: true }; }
          else if (msg.method === "mount.callersApplied") { note({ event: "applied", generation: p["generation"] }); result = { ok: true }; }
          else if (msg.method === "mount.read" && denied.has(String(p["path"]))) throw new MountRefusal("EACCES", "a read rule refuses it");
          // A read rule refuses the file's bytes however they are asked for (as the engine's read judge does): `mount.open`
          // refused, and a listing's inline data left out (`refused`).
          else if (msg.method === "mount.open" && denied.has(String(p["path"]))) throw new MountRefusal("EACCES", "a read rule refuses it");
          else if (msg.method === "mount.write" && deniedWrites.has(String(p["path"]))) { note({ event: "write-refused", path: p["path"] }); throw new MountRefusal("EACCES", "a rule refuses writes to it"); }
          else if (msg.method === "mount.getattr" && hidden.has(String(p["path"]).split("/").pop()!)) result = { attr: null };
          else if (msg.method === "mount.open" && hidden.has(String(p["path"]).split("/").pop()!)) throw new MountRefusal("ENOENT", "not there");
          // The hostile holder's made-up entries answer `mount.open` as an engine without it would: the helper asks again by getattr.
          else if (msg.method === "mount.open" && hostile && /^(hostile|hostile-utf16|million)(\/|$)/.test(String(p["path"] ?? ""))) throw new MountRefusal("ENOTSUP", "no such request");
          else result = hostileAnswer(msg.method!, p) ?? await holder.handle(msg.method!, p);
          if (msg.method === "mount.readdir" && hidden.size > 0 && result && Array.isArray((result as { entries?: unknown[] }).entries)) {
            const r = result as { entries: { name: string }[] };
            r.entries = r.entries.filter((e) => !hidden.has(e.name));
          }
          if (msg.method === "mount.readdir" && denied.size > 0 && result && Array.isArray((result as { entries?: unknown[] }).entries)) {
            const dirPath = String(p["path"] ?? "");
            for (const e of (result as { entries: { name: string; data?: string; refused?: true }[] }).entries) {
              if (denied.has(dirPath === "" ? e.name : `${dirPath}/${e.name}`) && e.data !== undefined) { delete e.data; e.refused = true; }
            }
          }
          if (msg.method === "mount.hello" && watchedMax !== null) (result as { cache: { watchedMaxMs: number } }).cache.watchedMaxMs = watchedMax;
          if (msg.method === "mount.hello" && cacheTtl !== null) { const c = (result as { cache: { attrTtlMs: number; entryTtlMs: number } }).cache; c.attrTtlMs = cacheTtl; c.entryTtlMs = cacheTtl; note({ event: "cacheTtl", ms: cacheTtl }); }
          if (msg.method === "mount.hello") { (result as { deadlineMs: number }).deadlineMs = deadlineMs; note({ event: "deadline", ms: deadlineMs }); }
          reply = { jsonrpc: "2.0", id: msg.id, result };
        } catch (e) {
          const r = e instanceof MountRefusal ? e : new MountRefusal("EIO", "failed");
          reply = { jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: r.message, data: { errno: r.errno, message: r.message } } };
        }
        inflightNow--;
        send(reply);
      })();
    }
  }
})();

let done = 0;
setInterval(() => {
  if (!existsSync(control)) return;
  const lines = readFileSync(control, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
  for (const l of lines.slice(done)) {
    const [verb, ...rest] = l.trim().split(" ");
    if (verb === "callers") {
      const generation = Number(rest[0]);
      const callers = JSON.parse(rest.slice(1).join(" ")) as unknown[];
      note({ event: "callers", generation, callers });
      send({ jsonrpc: "2.0", method: "mount.callers", params: { generation, callers } });
    } else if (verb === "freeze") { frozen = true; note({ event: "freeze" }); }
    else if (verb === "thaw") { frozen = false; note({ event: "thaw" }); }
    else if (verb === "deny") { denied.add(rest.join(" ")); note({ event: "deny", path: rest.join(" ") }); }
    else if (verb === "denywrite") { deniedWrites.add(rest.join(" ")); note({ event: "denywrite", path: rest.join(" ") }); }
    else if (verb === "hide") { hidden.add(rest.join(" ")); note({ event: "hide", name: rest.join(" ") }); }
    else if (verb === "allow") { denied.delete(rest.join(" ")); note({ event: "allow", path: rest.join(" ") }); }
    else if (verb === "invalidate") {
      const all = rest[0] === "all";
      send({ jsonrpc: "2.0", method: "mount.invalidate", params: { paths: all ? [] : rest, all } });
      note({ event: "invalidate", all, paths: all ? [] : rest });
    }
    else if (verb === "report") { note({ event: "inflight", max: inflightMax, now: inflightNow }); inflightMax = inflightNow; }
    else if (verb === "slow") { slowMs = Number(rest[0] ?? 0); note({ event: "slow", ms: slowMs }); }
    else if (verb === "heartbeat") { heartbeat(Number(rest[0] ?? 500), Number(rest[1] ?? 3000)); note({ event: "heartbeat", every: Number(rest[0]), timeout: Number(rest[1]) }); }
    else if (verb === "end") { send({ jsonrpc: "2.0", method: "mount.end", params: { reason: rest.join(" ") } }); }
    else if (verb === "close") { note({ event: "close" }); try { child.stdin.end(); } catch { /* gone */ } }
  }
  done = lines.length;
}, 20);

const code = await child.exited;
note({ event: "helper-exit", code });
process.exit(0);
