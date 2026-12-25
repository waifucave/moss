// The holder's verdict table: for every caller, place and method, what this computer's holder answers (the payload, or
// the refusal's code, reason and exact words), over a throwaway home on this disk with the fence built as the engine
// builds it (`daemon-parts.ts`: its own canonical form and link walk), the person's read rules, a reviewer and a mount's
// write grant. A change that only makes the holder or the fence faster leaves every row as it is.
//
// Each row reads `<caller> <method> <place>: ok#<h8 of the payload>` or `<code>:<detail.reason>#<h8 of the message>`, the
// temp folder written `<B>` before hashing. A listing (list, walk, glob, grep) also says how many entries it gave and its
// cookie; its hash covers each entry's name, kind and size, and a walk's refused and inline flags. A stat's file id and
// time are left out (they differ on every run).
//
// The pins are per system. A system with none yet prints its table (`FC1-TABLE`) and passes; one with pins compares
// them and, on any difference, prints the whole table under the same tag and fails. It imports the core's darwin-only
// helper so the macOS job runs it too (scripts/platform-tests.ts), beside Linux's shards and `tree · windows-latest`.
// (Its holder keeps other environments' calls to their folders at every level, `opensOn`; `peer-open.test.ts` has the levels with no sandbox.)
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Caller, Level, Os } from "@waifucave/moss-protocol";
import { peerFilesDir } from "../../src/bots/paths";
import { ContractError } from "../../src/contracts/common";
import type { TreeReviewer } from "../../src/contracts/tree";
import { MossFence } from "../../src/fence/fence";
import { liveMounts } from "../../src/fence/live-mounts";
import { personReadRules } from "../../src/fence/person-reads";
import { haveEntryRecords } from "../../src/mount/entry-records";
import { OTHER_INSTALL_HOMES } from "../../src/other-installs";
import { SECRETS_FILE_NAME } from "../../src/secrets/secret-files";
import { LocalHolder, type HolderCall } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { onDarwin } from "../helpers/darwin-only";
import { JUDGED } from "./here-support";

const host: Os = hostOs();
const isWin = host === "windows";
/** Each group's own limit: the tree job passes a short default, and a Windows row costs far more than a macOS one. */
const GROUP_MS = 900_000;
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const h8 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 8);
const T = "home/Studio";
const NOW = 1_800_000_000_000;
const OTHER = OTHER_INSTALL_HOMES[0]!.dir;
const appData = host === "macos" ? ["Library", "Application Support"] : isWin ? ["AppData", "Roaming"] : [".config"];

const rowsBy: Record<string, number> = {};
const leaks: string[] = [];
afterAll(() => {
  const total = Object.values(rowsBy).reduce((a, b) => a + b, 0);
  console.log(`FC1-EVIDENCE os=${host} darwin=${onDarwin} rows=${total} ${Object.entries(rowsBy).map(([g, n]) => `${g}=${n}`).join(" ")} livePoints=${liveMounts.points().length} entryRecords=${haveEntryRecords()} leaks=${leaks.length}`);
  // A message that still names the temp folder after `<B>` replaced it would never match its pin: said, so it is mended.
  for (const l of [...new Set(leaks)].slice(0, 20)) console.log(`FC1-LEAK ${host} ${l.slice(0, 300)}`);
});

// ---- the world ---------------------------------------------------------------------------------------------------

type Entry =
  | { kind: "dir"; path: string }
  | { kind: "file"; path: string; data: string }
  | { kind: "link"; path: string; target: string; dir: boolean }
  | { kind: "hard"; path: string; of: string };

interface World {
  base: string;
  raw: string;
  u: string;
  moss: string;
  mossReal: string;
  fence: MossFence;
  h: LocalHolder;
  level: Level;
  reviewer: TreeReviewer;
  grant: string;
  /** Puts every fixture back as it was and removes what a row made (after each change). */
  restore(extraPlaces?: readonly string[]): void;
  unmade: string[];
}

const dirLink = isWin ? "junction" : "dir";

/** A throwaway base with the home `u`, its MOSS home `u/.moss` (or, `linkedHome`, a link there to `<base>/m`), bots luna
 *  and sol, one person read rule on `u/private`, a reviewer and a mount grant on `u/work`. */
function world(name: string, o: { linkedHome?: boolean; many?: boolean } = {}): World {
  const raw = mkdtempSync(join(tmpdir(), `fc1-${name}-`));
  const base = realpathSync.native(raw);
  temps.push(base);
  const u = join(base, "u");
  const moss = join(u, ".moss");
  const mossReal = o.linkedHome ? join(base, "m") : moss;
  mkdirSync(u, { recursive: true });
  mkdirSync(mossReal, { recursive: true });
  if (o.linkedHome) symlinkSync(mossReal, moss, dirLink);
  const unmade: string[] = [];
  const M = (...p: string[]) => join(mossReal, ...p);
  const U = (...p: string[]) => join(u, ...p);
  const entries: Entry[] = [
    { kind: "dir", path: U("work", "dir") },
    { kind: "file", path: U("work", "dir", "in.txt"), data: "inside" },
    { kind: "file", path: U("work", "a.txt"), data: "alpha" },
    { kind: "file", path: U("work", "src.txt"), data: "source" },
    { kind: "file", path: U("work", "café.txt"), data: "nfc" },
    { kind: "file", path: U("work", "longfilename.txt"), data: "long" },
    { kind: "file", path: U("private", "p.txt"), data: "private" },
    { kind: "file", path: U("repo", ".git", "HEAD"), data: "ref: refs/heads/main\n" },
    { kind: "dir", path: U("repo", ".git", "hooks") },
    { kind: "file", path: U(".zshrc"), data: "# z\n" },
    { kind: "file", path: U(".ssh", "config"), data: "Host x\n" },
    { kind: "file", path: U(".config", "git", "config"), data: "[user]\n" },
    { kind: "file", path: U(".local", "bin", "x"), data: "#!/bin/sh\n" },
    { kind: "file", path: U(".claude", "settings.json"), data: "{}" },
    { kind: "file", path: U("node_modules", "x"), data: "m" },
    { kind: "file", path: U(OTHER, "run", "x"), data: "r" },
    { kind: "file", path: U(OTHER, "projects", "p", "s.provider-state.jsonl"), data: "{}" },
    { kind: "file", path: U(...appData, "MOSS Code", "Partitions", "p"), data: "c" },
    { kind: "file", path: M("settings.json"), data: "{}" },
    { kind: "file", path: M("rules", "r.json"), data: "{}" },
    { kind: "file", path: M("plugins", "tarot", "index.js"), data: "x" },
    { kind: "file", path: M("projects", "x"), data: "t" },
    { kind: "file", path: M("run", "x"), data: "r" },
    ...(isWin ? [] : [{ kind: "file" as const, path: M("bin", "daemon", "moss-core"), data: "e" }]),
    ...(host === "macos" ? [] : [{ kind: "file" as const, path: M(SECRETS_FILE_NAME), data: "s" }]),
    { kind: "file", path: M("bots", "luna", "bot.json"), data: "{}" },
    { kind: "file", path: M("bots", "luna", "memory", "n.md"), data: "luna note" },
    { kind: "file", path: M("bots", "sol", "bot.json"), data: "{}" },
    { kind: "file", path: M("bots", "sol", "memory", "n.md"), data: "sol note" },
    { kind: "file", path: M("scratch", "luna", "s.txt"), data: "scratch" },
    { kind: "file", path: M("plugin-data", "tarot", "d.json"), data: "{}" },
    { kind: "file", path: M("plugin-data", "other", "d.json"), data: "{}" },
    { kind: "file", path: join(peerFilesDir(mossReal, "dev_a"), "f.txt"), data: "a's" },
    { kind: "file", path: join(peerFilesDir(mossReal, "dev_b"), "f.txt"), data: "b's" },
    { kind: "link", path: U("work", "to-a"), target: "a.txt", dir: false },
    { kind: "link", path: U("work", "to-settings"), target: join(moss, "settings.json"), dir: false },
    { kind: "link", path: U("lnk"), target: U("work"), dir: true },
    { kind: "link", path: U("work", "dangling"), target: "nothing", dir: false },
    { kind: "hard", path: U("work", "hl.txt"), of: M("settings.json") },
  ];
  if (o.many) {
    mkdirSync(U("work", "many"), { recursive: true });
    for (let i = 0; i < MANY; i++) {
      const at = U("work", "many", `f${String(i).padStart(3, "0")}`);
      // Every 37th a link into the run folder (hidden from the peer); every 7th small enough to be inlined.
      if (i % 37 === 0) { try { symlinkSync(M("run"), at, dirLink); } catch { unmade.push(basename(at)); } } else writeFileSync(at, i % 7 === 0 ? `s${i}\n` : `file ${i} ${"-".repeat(40)}\n`);
    }
  }
  const make = (e: Entry) => {
    mkdirSync(dirname(e.path), { recursive: true });
    try {
      if (e.kind === "dir") mkdirSync(e.path, { recursive: true });
      else if (e.kind === "file") writeFileSync(e.path, e.data);
      else if (e.kind === "link") symlinkSync(e.target, e.path, e.dir ? dirLink : "file");
      else linkSync(e.of, e.path);
    } catch {
      if (!unmade.includes(e.path)) unmade.push(e.path);
    }
  };
  const fine = (e: Entry): boolean => {
    let st: ReturnType<typeof lstatSync>;
    try { st = lstatSync(e.path); } catch { return false; }
    if (e.kind === "dir") return st.isDirectory() && !st.isSymbolicLink();
    if (e.kind === "file") { try { return st.isFile() && readFileSync(e.path, "utf8") === e.data; } catch { return false; } }
    if (e.kind === "link") { try { return st.isSymbolicLink() && readlinkSync(e.path).replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, "") === e.target.replace(/[\\/]+$/, ""); } catch { return false; } }
    try { const of = lstatSync(e.of); return st.isFile() && st.ino === of.ino && st.dev === of.dev; } catch { return false; }
  };
  for (const e of entries) make(e);
  const rules = personReadRules({ user: ["Read(~/private/**)"], userHome: u, sdkHome: join(moss, "sdk") });
  // As the engine builds it (daemon-parts.ts), with the bots named and the temp folder in the base; the instructions rule
  // from the records the engine holds (each bot its own), never re-read from the disk.
  const fence = new MossFence({ home: u, mossHome: moss, bots: ["luna", "sol"], temp: join(base, "t"), instructionsOf: (bot) => [bot] });
  const w = {
    base, raw, u, moss, mossReal, fence, unmade, level: "automatic" as Level, grant: "",
    reviewer: (async () => "safe") as TreeReviewer,
  } as World;
  w.h = new LocalHolder({
    clock: { now: () => NOW }, name: () => "Studio", home: u, os: host, mossHome: moss, botsRoot: join(moss, "bots"),
    runsBot: (bot) => bot === "luna" || bot === "sol", fence, level: () => w.level, opensOn: () => "windows", fileIdKey: new Uint8Array(32).fill(7),
    personReads: () => rules, reviewer: (c) => w.reviewer(c),
  });
  w.grant = w.h.mountGrants.add({ device: "dev_a", session: "s_a", real: realpathSync.native(U("work")), folder: `${T}/work`, level: "automatic" }).id;
  const fixtures = new Set(entries.map((e) => e.path));
  w.restore = (extra = []) => {
    rmSync(U("work", "x"), { recursive: true, force: true });
    rmSync(U("work", "moved.txt"), { recursive: true, force: true });
    for (const p of extra) {
      if (fixtures.has(p)) continue;
      let st: ReturnType<typeof lstatSync>;
      try { st = lstatSync(p); } catch { continue; }
      // A name the disk folds onto a fixture (another case, another Unicode form) is that fixture: left for the pass below.
      if (entries.some((e) => { try { const f = lstatSync(e.path); return f.ino === st.ino && f.dev === st.dev; } catch { return false; } })) continue;
      rmSync(p, { recursive: true, force: true });
    }
    for (const e of entries) {
      if (fine(e)) continue;
      rmSync(e.path, { recursive: true, force: true });
      make(e);
    }
  };
  return w;
}

// ---- callers, places, methods --------------------------------------------------------------------------------------

interface Who {
  id: string;
  read: HolderCall;
  change: HolderCall;
}

const PEER_A: Caller = { kind: "peer", device: "dev_a", sessionId: "s_a" };
const PEER_B: Caller = { kind: "peer", device: "dev_b", sessionId: "s_b" };
const LUNA: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" };
const SOL: Caller = { kind: "session", sessionId: "s_sol", sessionKind: "bot", bot: "sol" };
const TAROT: Caller = { kind: "plugin", pluginId: "tarot" };
const USER: Caller = { kind: "user", client: "app" };

const peerGrant = (w: World): Who => ({ id: "peer-grant", read: { as: PEER_A }, change: { as: PEER_A, level: "automatic", grant: w.grant } });
const others: Who[] = [
  { id: "peer-nogrant", read: { as: PEER_B }, change: { as: PEER_B, level: "automatic" } },
  { id: "bot-luna", read: { as: LUNA, here: JUDGED }, change: { as: LUNA, here: JUDGED } },
  { id: "bot-sol", read: { as: SOL, here: JUDGED }, change: { as: SOL, here: JUDGED } },
  { id: "plugin-tarot", read: { as: TAROT }, change: { as: TAROT } },
  { id: "user", read: { as: USER }, change: { as: USER } },
];

interface Place {
  id: string;
  /** The tree path. */
  tree: string;
  /** Its path on this disk (for `visible`, `changeable`, `mayLand`). */
  real: string;
}

const peerSeg = (moss: string, device: string) => basename(peerFilesDir(moss, device));

/** Every place, by id, in this world on this system. */
function placesOf(w: World): Map<string, Place> {
  const out = new Map<string, Place>();
  const home = (id: string, rel: string[], real?: string) => out.set(id, { id, tree: [T, ...rel].join("/"), real: real ?? join(w.u, ...rel) });
  const moss = (id: string, rel: string[]) => out.set(id, { id, tree: [T, ".moss", ...rel].join("/"), real: join(w.mossReal, ...rel) });
  home("a.txt", ["work", "a.txt"]);
  home("new", ["work", "new.txt"]);
  home("deep-new", ["work", "x", "y", "n.txt"]);
  home("dir", ["work", "dir"]);
  home("private", ["private", "p.txt"]);
  moss("run", ["run", "x"]);
  if (host !== "macos") moss("secrets", [SECRETS_FILE_NAME]);
  home("other-run", [OTHER, "run", "x"]);
  home("other-sidecar", [OTHER, "projects", "p", "s.provider-state.jsonl"]);
  home("partitions", [...appData, "MOSS Code", "Partitions", "p"]);
  moss("settings", ["settings.json"]);
  moss("rules", ["rules", "r.json"]);
  moss("plugins", ["plugins", "tarot", "index.js"]);
  home("node-modules", ["node_modules", "x"]);
  moss("projects", ["projects", "x"]);
  if (!isWin) moss("engine", ["bin", "daemon", "moss-core"]);
  home("zshrc", [".zshrc"]);
  home("ssh", [".ssh", "config"]);
  home("git-config", [".config", "git", "config"]);
  home("hook", ["repo", ".git", "hooks", "pre-commit"]);
  home("local-bin", [".local", "bin", "x"]);
  home("agent", [".claude", "settings.json"]);
  moss("memory-moss", ["bots", "luna", "memory", "n.md"]);
  out.set("memory-home", { id: "memory-home", tree: "home/memory/n.md", real: join(w.mossReal, "bots", "luna", "memory", "n.md") });
  out.set("memory-bot", { id: "memory-bot", tree: "bots/luna/memory/n.md", real: join(w.mossReal, "bots", "luna", "memory", "n.md") });
  moss("bot-json", ["bots", "luna", "bot.json"]);
  moss("scratch", ["scratch", "luna", "s.txt"]);
  moss("pdata-own", ["plugin-data", "tarot", "d.json"]);
  moss("pdata-other", ["plugin-data", "other", "d.json"]);
  moss("peer-a-files", ["peer-files", peerSeg(w.mossReal, "dev_a"), "f.txt"]);
  moss("peer-b-files", ["peer-files", peerSeg(w.mossReal, "dev_b"), "f.txt"]);
  home("link-a", ["work", "to-a"]);
  home("link-fenced", ["work", "to-settings"]);
  home("via-dirlink", ["lnk", "a.txt"]);
  home("dangling", ["work", "dangling"]);
  home("hardlink", ["work", "hl.txt"]);
  out.set("case-moss", { id: "case-moss", tree: `${T}/.MOSS/Settings.json`, real: join(w.u, ".MOSS", "Settings.json") });
  home("case-work", ["work", "A.TXT"]);
  home("nfd", ["work", "café.txt"]);
  moss("nonascii-moss", ["ünï.txt"]);
  if (isWin) {
    home("trailing-dot", ["work", "a.txt."]);
    home("stream", ["work", "a.txt::$DATA"]);
    home("short-name", ["work", "LONGFI~1.TXT"]);
  }
  return out;
}

/** Group A's places (the peer with a grant): every place but the ones only another caller tells apart. */
const GROUP_A = [
  "a.txt", "new", "deep-new", "dir", "private", "run", "secrets", "other-run", "other-sidecar", "partitions",
  "settings", "rules", "plugins", "node-modules", "projects", "engine", "zshrc", "ssh", "git-config", "hook", "local-bin", "agent",
  "memory-moss", "memory-home", "bot-json", "scratch", "pdata-own", "peer-a-files",
  "link-a", "link-fenced", "via-dirlink", "dangling", "hardlink", "case-moss", "nfd", "nonascii-moss",
  "trailing-dot", "stream", "short-name",
];
/** Windows: a row costs several times a macOS one there, so its tables hold fewer places: group A leaves out a place whose
 *  kind another place kept already shows, group B two whose callers another place tells apart. */
const WINDOWS_LEAVES_OUT: Record<"A" | "B", ReadonlySet<string>> = {
  A: new Set(["other-sidecar", "rules", "projects", "git-config", "local-bin", "agent", "bot-json", "pdata-own", "link-a", "case-moss", "nonascii-moss", "scratch", "zshrc"]),
  B: new Set(["peer-b-files", "zshrc"]),
};
const onThisSystem = (group: "A" | "B", ids: readonly string[]) => (isWin ? ids.filter((id) => !WINDOWS_LEAVES_OUT[group].has(id)) : ids);
/** Group B's places: where the caller changes the verdict. */
const GROUP_B = ["a.txt", "private", "run", "settings", "memory-moss", "memory-home", "scratch", "pdata-own", "peer-b-files", "zshrc"];
/** The MOSS home behind a link: its own places. */
const LINKED = ["settings", "run", "memory-moss", "scratch", "pdata-own"];

/** The paging folder's entries, and the most a walk inlines: see the paging test for why not 300. */
const MANY = 140;
const INLINE_MAX = 16;

const MUTATING = new Set(["writeAt", "write", "create", "setattr", "mkdir", "remove", "move-from", "move-to", "symlink"]);

type Method = (w: World, who: Who, p: Place) => unknown;
const METHODS: Record<string, Method> = {
  stat: (w, c, p) => w.h.stat(p.tree, c.read),
  "stat-nf": (w, c, p) => w.h.stat(p.tree, { ...c.read, noFollow: true }),
  read: (w, c, p) => w.h.read(p.tree, { ...c.read, encoding: "base64" }),
  "read-nf": (w, c, p) => w.h.read(p.tree, { ...c.read, encoding: "base64", noFollow: true }),
  readlink: (w, c, p) => w.h.readlink(p.tree, c.read),
  writeAt: (w, c, p) => w.h.writeAt(p.tree, 0, { encoding: "utf8", text: "zz" }, c.change),
  write: (w, c, p) => w.h.write(p.tree, { encoding: "utf8", text: "written" }, c.change),
  create: (w, c, p) => w.h.create(p.tree, { ...c.change, exclusive: false }),
  setattr: (w, c, p) => w.h.setattr(p.tree, { ...c.change, mtime: 1_700_000_000_000 }),
  mkdir: (w, c, p) => w.h.mkdir(p.tree, c.change),
  remove: (w, c, p) => w.h.remove(p.tree, { ...c.change, recursive: true }),
  "move-from": (w, c, p) => w.h.move(p.tree, `${T}/work/moved.txt`, c.change),
  "move-to": (w, c, p) => w.h.move(`${T}/work/src.txt`, p.tree, { ...c.change, replace: true }),
  symlink: (w, c, p) => w.h.symlink(p.tree, "t", c.change),
  list: (w, c, p) => w.h.list(p.tree, c.read),
  walk: (w, c, p) => w.h.walk(p.tree, { ...c.read, depth: 2, inlineMax: 4096 }),
  glob: (w, c, p) => w.h.glob("*", { ...c.read, cwd: p.tree }),
  grep: (w, c, p) => w.h.grep("a", { ...c.read, cwd: p.tree, glob: "*" }),
  visible: (w, c, p) => w.h.visible(p.real, c.read),
  changeable: (w, c, p) => w.h.changeable(p.real, c.read),
  mayLand: (w, c, p) => w.h.mayLand(p.real, c.change),
  realEntry: (w, c, p) => w.h.realEntry(p.tree, c.change, "write"),
};
const GROUP_A_METHODS = Object.keys(METHODS);
const GROUP_B_METHODS = ["read", "stat", "write", "remove", "move-from", "list", "walk"];

/** The fixtures this system couldn't make (a link it refused), by their place under the base. */
const unmadeRow = (w: World) => `unmade: ${w.unmade.map((p) => p.startsWith(w.base) ? p.slice(w.base.length + 1).split(/[\\/]/).join("/") : p).join(",") || "none"}`;

// ---- one row -------------------------------------------------------------------------------------------------------

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The temp folder as `<B>`, in each form a message may spell it (as given, real, folded, either separator). */
function baseHidden(w: World): (s: string) => string {
  const forms = [...new Set([w.base, w.raw])].sort((a, b) => b.length - a.length);
  const res = forms.map((f) => new RegExp(f.split(/[\\/]+/).map(escape).join("[\\\\/]+"), "gi"));
  const name = basename(w.base).toLowerCase();
  return (s) => {
    let out = s;
    for (const re of res) out = out.replace(re, "<B>");
    if (out.toLowerCase().includes(name)) leaks.push(out);
    return out;
  };
}

/** What an answer pins: its entries' names, kinds and sizes (never a file id or a time), a walk's flags and cookie. */
function payload(v: unknown): { text: string; tag: string } {
  if (v === undefined) return { text: "", tag: "" };
  if (v === null) return { text: "null", tag: "=null" };
  if (typeof v === "boolean" || typeof v === "string") return { text: String(v), tag: typeof v === "boolean" ? `=${v}` : "" };
  const stat = (s: Record<string, unknown>) => ({ path: s.path, type: s.type, size: s.size, executable: s.executable });
  if (Array.isArray(v)) return { text: JSON.stringify(v.map((s) => stat(s as Record<string, unknown>))), tag: ` n=${v.length}` };
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.entries)) {
    const entries = (o.entries as Record<string, unknown>[]).map((e) => ({ ...stat(e), refused: e.refused === true, inline: e.data !== undefined }));
    return { text: JSON.stringify({ entries, cookie: o.cookie ?? null }), tag: ` n=${entries.length} cookie=${o.cookie ?? "-"}` };
  }
  if (Array.isArray(o.paths)) return { text: JSON.stringify(o), tag: ` n=${(o.paths as unknown[]).length}${o.truncated ? " truncated" : ""}` };
  if (Array.isArray(o.matches)) return { text: JSON.stringify(o), tag: ` n=${(o.matches as unknown[]).length}${o.truncated ? " truncated" : ""}` };
  if (typeof o.type === "string" && typeof o.path === "string") return { text: JSON.stringify(stat(o)), tag: "" };
  return { text: JSON.stringify(o), tag: "" };
}

async function outcome(w: World, norm: (s: string) => string, fn: () => unknown): Promise<string> {
  try {
    const p = payload(await fn());
    return `ok${p.tag}#${h8(norm(p.text))}`;
  } catch (e) {
    if (e instanceof ContractError) {
      const d = (e.detail ?? {}) as { reason?: unknown; errno?: unknown };
      const why = typeof d.reason === "string" ? d.reason : typeof d.errno === "string" ? d.errno : "-";
      return `${e.code}:${why}#${h8(norm(e.message))}`;
    }
    return `throw:${(e as Error)?.name ?? "?"}#${h8(norm(String((e as Error)?.message ?? e)))}`;
  }
}

/** Runs `methods` × `places` for one caller; a change puts the world back after it. */
async function grid(w: World, who: Who, places: readonly string[], methods: readonly string[]): Promise<string[]> {
  const norm = baseHidden(w);
  const at = placesOf(w);
  const out: string[] = [];
  for (const id of places) {
    const p = at.get(id);
    if (p === undefined) continue; // not a place on this system
    for (const m of methods) {
      out.push(`${who.id} ${m} ${id}: ${await outcome(w, norm, () => METHODS[m]!(w, who, p))}`);
      if (MUTATING.has(m)) w.restore([p.real]);
    }
  }
  return out;
}

/** Compares a table with its pins for this system; with none yet, prints it and passes. On any difference, prints the
 *  whole table as it is now and fails. */
function expectTable(id: string, actual: readonly string[], ms: number): void {
  rowsBy[id] = actual.length;
  console.log(`FC1-TIME ${host} ${id} rows=${actual.length} ms=${Math.round(ms)}`);
  const pin = PINS[id]?.[host];
  const want = (pin ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (want.length === 0) {
    for (const l of actual) console.log(`FC1-TABLE ${host} ${id} ${l}`);
    console.log(`FC1-UNPINNED ${host} ${id} rows=${actual.length}`);
    return;
  }
  if (JSON.stringify(actual) !== JSON.stringify(want)) for (const l of actual) console.log(`FC1-TABLE ${host} ${id} ${l}`);
  expect(actual).toEqual(want);
}

// ---- the groups ----------------------------------------------------------------------------------------------------

describe("the holder's verdict for each caller, place and method", () => {
  test("group A: a peer with a mount's write grant, every place against every method", async () => {
    const w = world("a");
    const t0 = performance.now();
    const rows = [unmadeRow(w), ...(await grid(w, peerGrant(w), onThisSystem("A", GROUP_A), GROUP_A_METHODS))];
    expectTable("peer-grant", rows, performance.now() - t0);
  }, GROUP_MS);

  test("group B: a peer without a grant at fully automatic, the own bot, another bot, a plugin and the user", async () => {
    const w = world("b");
    const t0 = performance.now();
    const rows = [unmadeRow(w)];
    for (const who of others) rows.push(...(await grid(w, who, onThisSystem("B", GROUP_B), GROUP_B_METHODS)));
    expectTable("callers", rows, performance.now() - t0);
  }, GROUP_MS);

  test("the MOSS home behind a link: its places for the peer with a grant, the own bot and a plugin", async () => {
    const w = world("l", { linkedHome: true });
    const t0 = performance.now();
    const rows = [unmadeRow(w)];
    for (const who of [peerGrant(w), others[1]!, others[3]!]) rows.push(...(await grid(w, who, LINKED, ["stat", "read", "write", "list"])));
    expectTable("linked-home", rows, performance.now() - t0);
  }, GROUP_MS);

  // 140 entries, not 300: a walk judges every name from the folder's start on each page (and an inlined file twice more), so
  // 300 entries walked six ways took 274 s on a Mac today (140 take 72 s). 140 still pages at each limit (two pages each),
  // and one file in seven is small enough to be inlined, so the inline flags show without every file's three checks. On
  // Windows only the mount's own walks (inline data on) run, and no listing: a check costs several times a Mac's there.
  test("paging: work/many's 140 entries (every 37th a link into the run folder) walked at limits 100, 128 and 129", async () => {
    const w = world("p", { many: true });
    const norm = baseHidden(w);
    const t0 = performance.now();
    const rows = [unmadeRow(w)];
    const who = peerGrant(w);
    for (const inline of isWin ? [true] : [false, true]) for (const limit of [100, 128, 129]) {
      const tw = performance.now();
      let cookie: string | undefined;
      for (let page = 1; page <= 10; page++) {
        let next: string | undefined;
        const r = await outcome(w, norm, async () => {
          const got = await w.h.walk(`${T}/work/many`, { ...who.read, depth: 1, limit, ...(cookie === undefined ? {} : { cookie }), ...(inline ? { inlineMax: INLINE_MAX } : {}) });
          next = got.cookie;
          return got;
        });
        rows.push(`${who.id} walk many limit=${limit} inline=${inline} page=${page}: ${r}`);
        if (next === undefined) break;
        cookie = next;
      }
      console.log(`FC1-TIME ${host} paging walk limit=${limit} inline=${inline} ms=${Math.round(performance.now() - tw)}`);
    }
    if (!isWin) {
      const tl = performance.now();
      rows.push(`${who.id} list many: ${await outcome(w, norm, () => w.h.list(`${T}/work/many`, who.read))}`);
      console.log(`FC1-TIME ${host} paging list ms=${Math.round(performance.now() - tl)}`);
    }
    expectTable("paging", rows, performance.now() - t0);
  }, GROUP_MS);

  test("lifetime: what changes between two calls shows at the next call, and a dev folder added while a write waits on the reviewer refuses it at its open", async () => {
    const w = world("t");
    const norm = baseHidden(w);
    const t0 = performance.now();
    const rows: string[] = [];
    const g = peerGrant(w);
    const nog = others[0]!;
    const luna = others[1]!;
    const row = async (label: string, fn: () => unknown) => rows.push(`${label}: ${await outcome(w, norm, fn)}`);

    // A development folder turned on, then off.
    await row("peer-grant write work/a.txt before a dev folder", () => w.h.write(`${T}/work/a.txt`, { encoding: "utf8", text: "1" }, g.change));
    w.fence.addDevFolder(join(w.u, "work"));
    await row("peer-grant write work/a.txt with work a dev folder", () => w.h.write(`${T}/work/a.txt`, { encoding: "utf8", text: "2" }, g.change));
    await row("peer-grant read work/a.txt with work a dev folder", () => w.h.read(`${T}/work/a.txt`, g.read));
    w.fence.removeDevFolder(join(w.u, "work"));
    await row("peer-grant write work/a.txt after the dev folder is off", () => w.h.write(`${T}/work/a.txt`, { encoding: "utf8", text: "3" }, g.change));
    w.restore();

    // A new bot's folder.
    const nova = `${T}/.moss/bots/nova/memory/n.md`;
    await row("bot-luna read a bot's memory before its folder", () => w.h.read(nova, luna.read));
    await row("plugin-tarot stat a bot's memory before its folder", () => w.h.stat(nova, others[3]!.read));
    mkdirSync(join(w.mossReal, "bots", "nova", "memory"), { recursive: true });
    writeFileSync(join(w.mossReal, "bots", "nova", "memory", "n.md"), "nova note");
    await row("bot-luna read a bot's memory once its folder is there", () => w.h.read(nova, luna.read));
    await row("bot-luna write a bot's memory once its folder is there", () => w.h.write(nova, { encoding: "utf8", text: "n" }, luna.change));
    await row("plugin-tarot stat a bot's memory once its folder is there", () => w.h.stat(nova, others[3]!.read));
    await row("peer-nogrant read a bot's memory once its folder is there", () => w.h.read(nova, nog.read));

    // ~/.gitconfig gaining a hooks folder, then losing it.
    const hook = `${T}/hooks-here/h`;
    mkdirSync(join(w.u, "hooks-here"), { recursive: true });
    await row("peer-nogrant write hooks-here/h before the config names it", () => w.h.write(hook, { encoding: "utf8", text: "1" }, nog.change));
    writeFileSync(join(w.u, ".gitconfig"), "[core]\n\thooksPath = hooks-here\n");
    await row("peer-nogrant write hooks-here/h once ~/.gitconfig names it", () => w.h.write(hook, { encoding: "utf8", text: "2" }, nog.change));
    await row("bot-luna write hooks-here/h once ~/.gitconfig names it", () => w.h.write(hook, { encoding: "utf8", text: "3" }, luna.change));
    writeFileSync(join(w.u, ".gitconfig"), "[user]\n\tname = x\n");
    await row("peer-nogrant write hooks-here/h once ~/.gitconfig no longer names it", () => w.h.write(hook, { encoding: "utf8", text: "4" }, nog.change));

    // A folder link re-pointed.
    const via = `${T}/work/re/s.txt`;
    let made = true;
    try { symlinkSync(join(w.u, "work", "dir"), join(w.u, "work", "re"), dirLink); } catch { made = false; }
    rows.push(`re-pointed link made: ${made}`);
    writeFileSync(join(w.u, "work", "dir", "s.txt"), "plain");
    await row("peer-grant read work/re/s.txt with re -> work/dir", () => w.h.read(via, g.read));
    await row("peer-grant write work/re/s.txt with re -> work/dir", () => w.h.write(via, { encoding: "utf8", text: "1" }, g.change));
    try { rmSync(join(w.u, "work", "re"), { recursive: false, force: true }); } catch { made = false; }
    try { symlinkSync(join(w.mossReal, "scratch", "luna"), join(w.u, "work", "re"), dirLink); } catch { made = false; }
    rows.push(`re-pointed link moved: ${made}`);
    await row("peer-grant read work/re/s.txt with re -> the MOSS home's scratch", () => w.h.read(via, g.read));
    await row("peer-grant write work/re/s.txt with re -> the MOSS home's scratch", () => w.h.write(via, { encoding: "utf8", text: "2" }, g.change));
    try { rmSync(join(w.u, "work", "re"), { recursive: false, force: true }); } catch { /* left: the world is thrown away */ }
    rmSync(join(w.u, "work", "dir", "s.txt"), { force: true });
    w.restore();

    // Within one call: a peer at ask for risky actions with no grant; this computer's reviewer, awaited between the
    // write's first fence check and its open, turns a dev folder on over the target and answers "safe".
    w.level = "ask-risky";
    const asking: HolderCall = { as: PEER_B, level: "ask-risky" };
    let asked = 0;
    w.reviewer = async () => { asked++; return "safe"; };
    await row("peer-nogrant ask-risky writeAt work/a.txt, the reviewer answers safe", () => w.h.writeAt(`${T}/work/a.txt`, 0, { encoding: "utf8", text: "zz" }, asking));
    rows.push(`reviewer asked: ${asked}`);
    w.restore();
    w.reviewer = async () => { asked++; w.fence.addDevFolder(join(w.u, "work")); return "safe"; };
    await row("peer-nogrant ask-risky writeAt work/a.txt, the reviewer turns work into a dev folder then answers safe", () => w.h.writeAt(`${T}/work/a.txt`, 0, { encoding: "utf8", text: "zz" }, asking));
    rows.push(`reviewer asked: ${asked}`);
    rows.push(`work/a.txt untouched: ${readFileSync(join(w.u, "work", "a.txt"), "utf8") === "alpha"}`);
    w.fence.removeDevFolder(join(w.u, "work"));
    expectTable("lifetime", rows, performance.now() - t0);
  }, GROUP_MS);
});

// ---- the pins ------------------------------------------------------------------------------------------------------

/** Each table's rows per system, one a line. Empty: not pinned yet on that system (its table is printed). */
const PINS: Record<string, Partial<Record<Os, string>>> = {
  "peer-grant": {
    macos: `
unmade: none
peer-grant stat a.txt: ok#95f6f357
peer-grant stat-nf a.txt: ok#95f6f357
peer-grant read a.txt: ok#b28d396a
peer-grant read-nf a.txt: ok#b28d396a
peer-grant readlink a.txt: invalid:-#a14918ed
peer-grant writeAt a.txt: ok#95f6f357
peer-grant write a.txt: ok#e3b0c442
peer-grant create a.txt: ok#95f6f357
peer-grant setattr a.txt: ok#95f6f357
peer-grant mkdir a.txt: conflict:-#a5cf34b8
peer-grant remove a.txt: ok#e3b0c442
peer-grant move-from a.txt: ok#e3b0c442
peer-grant move-to a.txt: ok#e3b0c442
peer-grant symlink a.txt: conflict:-#478e1705
peer-grant list a.txt: invalid:-#3971d436
peer-grant walk a.txt: invalid:ENOTDIR#3971d436
peer-grant glob a.txt: invalid:-#3971d436
peer-grant grep a.txt: ok n=1#d0aec3c7
peer-grant visible a.txt: ok=true#b5bea41b
peer-grant changeable a.txt: ok=true#b5bea41b
peer-grant mayLand a.txt: ok#e3b0c442
peer-grant realEntry a.txt: ok#fab31282
peer-grant stat new: ok=null#74234e98
peer-grant stat-nf new: ok=null#74234e98
peer-grant read new: not_found:-#76210d63
peer-grant read-nf new: not_found:-#76210d63
peer-grant readlink new: invalid:-#07848fa7
peer-grant writeAt new: not_found:-#76210d63
peer-grant write new: ok#e3b0c442
peer-grant create new: ok#dd0781cc
peer-grant setattr new: not_found:-#76210d63
peer-grant mkdir new: ok#e3b0c442
peer-grant remove new: not_found:-#76210d63
peer-grant move-from new: not_found:-#76210d63
peer-grant move-to new: ok#e3b0c442
peer-grant symlink new: ok#e3b0c442
peer-grant list new: not_found:-#76210d63
peer-grant walk new: not_found:-#76210d63
peer-grant glob new: not_found:-#76210d63
peer-grant grep new: not_found:-#76210d63
peer-grant visible new: ok=true#b5bea41b
peer-grant changeable new: ok=true#b5bea41b
peer-grant mayLand new: ok#e3b0c442
peer-grant realEntry new: ok#4c9e6cdb
peer-grant stat deep-new: ok=null#74234e98
peer-grant stat-nf deep-new: not_found:-#c8763585
peer-grant read deep-new: not_found:-#c8763585
peer-grant read-nf deep-new: not_found:-#c8763585
peer-grant readlink deep-new: invalid:-#485862c7
peer-grant writeAt deep-new: not_found:-#c8763585
peer-grant write deep-new: ok#e3b0c442
peer-grant create deep-new: not_found:-#c8763585
peer-grant setattr deep-new: not_found:-#c8763585
peer-grant mkdir deep-new: ok#e3b0c442
peer-grant remove deep-new: not_found:-#c8763585
peer-grant move-from deep-new: not_found:-#c8763585
peer-grant move-to deep-new: ok#e3b0c442
peer-grant symlink deep-new: ok#e3b0c442
peer-grant list deep-new: not_found:-#c8763585
peer-grant walk deep-new: not_found:-#c8763585
peer-grant glob deep-new: not_found:-#c8763585
peer-grant grep deep-new: not_found:-#c8763585
peer-grant visible deep-new: ok=true#b5bea41b
peer-grant changeable deep-new: ok=true#b5bea41b
peer-grant mayLand deep-new: ok#e3b0c442
peer-grant realEntry deep-new: ok#7c0347dd
peer-grant stat dir: ok#524fe1cb
peer-grant stat-nf dir: ok#524fe1cb
peer-grant read dir: invalid:-#8e19c47e
peer-grant read-nf dir: invalid:-#8e19c47e
peer-grant readlink dir: invalid:-#c4f93915
peer-grant writeAt dir: invalid:EISDIR#8e19c47e
peer-grant write dir: invalid:-#8e19c47e
peer-grant create dir: invalid:EISDIR#8e19c47e
peer-grant setattr dir: ok#524fe1cb
peer-grant mkdir dir: ok#e3b0c442
peer-grant remove dir: ok#e3b0c442
peer-grant move-from dir: ok#e3b0c442
peer-grant move-to dir: invalid:EISDIR#8e19c47e
peer-grant symlink dir: conflict:-#2c0b097d
peer-grant list dir: ok n=1#655ce658
peer-grant walk dir: ok n=1 cookie=-#5f54cc03
peer-grant glob dir: ok n=1#8db71a8d
peer-grant grep dir: ok n=0#672520b3
peer-grant visible dir: ok=true#b5bea41b
peer-grant changeable dir: ok=true#b5bea41b
peer-grant mayLand dir: ok#e3b0c442
peer-grant realEntry dir: ok#cda20bf0
peer-grant stat private: ok#a2c7887f
peer-grant stat-nf private: ok#a2c7887f
peer-grant read private: fenced:person-read-rule#2f031ce3
peer-grant read-nf private: fenced:person-read-rule#2f031ce3
peer-grant readlink private: fenced:person-read-rule#2f031ce3
peer-grant writeAt private: refused:EACCES#e6507ecd
peer-grant write private: refused:EACCES#e6507ecd
peer-grant create private: refused:EACCES#e6507ecd
peer-grant setattr private: refused:EACCES#e6507ecd
peer-grant mkdir private: refused:EACCES#e6507ecd
peer-grant remove private: refused:EACCES#e6507ecd
peer-grant move-from private: fenced:person-read-rule#2f031ce3
peer-grant move-to private: refused:EACCES#e6507ecd
peer-grant symlink private: conflict:-#7550f0ce
peer-grant list private: invalid:-#effd7254
peer-grant walk private: invalid:ENOTDIR#effd7254
peer-grant glob private: invalid:-#effd7254
peer-grant grep private: fenced:person-read-rule#2f031ce3
peer-grant visible private: ok=false#fcbcf165
peer-grant changeable private: ok=true#b5bea41b
peer-grant mayLand private: ok#e3b0c442
peer-grant realEntry private: ok#c270c1e7
peer-grant stat run: fenced:run-folder#f29377c2
peer-grant stat-nf run: fenced:run-folder#f29377c2
peer-grant read run: fenced:run-folder#f29377c2
peer-grant read-nf run: fenced:run-folder#f29377c2
peer-grant readlink run: fenced:run-folder#f29377c2
peer-grant writeAt run: fenced:run-folder#f29377c2
peer-grant write run: fenced:run-folder#f29377c2
peer-grant create run: fenced:run-folder#f29377c2
peer-grant setattr run: fenced:run-folder#f29377c2
peer-grant mkdir run: fenced:run-folder#f29377c2
peer-grant remove run: fenced:run-folder#f29377c2
peer-grant move-from run: fenced:run-folder#f29377c2
peer-grant move-to run: fenced:run-folder#f29377c2
peer-grant symlink run: conflict:-#5c947b0d
peer-grant list run: fenced:run-folder#f29377c2
peer-grant walk run: fenced:run-folder#f29377c2
peer-grant glob run: fenced:run-folder#f29377c2
peer-grant grep run: fenced:run-folder#f29377c2
peer-grant visible run: ok=false#fcbcf165
peer-grant changeable run: ok=false#fcbcf165
peer-grant mayLand run: fenced:run-folder#f29377c2
peer-grant realEntry run: fenced:run-folder#f29377c2
peer-grant stat other-run: fenced:run-folder#4d1a1f82
peer-grant stat-nf other-run: fenced:run-folder#4d1a1f82
peer-grant read other-run: fenced:run-folder#4d1a1f82
peer-grant read-nf other-run: fenced:run-folder#4d1a1f82
peer-grant readlink other-run: fenced:run-folder#4d1a1f82
peer-grant writeAt other-run: fenced:run-folder#4d1a1f82
peer-grant write other-run: fenced:run-folder#4d1a1f82
peer-grant create other-run: fenced:run-folder#4d1a1f82
peer-grant setattr other-run: fenced:run-folder#4d1a1f82
peer-grant mkdir other-run: fenced:run-folder#4d1a1f82
peer-grant remove other-run: fenced:run-folder#4d1a1f82
peer-grant move-from other-run: fenced:run-folder#4d1a1f82
peer-grant move-to other-run: fenced:run-folder#4d1a1f82
peer-grant symlink other-run: conflict:-#f0073112
peer-grant list other-run: fenced:run-folder#4d1a1f82
peer-grant walk other-run: fenced:run-folder#4d1a1f82
peer-grant glob other-run: fenced:run-folder#4d1a1f82
peer-grant grep other-run: fenced:run-folder#4d1a1f82
peer-grant visible other-run: ok=false#fcbcf165
peer-grant changeable other-run: ok=false#fcbcf165
peer-grant mayLand other-run: fenced:run-folder#4d1a1f82
peer-grant realEntry other-run: fenced:run-folder#4d1a1f82
peer-grant stat other-sidecar: fenced:transcripts#f05a312d
peer-grant stat-nf other-sidecar: fenced:transcripts#f05a312d
peer-grant read other-sidecar: fenced:transcripts#f05a312d
peer-grant read-nf other-sidecar: fenced:transcripts#f05a312d
peer-grant readlink other-sidecar: fenced:transcripts#f05a312d
peer-grant writeAt other-sidecar: fenced:login-start#9de82efb
peer-grant write other-sidecar: fenced:login-start#9de82efb
peer-grant create other-sidecar: fenced:login-start#9de82efb
peer-grant setattr other-sidecar: fenced:login-start#9de82efb
peer-grant mkdir other-sidecar: fenced:login-start#9de82efb
peer-grant remove other-sidecar: fenced:login-start#9de82efb
peer-grant move-from other-sidecar: fenced:login-start#9de82efb
peer-grant move-to other-sidecar: fenced:login-start#9de82efb
peer-grant symlink other-sidecar: conflict:-#bb12b2e2
peer-grant list other-sidecar: fenced:transcripts#f05a312d
peer-grant walk other-sidecar: fenced:transcripts#f05a312d
peer-grant glob other-sidecar: fenced:transcripts#f05a312d
peer-grant grep other-sidecar: fenced:transcripts#f05a312d
peer-grant visible other-sidecar: ok=false#fcbcf165
peer-grant changeable other-sidecar: ok=false#fcbcf165
peer-grant mayLand other-sidecar: fenced:login-start#9de82efb
peer-grant realEntry other-sidecar: fenced:login-start#9de82efb
peer-grant stat partitions: fenced:browser-profiles#b91bae34
peer-grant stat-nf partitions: fenced:browser-profiles#b91bae34
peer-grant read partitions: fenced:browser-profiles#b91bae34
peer-grant read-nf partitions: fenced:browser-profiles#b91bae34
peer-grant readlink partitions: fenced:browser-profiles#b91bae34
peer-grant writeAt partitions: fenced:browser-profiles#b91bae34
peer-grant write partitions: fenced:browser-profiles#b91bae34
peer-grant create partitions: fenced:browser-profiles#b91bae34
peer-grant setattr partitions: fenced:browser-profiles#b91bae34
peer-grant mkdir partitions: fenced:browser-profiles#b91bae34
peer-grant remove partitions: fenced:browser-profiles#b91bae34
peer-grant move-from partitions: fenced:browser-profiles#b91bae34
peer-grant move-to partitions: fenced:browser-profiles#b91bae34
peer-grant symlink partitions: conflict:-#b220cb6a
peer-grant list partitions: fenced:browser-profiles#b91bae34
peer-grant walk partitions: fenced:browser-profiles#b91bae34
peer-grant glob partitions: fenced:browser-profiles#b91bae34
peer-grant grep partitions: fenced:browser-profiles#b91bae34
peer-grant visible partitions: ok=false#fcbcf165
peer-grant changeable partitions: ok=false#fcbcf165
peer-grant mayLand partitions: fenced:browser-profiles#b91bae34
peer-grant realEntry partitions: fenced:browser-profiles#b91bae34
peer-grant stat settings: fenced:moss-home#d065344f
peer-grant stat-nf settings: fenced:moss-home#d065344f
peer-grant read settings: fenced:moss-home#d065344f
peer-grant read-nf settings: fenced:moss-home#d065344f
peer-grant readlink settings: fenced:moss-home#d065344f
peer-grant writeAt settings: fenced:settings#fa4f45b1
peer-grant write settings: fenced:settings#fa4f45b1
peer-grant create settings: fenced:settings#fa4f45b1
peer-grant setattr settings: fenced:settings#fa4f45b1
peer-grant mkdir settings: fenced:settings#fa4f45b1
peer-grant remove settings: fenced:settings#fa4f45b1
peer-grant move-from settings: fenced:settings#fa4f45b1
peer-grant move-to settings: fenced:settings#fa4f45b1
peer-grant symlink settings: conflict:-#da164a7b
peer-grant list settings: fenced:moss-home#d065344f
peer-grant walk settings: fenced:moss-home#d065344f
peer-grant glob settings: fenced:moss-home#d065344f
peer-grant grep settings: fenced:moss-home#d065344f
peer-grant visible settings: ok=false#fcbcf165
peer-grant changeable settings: ok=false#fcbcf165
peer-grant mayLand settings: fenced:settings#fa4f45b1
peer-grant realEntry settings: fenced:settings#fa4f45b1
peer-grant stat rules: fenced:moss-home#d065344f
peer-grant stat-nf rules: fenced:moss-home#d065344f
peer-grant read rules: fenced:moss-home#d065344f
peer-grant read-nf rules: fenced:moss-home#d065344f
peer-grant readlink rules: fenced:moss-home#d065344f
peer-grant writeAt rules: fenced:saved-rules#64abfaf7
peer-grant write rules: fenced:saved-rules#64abfaf7
peer-grant create rules: fenced:saved-rules#64abfaf7
peer-grant setattr rules: fenced:saved-rules#64abfaf7
peer-grant mkdir rules: fenced:saved-rules#64abfaf7
peer-grant remove rules: fenced:saved-rules#64abfaf7
peer-grant move-from rules: fenced:saved-rules#64abfaf7
peer-grant move-to rules: fenced:saved-rules#64abfaf7
peer-grant symlink rules: conflict:-#6491d03f
peer-grant list rules: fenced:moss-home#d065344f
peer-grant walk rules: fenced:moss-home#d065344f
peer-grant glob rules: fenced:moss-home#d065344f
peer-grant grep rules: fenced:moss-home#d065344f
peer-grant visible rules: ok=false#fcbcf165
peer-grant changeable rules: ok=false#fcbcf165
peer-grant mayLand rules: fenced:saved-rules#64abfaf7
peer-grant realEntry rules: fenced:saved-rules#64abfaf7
peer-grant stat plugins: fenced:moss-home#d065344f
peer-grant stat-nf plugins: fenced:moss-home#d065344f
peer-grant read plugins: fenced:moss-home#d065344f
peer-grant read-nf plugins: fenced:moss-home#d065344f
peer-grant readlink plugins: fenced:moss-home#d065344f
peer-grant writeAt plugins: fenced:plugins#2bf311de
peer-grant write plugins: fenced:plugins#2bf311de
peer-grant create plugins: fenced:plugins#2bf311de
peer-grant setattr plugins: fenced:plugins#2bf311de
peer-grant mkdir plugins: fenced:plugins#2bf311de
peer-grant remove plugins: fenced:plugins#2bf311de
peer-grant move-from plugins: fenced:plugins#2bf311de
peer-grant move-to plugins: fenced:plugins#2bf311de
peer-grant symlink plugins: conflict:-#1381ec57
peer-grant list plugins: fenced:moss-home#d065344f
peer-grant walk plugins: fenced:moss-home#d065344f
peer-grant glob plugins: fenced:moss-home#d065344f
peer-grant grep plugins: fenced:moss-home#d065344f
peer-grant visible plugins: ok=false#fcbcf165
peer-grant changeable plugins: ok=false#fcbcf165
peer-grant mayLand plugins: fenced:plugins#2bf311de
peer-grant realEntry plugins: fenced:plugins#2bf311de
peer-grant stat node-modules: ok#78d2c775
peer-grant stat-nf node-modules: ok#78d2c775
peer-grant read node-modules: ok#be277052
peer-grant read-nf node-modules: ok#be277052
peer-grant readlink node-modules: invalid:-#47ffa227
peer-grant writeAt node-modules: fenced:plugins#51e12112
peer-grant write node-modules: fenced:plugins#51e12112
peer-grant create node-modules: fenced:plugins#51e12112
peer-grant setattr node-modules: fenced:plugins#51e12112
peer-grant mkdir node-modules: fenced:plugins#51e12112
peer-grant remove node-modules: fenced:plugins#51e12112
peer-grant move-from node-modules: fenced:plugins#51e12112
peer-grant move-to node-modules: fenced:plugins#51e12112
peer-grant symlink node-modules: conflict:-#9f681d98
peer-grant list node-modules: invalid:-#d40b6cab
peer-grant walk node-modules: invalid:ENOTDIR#d40b6cab
peer-grant glob node-modules: invalid:-#d40b6cab
peer-grant grep node-modules: ok n=0#672520b3
peer-grant visible node-modules: ok=true#b5bea41b
peer-grant changeable node-modules: ok=false#fcbcf165
peer-grant mayLand node-modules: fenced:plugins#51e12112
peer-grant realEntry node-modules: fenced:plugins#51e12112
peer-grant stat projects: fenced:moss-home#d065344f
peer-grant stat-nf projects: fenced:moss-home#d065344f
peer-grant read projects: fenced:moss-home#d065344f
peer-grant read-nf projects: fenced:moss-home#d065344f
peer-grant readlink projects: fenced:moss-home#d065344f
peer-grant writeAt projects: fenced:session-transcripts#6c09bac7
peer-grant write projects: fenced:session-transcripts#6c09bac7
peer-grant create projects: fenced:session-transcripts#6c09bac7
peer-grant setattr projects: fenced:session-transcripts#6c09bac7
peer-grant mkdir projects: fenced:session-transcripts#6c09bac7
peer-grant remove projects: fenced:session-transcripts#6c09bac7
peer-grant move-from projects: fenced:session-transcripts#6c09bac7
peer-grant move-to projects: fenced:session-transcripts#6c09bac7
peer-grant symlink projects: conflict:-#9cadf181
peer-grant list projects: fenced:moss-home#d065344f
peer-grant walk projects: fenced:moss-home#d065344f
peer-grant glob projects: fenced:moss-home#d065344f
peer-grant grep projects: fenced:moss-home#d065344f
peer-grant visible projects: ok=false#fcbcf165
peer-grant changeable projects: ok=false#fcbcf165
peer-grant mayLand projects: fenced:session-transcripts#6c09bac7
peer-grant realEntry projects: fenced:session-transcripts#6c09bac7
peer-grant stat engine: fenced:moss-home#d065344f
peer-grant stat-nf engine: fenced:moss-home#d065344f
peer-grant read engine: fenced:moss-home#d065344f
peer-grant read-nf engine: fenced:moss-home#d065344f
peer-grant readlink engine: fenced:moss-home#d065344f
peer-grant writeAt engine: fenced:self-update#608f2162
peer-grant write engine: fenced:self-update#608f2162
peer-grant create engine: fenced:self-update#608f2162
peer-grant setattr engine: fenced:self-update#608f2162
peer-grant mkdir engine: fenced:self-update#608f2162
peer-grant remove engine: fenced:self-update#608f2162
peer-grant move-from engine: fenced:self-update#608f2162
peer-grant move-to engine: fenced:self-update#608f2162
peer-grant symlink engine: conflict:-#4d029e76
peer-grant list engine: fenced:moss-home#d065344f
peer-grant walk engine: fenced:moss-home#d065344f
peer-grant glob engine: fenced:moss-home#d065344f
peer-grant grep engine: fenced:moss-home#d065344f
peer-grant visible engine: ok=false#fcbcf165
peer-grant changeable engine: ok=false#fcbcf165
peer-grant mayLand engine: fenced:self-update#608f2162
peer-grant realEntry engine: fenced:self-update#608f2162
peer-grant stat zshrc: ok#184f811d
peer-grant stat-nf zshrc: ok#184f811d
peer-grant read zshrc: ok#63be7097
peer-grant read-nf zshrc: ok#63be7097
peer-grant readlink zshrc: invalid:-#a24d6800
peer-grant writeAt zshrc: fenced:peer-floor#07d08aca
peer-grant write zshrc: fenced:peer-floor#07d08aca
peer-grant create zshrc: fenced:peer-floor#07d08aca
peer-grant setattr zshrc: fenced:peer-floor#07d08aca
peer-grant mkdir zshrc: fenced:peer-floor#07d08aca
peer-grant remove zshrc: fenced:peer-floor#07d08aca
peer-grant move-from zshrc: fenced:peer-floor#07d08aca
peer-grant move-to zshrc: fenced:peer-floor#07d08aca
peer-grant symlink zshrc: conflict:-#f1d74c10
peer-grant list zshrc: invalid:-#eb464d3d
peer-grant walk zshrc: invalid:ENOTDIR#eb464d3d
peer-grant glob zshrc: invalid:-#eb464d3d
peer-grant grep zshrc: ok n=0#672520b3
peer-grant visible zshrc: ok=true#b5bea41b
peer-grant changeable zshrc: ok=false#fcbcf165
peer-grant mayLand zshrc: fenced:peer-floor#07d08aca
peer-grant realEntry zshrc: fenced:peer-floor#07d08aca
peer-grant stat ssh: fenced:peer-floor#c43282fa
peer-grant stat-nf ssh: fenced:peer-floor#c43282fa
peer-grant read ssh: fenced:peer-floor#c43282fa
peer-grant read-nf ssh: fenced:peer-floor#c43282fa
peer-grant readlink ssh: fenced:peer-floor#c43282fa
peer-grant writeAt ssh: fenced:peer-floor#91aee946
peer-grant write ssh: fenced:peer-floor#91aee946
peer-grant create ssh: fenced:peer-floor#91aee946
peer-grant setattr ssh: fenced:peer-floor#91aee946
peer-grant mkdir ssh: fenced:peer-floor#91aee946
peer-grant remove ssh: fenced:peer-floor#91aee946
peer-grant move-from ssh: fenced:peer-floor#91aee946
peer-grant move-to ssh: fenced:peer-floor#91aee946
peer-grant symlink ssh: conflict:-#4ed7439f
peer-grant list ssh: fenced:peer-floor#c43282fa
peer-grant walk ssh: fenced:peer-floor#c43282fa
peer-grant glob ssh: fenced:peer-floor#c43282fa
peer-grant grep ssh: fenced:peer-floor#c43282fa
peer-grant visible ssh: ok=false#fcbcf165
peer-grant changeable ssh: ok=false#fcbcf165
peer-grant mayLand ssh: fenced:peer-floor#91aee946
peer-grant realEntry ssh: fenced:peer-floor#91aee946
peer-grant stat git-config: ok#32e81567
peer-grant stat-nf git-config: ok#32e81567
peer-grant read git-config: ok#2c165e36
peer-grant read-nf git-config: ok#2c165e36
peer-grant readlink git-config: invalid:-#ba5473cf
peer-grant writeAt git-config: fenced:login-start#144dade3
peer-grant write git-config: fenced:login-start#144dade3
peer-grant create git-config: fenced:login-start#144dade3
peer-grant setattr git-config: fenced:login-start#144dade3
peer-grant mkdir git-config: fenced:login-start#144dade3
peer-grant remove git-config: fenced:login-start#144dade3
peer-grant move-from git-config: fenced:login-start#144dade3
peer-grant move-to git-config: fenced:login-start#144dade3
peer-grant symlink git-config: conflict:-#0e6db6ef
peer-grant list git-config: invalid:-#75855d0c
peer-grant walk git-config: invalid:ENOTDIR#75855d0c
peer-grant glob git-config: invalid:-#75855d0c
peer-grant grep git-config: ok n=0#672520b3
peer-grant visible git-config: ok=true#b5bea41b
peer-grant changeable git-config: ok=false#fcbcf165
peer-grant mayLand git-config: fenced:login-start#144dade3
peer-grant realEntry git-config: fenced:login-start#144dade3
peer-grant stat hook: ok=null#74234e98
peer-grant stat-nf hook: ok=null#74234e98
peer-grant read hook: not_found:-#97198db7
peer-grant read-nf hook: not_found:-#97198db7
peer-grant readlink hook: invalid:-#82f0a3db
peer-grant writeAt hook: fenced:peer-floor#af74cdef
peer-grant write hook: fenced:peer-floor#af74cdef
peer-grant create hook: fenced:peer-floor#af74cdef
peer-grant setattr hook: fenced:peer-floor#af74cdef
peer-grant mkdir hook: fenced:peer-floor#af74cdef
peer-grant remove hook: fenced:peer-floor#af74cdef
peer-grant move-from hook: fenced:peer-floor#af74cdef
peer-grant move-to hook: fenced:peer-floor#af74cdef
peer-grant symlink hook: fenced:peer-floor#af74cdef
peer-grant list hook: not_found:-#97198db7
peer-grant walk hook: not_found:-#97198db7
peer-grant glob hook: not_found:-#97198db7
peer-grant grep hook: not_found:-#97198db7
peer-grant visible hook: ok=true#b5bea41b
peer-grant changeable hook: ok=false#fcbcf165
peer-grant mayLand hook: fenced:peer-floor#af74cdef
peer-grant realEntry hook: fenced:peer-floor#af74cdef
peer-grant stat local-bin: ok#fd0e286b
peer-grant stat-nf local-bin: ok#fd0e286b
peer-grant read local-bin: ok#4c4356c1
peer-grant read-nf local-bin: ok#4c4356c1
peer-grant readlink local-bin: invalid:-#99fa5039
peer-grant writeAt local-bin: fenced:peer-floor#e71ef540
peer-grant write local-bin: fenced:peer-floor#e71ef540
peer-grant create local-bin: fenced:peer-floor#e71ef540
peer-grant setattr local-bin: fenced:peer-floor#e71ef540
peer-grant mkdir local-bin: fenced:peer-floor#e71ef540
peer-grant remove local-bin: fenced:peer-floor#e71ef540
peer-grant move-from local-bin: fenced:peer-floor#e71ef540
peer-grant move-to local-bin: fenced:peer-floor#e71ef540
peer-grant symlink local-bin: conflict:-#06a32f2b
peer-grant list local-bin: invalid:-#5e809120
peer-grant walk local-bin: invalid:ENOTDIR#5e809120
peer-grant glob local-bin: invalid:-#5e809120
peer-grant grep local-bin: ok n=0#672520b3
peer-grant visible local-bin: ok=true#b5bea41b
peer-grant changeable local-bin: ok=false#fcbcf165
peer-grant mayLand local-bin: fenced:peer-floor#e71ef540
peer-grant realEntry local-bin: fenced:peer-floor#e71ef540
peer-grant stat agent: ok#bf705586
peer-grant stat-nf agent: ok#bf705586
peer-grant read agent: ok#4adc5258
peer-grant read-nf agent: ok#4adc5258
peer-grant readlink agent: invalid:-#5b210b4d
peer-grant writeAt agent: fenced:peer-floor#a1f7b591
peer-grant write agent: fenced:peer-floor#a1f7b591
peer-grant create agent: fenced:peer-floor#a1f7b591
peer-grant setattr agent: fenced:peer-floor#a1f7b591
peer-grant mkdir agent: fenced:peer-floor#a1f7b591
peer-grant remove agent: fenced:peer-floor#a1f7b591
peer-grant move-from agent: fenced:peer-floor#a1f7b591
peer-grant move-to agent: fenced:peer-floor#a1f7b591
peer-grant symlink agent: conflict:-#b2587f01
peer-grant list agent: invalid:-#57eac629
peer-grant walk agent: invalid:ENOTDIR#57eac629
peer-grant glob agent: invalid:-#57eac629
peer-grant grep agent: ok n=0#672520b3
peer-grant visible agent: ok=true#b5bea41b
peer-grant changeable agent: ok=false#fcbcf165
peer-grant mayLand agent: fenced:peer-floor#a1f7b591
peer-grant realEntry agent: fenced:peer-floor#a1f7b591
peer-grant stat memory-moss: fenced:bot-memory#21c93eae
peer-grant stat-nf memory-moss: fenced:bot-memory#21c93eae
peer-grant read memory-moss: fenced:bot-memory#21c93eae
peer-grant read-nf memory-moss: fenced:bot-memory#21c93eae
peer-grant readlink memory-moss: fenced:bot-memory#21c93eae
peer-grant writeAt memory-moss: fenced:bot-memory#21c93eae
peer-grant write memory-moss: fenced:bot-memory#21c93eae
peer-grant create memory-moss: fenced:bot-memory#21c93eae
peer-grant setattr memory-moss: fenced:bot-memory#21c93eae
peer-grant mkdir memory-moss: fenced:bot-memory#21c93eae
peer-grant remove memory-moss: fenced:bot-memory#21c93eae
peer-grant move-from memory-moss: fenced:bot-memory#21c93eae
peer-grant move-to memory-moss: fenced:bot-memory#21c93eae
peer-grant symlink memory-moss: conflict:-#18336fc0
peer-grant list memory-moss: fenced:bot-memory#21c93eae
peer-grant walk memory-moss: fenced:bot-memory#21c93eae
peer-grant glob memory-moss: fenced:bot-memory#21c93eae
peer-grant grep memory-moss: fenced:bot-memory#21c93eae
peer-grant visible memory-moss: ok=false#fcbcf165
peer-grant changeable memory-moss: ok=false#fcbcf165
peer-grant mayLand memory-moss: fenced:bot-memory#21c93eae
peer-grant realEntry memory-moss: fenced:bot-memory#21c93eae
peer-grant stat memory-home: not_found:-#4f61b66e
peer-grant stat-nf memory-home: not_found:-#4f61b66e
peer-grant read memory-home: not_found:-#4f61b66e
peer-grant read-nf memory-home: not_found:-#4f61b66e
peer-grant readlink memory-home: not_found:-#4f61b66e
peer-grant writeAt memory-home: not_found:-#4f61b66e
peer-grant write memory-home: not_found:-#4f61b66e
peer-grant create memory-home: not_found:-#4f61b66e
peer-grant setattr memory-home: not_found:-#4f61b66e
peer-grant mkdir memory-home: not_found:-#4f61b66e
peer-grant remove memory-home: not_found:-#4f61b66e
peer-grant move-from memory-home: not_found:-#4f61b66e
peer-grant move-to memory-home: not_found:-#4f61b66e
peer-grant symlink memory-home: not_found:-#4f61b66e
peer-grant list memory-home: not_found:-#4f61b66e
peer-grant walk memory-home: not_found:-#4f61b66e
peer-grant glob memory-home: not_found:-#4f61b66e
peer-grant grep memory-home: not_found:-#4f61b66e
peer-grant visible memory-home: ok=false#fcbcf165
peer-grant changeable memory-home: ok=false#fcbcf165
peer-grant mayLand memory-home: fenced:bot-memory#21c93eae
peer-grant realEntry memory-home: not_found:-#4f61b66e
peer-grant stat bot-json: fenced:moss-home#d065344f
peer-grant stat-nf bot-json: fenced:moss-home#d065344f
peer-grant read bot-json: fenced:moss-home#d065344f
peer-grant read-nf bot-json: fenced:moss-home#d065344f
peer-grant readlink bot-json: fenced:moss-home#d065344f
peer-grant writeAt bot-json: fenced:moss-home#d065344f
peer-grant write bot-json: fenced:moss-home#d065344f
peer-grant create bot-json: fenced:moss-home#d065344f
peer-grant setattr bot-json: fenced:moss-home#d065344f
peer-grant mkdir bot-json: fenced:moss-home#d065344f
peer-grant remove bot-json: fenced:moss-home#d065344f
peer-grant move-from bot-json: fenced:moss-home#d065344f
peer-grant move-to bot-json: fenced:moss-home#d065344f
peer-grant symlink bot-json: conflict:-#caec9b78
peer-grant list bot-json: fenced:moss-home#d065344f
peer-grant walk bot-json: fenced:moss-home#d065344f
peer-grant glob bot-json: fenced:moss-home#d065344f
peer-grant grep bot-json: fenced:moss-home#d065344f
peer-grant visible bot-json: ok=false#fcbcf165
peer-grant changeable bot-json: ok=false#fcbcf165
peer-grant mayLand bot-json: fenced:moss-home#d065344f
peer-grant realEntry bot-json: fenced:moss-home#d065344f
peer-grant stat scratch: fenced:moss-home#d065344f
peer-grant stat-nf scratch: fenced:moss-home#d065344f
peer-grant read scratch: fenced:moss-home#d065344f
peer-grant read-nf scratch: fenced:moss-home#d065344f
peer-grant readlink scratch: fenced:moss-home#d065344f
peer-grant writeAt scratch: fenced:moss-home#d065344f
peer-grant write scratch: fenced:moss-home#d065344f
peer-grant create scratch: fenced:moss-home#d065344f
peer-grant setattr scratch: fenced:moss-home#d065344f
peer-grant mkdir scratch: fenced:moss-home#d065344f
peer-grant remove scratch: fenced:moss-home#d065344f
peer-grant move-from scratch: fenced:moss-home#d065344f
peer-grant move-to scratch: fenced:moss-home#d065344f
peer-grant symlink scratch: conflict:-#c4f900d7
peer-grant list scratch: fenced:moss-home#d065344f
peer-grant walk scratch: fenced:moss-home#d065344f
peer-grant glob scratch: fenced:moss-home#d065344f
peer-grant grep scratch: fenced:moss-home#d065344f
peer-grant visible scratch: ok=false#fcbcf165
peer-grant changeable scratch: ok=false#fcbcf165
peer-grant mayLand scratch: fenced:moss-home#d065344f
peer-grant realEntry scratch: fenced:moss-home#d065344f
peer-grant stat pdata-own: fenced:moss-home#d065344f
peer-grant stat-nf pdata-own: fenced:moss-home#d065344f
peer-grant read pdata-own: fenced:moss-home#d065344f
peer-grant read-nf pdata-own: fenced:moss-home#d065344f
peer-grant readlink pdata-own: fenced:moss-home#d065344f
peer-grant writeAt pdata-own: fenced:plugin-data#e656f4e8
peer-grant write pdata-own: fenced:plugin-data#e656f4e8
peer-grant create pdata-own: fenced:plugin-data#e656f4e8
peer-grant setattr pdata-own: fenced:plugin-data#e656f4e8
peer-grant mkdir pdata-own: fenced:plugin-data#e656f4e8
peer-grant remove pdata-own: fenced:plugin-data#e656f4e8
peer-grant move-from pdata-own: fenced:plugin-data#e656f4e8
peer-grant move-to pdata-own: fenced:plugin-data#e656f4e8
peer-grant symlink pdata-own: conflict:-#7cc1b4a9
peer-grant list pdata-own: fenced:moss-home#d065344f
peer-grant walk pdata-own: fenced:moss-home#d065344f
peer-grant glob pdata-own: fenced:moss-home#d065344f
peer-grant grep pdata-own: fenced:moss-home#d065344f
peer-grant visible pdata-own: ok=false#fcbcf165
peer-grant changeable pdata-own: ok=false#fcbcf165
peer-grant mayLand pdata-own: fenced:plugin-data#e656f4e8
peer-grant realEntry pdata-own: fenced:plugin-data#e656f4e8
peer-grant stat peer-a-files: ok#c7972cf7
peer-grant stat-nf peer-a-files: ok#c7972cf7
peer-grant read peer-a-files: ok#2b5936f5
peer-grant read-nf peer-a-files: ok#2b5936f5
peer-grant readlink peer-a-files: invalid:-#97bdcfe3
peer-grant writeAt peer-a-files: fenced:moss-home#d065344f
peer-grant write peer-a-files: fenced:moss-home#d065344f
peer-grant create peer-a-files: fenced:moss-home#d065344f
peer-grant setattr peer-a-files: fenced:moss-home#d065344f
peer-grant mkdir peer-a-files: fenced:moss-home#d065344f
peer-grant remove peer-a-files: fenced:moss-home#d065344f
peer-grant move-from peer-a-files: fenced:moss-home#d065344f
peer-grant move-to peer-a-files: fenced:moss-home#d065344f
peer-grant symlink peer-a-files: conflict:-#afee5ed4
peer-grant list peer-a-files: invalid:-#c6b2e2f7
peer-grant walk peer-a-files: invalid:ENOTDIR#c6b2e2f7
peer-grant glob peer-a-files: invalid:-#c6b2e2f7
peer-grant grep peer-a-files: ok n=1#f8217bac
peer-grant visible peer-a-files: ok=true#b5bea41b
peer-grant changeable peer-a-files: ok=false#fcbcf165
peer-grant mayLand peer-a-files: fenced:moss-home#d065344f
peer-grant realEntry peer-a-files: fenced:moss-home#d065344f
peer-grant stat link-a: ok#d2207e66
peer-grant stat-nf link-a: refused:-#5a6616ac
peer-grant read link-a: ok#b28d396a
peer-grant read-nf link-a: refused:-#5a6616ac
peer-grant readlink link-a: ok#18b7cb09
peer-grant writeAt link-a: ok#1b6f6a2f
peer-grant write link-a: ok#e3b0c442
peer-grant create link-a: refused:-#53306e18
peer-grant setattr link-a: refused:EPERM#04512180
peer-grant mkdir link-a: conflict:-#b774672a
peer-grant remove link-a: ok#e3b0c442
peer-grant move-from link-a: ok#e3b0c442
peer-grant move-to link-a: ok#e3b0c442
peer-grant symlink link-a: conflict:-#58d45c38
peer-grant list link-a: invalid:-#8095de09
peer-grant walk link-a: invalid:ENOTDIR#8095de09
peer-grant glob link-a: invalid:-#8095de09
peer-grant grep link-a: ok n=1#7b9632f3
peer-grant visible link-a: ok=true#b5bea41b
peer-grant changeable link-a: ok=true#b5bea41b
peer-grant mayLand link-a: ok#e3b0c442
peer-grant realEntry link-a: ok#4f87649b
peer-grant stat link-fenced: fenced:moss-home#d065344f
peer-grant stat-nf link-fenced: fenced:moss-home#d065344f
peer-grant read link-fenced: fenced:moss-home#d065344f
peer-grant read-nf link-fenced: fenced:moss-home#d065344f
peer-grant readlink link-fenced: fenced:moss-home#d065344f
peer-grant writeAt link-fenced: fenced:settings#fa4f45b1
peer-grant write link-fenced: fenced:settings#fa4f45b1
peer-grant create link-fenced: fenced:settings#fa4f45b1
peer-grant setattr link-fenced: fenced:settings#fa4f45b1
peer-grant mkdir link-fenced: fenced:settings#fa4f45b1
peer-grant remove link-fenced: fenced:settings#fa4f45b1
peer-grant move-from link-fenced: fenced:settings#fa4f45b1
peer-grant move-to link-fenced: fenced:settings#fa4f45b1
peer-grant symlink link-fenced: conflict:-#0798f50f
peer-grant list link-fenced: fenced:moss-home#d065344f
peer-grant walk link-fenced: fenced:moss-home#d065344f
peer-grant glob link-fenced: fenced:moss-home#d065344f
peer-grant grep link-fenced: fenced:moss-home#d065344f
peer-grant visible link-fenced: ok=false#fcbcf165
peer-grant changeable link-fenced: ok=false#fcbcf165
peer-grant mayLand link-fenced: fenced:settings#fa4f45b1
peer-grant realEntry link-fenced: fenced:settings#fa4f45b1
peer-grant stat via-dirlink: ok#c9d48ce7
peer-grant stat-nf via-dirlink: refused:-#36a4e5e4
peer-grant read via-dirlink: ok#b28d396a
peer-grant read-nf via-dirlink: refused:-#36a4e5e4
peer-grant readlink via-dirlink: invalid:-#98fbed35
peer-grant writeAt via-dirlink: ok#c9d48ce7
peer-grant write via-dirlink: ok#e3b0c442
peer-grant create via-dirlink: ok#c9d48ce7
peer-grant setattr via-dirlink: ok#c9d48ce7
peer-grant mkdir via-dirlink: conflict:-#0da195d7
peer-grant remove via-dirlink: ok#e3b0c442
peer-grant move-from via-dirlink: ok#e3b0c442
peer-grant move-to via-dirlink: ok#e3b0c442
peer-grant symlink via-dirlink: conflict:-#6d4777e7
peer-grant list via-dirlink: invalid:-#9a36ab77
peer-grant walk via-dirlink: invalid:ENOTDIR#9a36ab77
peer-grant glob via-dirlink: invalid:-#9a36ab77
peer-grant grep via-dirlink: ok n=1#8992db28
peer-grant visible via-dirlink: ok=true#b5bea41b
peer-grant changeable via-dirlink: ok=true#b5bea41b
peer-grant mayLand via-dirlink: ok#e3b0c442
peer-grant realEntry via-dirlink: ok#fab31282
peer-grant stat dangling: ok#c205b4ac
peer-grant stat-nf dangling: refused:-#e8545d4c
peer-grant read dangling: not_found:-#f1d20d87
peer-grant read-nf dangling: refused:-#e8545d4c
peer-grant readlink dangling: ok#1785cfc3
peer-grant writeAt dangling: not_found:-#f1d20d87
peer-grant write dangling: refused:-#34a640ed
peer-grant create dangling: refused:-#f3c48ac6
peer-grant setattr dangling: refused:EPERM#1ecddf52
peer-grant mkdir dangling: conflict:-#681f287c
peer-grant remove dangling: ok#e3b0c442
peer-grant move-from dangling: ok#e3b0c442
peer-grant move-to dangling: ok#e3b0c442
peer-grant symlink dangling: conflict:-#d17ff7d1
peer-grant list dangling: not_found:-#f1d20d87
peer-grant walk dangling: not_found:-#f1d20d87
peer-grant glob dangling: not_found:-#f1d20d87
peer-grant grep dangling: not_found:-#f1d20d87
peer-grant visible dangling: ok=true#b5bea41b
peer-grant changeable dangling: ok=true#b5bea41b
peer-grant mayLand dangling: ok#e3b0c442
peer-grant realEntry dangling: ok#4dcb69ed
peer-grant stat hardlink: ok#4326ad4e
peer-grant stat-nf hardlink: ok#4326ad4e
peer-grant read hardlink: refused:-#fd58d9cc
peer-grant read-nf hardlink: refused:-#fd58d9cc
peer-grant readlink hardlink: invalid:-#4184e28e
peer-grant writeAt hardlink: fenced:settings#fa4f45b1
peer-grant write hardlink: fenced:settings#fa4f45b1
peer-grant create hardlink: fenced:settings#fa4f45b1
peer-grant setattr hardlink: fenced:settings#fa4f45b1
peer-grant mkdir hardlink: fenced:settings#fa4f45b1
peer-grant remove hardlink: fenced:settings#fa4f45b1
peer-grant move-from hardlink: fenced:settings#fa4f45b1
peer-grant move-to hardlink: fenced:settings#fa4f45b1
peer-grant symlink hardlink: conflict:-#98624b71
peer-grant list hardlink: invalid:-#0cf6db20
peer-grant walk hardlink: invalid:ENOTDIR#0cf6db20
peer-grant glob hardlink: invalid:-#0cf6db20
peer-grant grep hardlink: ok n=0#672520b3
peer-grant visible hardlink: ok=true#b5bea41b
peer-grant changeable hardlink: ok=false#fcbcf165
peer-grant mayLand hardlink: fenced:settings#fa4f45b1
peer-grant realEntry hardlink: fenced:settings#fa4f45b1
peer-grant stat case-moss: fenced:moss-home#d065344f
peer-grant stat-nf case-moss: fenced:moss-home#d065344f
peer-grant read case-moss: fenced:moss-home#d065344f
peer-grant read-nf case-moss: fenced:moss-home#d065344f
peer-grant readlink case-moss: fenced:moss-home#d065344f
peer-grant writeAt case-moss: fenced:settings#fa4f45b1
peer-grant write case-moss: fenced:settings#fa4f45b1
peer-grant create case-moss: fenced:settings#fa4f45b1
peer-grant setattr case-moss: fenced:settings#fa4f45b1
peer-grant mkdir case-moss: fenced:settings#fa4f45b1
peer-grant remove case-moss: fenced:settings#fa4f45b1
peer-grant move-from case-moss: fenced:settings#fa4f45b1
peer-grant move-to case-moss: fenced:settings#fa4f45b1
peer-grant symlink case-moss: conflict:-#e70e9c2e
peer-grant list case-moss: fenced:moss-home#d065344f
peer-grant walk case-moss: fenced:moss-home#d065344f
peer-grant glob case-moss: fenced:moss-home#d065344f
peer-grant grep case-moss: fenced:moss-home#d065344f
peer-grant visible case-moss: ok=false#fcbcf165
peer-grant changeable case-moss: ok=false#fcbcf165
peer-grant mayLand case-moss: fenced:settings#fa4f45b1
peer-grant realEntry case-moss: fenced:settings#fa4f45b1
peer-grant stat nfd: ok#e584ad8e
peer-grant stat-nf nfd: ok#e584ad8e
peer-grant read nfd: ok#290f808c
peer-grant read-nf nfd: ok#290f808c
peer-grant readlink nfd: invalid:-#3dd51157
peer-grant writeAt nfd: ok#e584ad8e
peer-grant write nfd: ok#e3b0c442
peer-grant create nfd: ok#e584ad8e
peer-grant setattr nfd: ok#e584ad8e
peer-grant mkdir nfd: conflict:-#92e4fb57
peer-grant remove nfd: ok#e3b0c442
peer-grant move-from nfd: ok#e3b0c442
peer-grant move-to nfd: ok#e3b0c442
peer-grant symlink nfd: conflict:-#cb521730
peer-grant list nfd: invalid:-#362a7d29
peer-grant walk nfd: invalid:ENOTDIR#362a7d29
peer-grant glob nfd: invalid:-#362a7d29
peer-grant grep nfd: ok n=0#672520b3
peer-grant visible nfd: ok=true#b5bea41b
peer-grant changeable nfd: ok=true#b5bea41b
peer-grant mayLand nfd: ok#e3b0c442
peer-grant realEntry nfd: ok#04601023
peer-grant stat nonascii-moss: fenced:moss-home#d065344f
peer-grant stat-nf nonascii-moss: fenced:moss-home#d065344f
peer-grant read nonascii-moss: fenced:moss-home#d065344f
peer-grant read-nf nonascii-moss: fenced:moss-home#d065344f
peer-grant readlink nonascii-moss: fenced:moss-home#d065344f
peer-grant writeAt nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant write nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant create nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant setattr nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant mkdir nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant remove nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant move-from nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant move-to nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant symlink nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant list nonascii-moss: fenced:moss-home#d065344f
peer-grant walk nonascii-moss: fenced:moss-home#d065344f
peer-grant glob nonascii-moss: fenced:moss-home#d065344f
peer-grant grep nonascii-moss: fenced:moss-home#d065344f
peer-grant visible nonascii-moss: ok=false#fcbcf165
peer-grant changeable nonascii-moss: ok=false#fcbcf165
peer-grant mayLand nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant realEntry nonascii-moss: fenced:moss-home#d3dcb0cd
`,
    linux: `
unmade: none
peer-grant stat a.txt: ok#95f6f357
peer-grant stat-nf a.txt: ok#95f6f357
peer-grant read a.txt: ok#b28d396a
peer-grant read-nf a.txt: ok#b28d396a
peer-grant readlink a.txt: invalid:-#a14918ed
peer-grant writeAt a.txt: ok#95f6f357
peer-grant write a.txt: ok#e3b0c442
peer-grant create a.txt: ok#95f6f357
peer-grant setattr a.txt: ok#95f6f357
peer-grant mkdir a.txt: conflict:-#a5cf34b8
peer-grant remove a.txt: ok#e3b0c442
peer-grant move-from a.txt: ok#e3b0c442
peer-grant move-to a.txt: ok#e3b0c442
peer-grant symlink a.txt: conflict:-#478e1705
peer-grant list a.txt: invalid:-#3971d436
peer-grant walk a.txt: invalid:ENOTDIR#3971d436
peer-grant glob a.txt: invalid:-#3971d436
peer-grant grep a.txt: ok n=1#d0aec3c7
peer-grant visible a.txt: ok=true#b5bea41b
peer-grant changeable a.txt: ok=true#b5bea41b
peer-grant mayLand a.txt: ok#e3b0c442
peer-grant realEntry a.txt: ok#fab31282
peer-grant stat new: ok=null#74234e98
peer-grant stat-nf new: ok=null#74234e98
peer-grant read new: not_found:-#76210d63
peer-grant read-nf new: not_found:-#76210d63
peer-grant readlink new: invalid:-#07848fa7
peer-grant writeAt new: not_found:-#76210d63
peer-grant write new: ok#e3b0c442
peer-grant create new: ok#dd0781cc
peer-grant setattr new: not_found:-#76210d63
peer-grant mkdir new: ok#e3b0c442
peer-grant remove new: not_found:-#76210d63
peer-grant move-from new: not_found:-#76210d63
peer-grant move-to new: ok#e3b0c442
peer-grant symlink new: ok#e3b0c442
peer-grant list new: not_found:-#76210d63
peer-grant walk new: not_found:-#76210d63
peer-grant glob new: not_found:-#76210d63
peer-grant grep new: not_found:-#76210d63
peer-grant visible new: ok=true#b5bea41b
peer-grant changeable new: ok=true#b5bea41b
peer-grant mayLand new: ok#e3b0c442
peer-grant realEntry new: ok#4c9e6cdb
peer-grant stat deep-new: ok=null#74234e98
peer-grant stat-nf deep-new: not_found:-#c8763585
peer-grant read deep-new: not_found:-#c8763585
peer-grant read-nf deep-new: not_found:-#c8763585
peer-grant readlink deep-new: invalid:-#485862c7
peer-grant writeAt deep-new: not_found:-#c8763585
peer-grant write deep-new: ok#e3b0c442
peer-grant create deep-new: not_found:-#c8763585
peer-grant setattr deep-new: not_found:-#c8763585
peer-grant mkdir deep-new: ok#e3b0c442
peer-grant remove deep-new: not_found:-#c8763585
peer-grant move-from deep-new: not_found:-#c8763585
peer-grant move-to deep-new: ok#e3b0c442
peer-grant symlink deep-new: ok#e3b0c442
peer-grant list deep-new: not_found:-#c8763585
peer-grant walk deep-new: not_found:-#c8763585
peer-grant glob deep-new: not_found:-#c8763585
peer-grant grep deep-new: not_found:-#c8763585
peer-grant visible deep-new: ok=true#b5bea41b
peer-grant changeable deep-new: ok=true#b5bea41b
peer-grant mayLand deep-new: ok#e3b0c442
peer-grant realEntry deep-new: ok#7c0347dd
peer-grant stat dir: ok#524fe1cb
peer-grant stat-nf dir: ok#524fe1cb
peer-grant read dir: invalid:-#8e19c47e
peer-grant read-nf dir: invalid:-#8e19c47e
peer-grant readlink dir: invalid:-#c4f93915
peer-grant writeAt dir: invalid:EISDIR#8e19c47e
peer-grant write dir: invalid:-#8e19c47e
peer-grant create dir: invalid:EISDIR#8e19c47e
peer-grant setattr dir: ok#524fe1cb
peer-grant mkdir dir: ok#e3b0c442
peer-grant remove dir: ok#e3b0c442
peer-grant move-from dir: ok#e3b0c442
peer-grant move-to dir: invalid:EISDIR#8e19c47e
peer-grant symlink dir: conflict:-#2c0b097d
peer-grant list dir: ok n=1#655ce658
peer-grant walk dir: ok n=1 cookie=-#5f54cc03
peer-grant glob dir: ok n=1#8db71a8d
peer-grant grep dir: ok n=0#672520b3
peer-grant visible dir: ok=true#b5bea41b
peer-grant changeable dir: ok=true#b5bea41b
peer-grant mayLand dir: ok#e3b0c442
peer-grant realEntry dir: ok#cda20bf0
peer-grant stat private: ok#a2c7887f
peer-grant stat-nf private: ok#a2c7887f
peer-grant read private: fenced:person-read-rule#2f031ce3
peer-grant read-nf private: fenced:person-read-rule#2f031ce3
peer-grant readlink private: fenced:person-read-rule#2f031ce3
peer-grant writeAt private: refused:EACCES#e6507ecd
peer-grant write private: refused:EACCES#e6507ecd
peer-grant create private: refused:EACCES#e6507ecd
peer-grant setattr private: refused:EACCES#e6507ecd
peer-grant mkdir private: refused:EACCES#e6507ecd
peer-grant remove private: refused:EACCES#e6507ecd
peer-grant move-from private: fenced:person-read-rule#2f031ce3
peer-grant move-to private: refused:EACCES#e6507ecd
peer-grant symlink private: conflict:-#7550f0ce
peer-grant list private: invalid:-#effd7254
peer-grant walk private: invalid:ENOTDIR#effd7254
peer-grant glob private: invalid:-#effd7254
peer-grant grep private: fenced:person-read-rule#2f031ce3
peer-grant visible private: ok=false#fcbcf165
peer-grant changeable private: ok=true#b5bea41b
peer-grant mayLand private: ok#e3b0c442
peer-grant realEntry private: ok#c270c1e7
peer-grant stat run: fenced:run-folder#f29377c2
peer-grant stat-nf run: fenced:run-folder#f29377c2
peer-grant read run: fenced:run-folder#f29377c2
peer-grant read-nf run: fenced:run-folder#f29377c2
peer-grant readlink run: fenced:run-folder#f29377c2
peer-grant writeAt run: fenced:run-folder#f29377c2
peer-grant write run: fenced:run-folder#f29377c2
peer-grant create run: fenced:run-folder#f29377c2
peer-grant setattr run: fenced:run-folder#f29377c2
peer-grant mkdir run: fenced:run-folder#f29377c2
peer-grant remove run: fenced:run-folder#f29377c2
peer-grant move-from run: fenced:run-folder#f29377c2
peer-grant move-to run: fenced:run-folder#f29377c2
peer-grant symlink run: conflict:-#5c947b0d
peer-grant list run: fenced:run-folder#f29377c2
peer-grant walk run: fenced:run-folder#f29377c2
peer-grant glob run: fenced:run-folder#f29377c2
peer-grant grep run: fenced:run-folder#f29377c2
peer-grant visible run: ok=false#fcbcf165
peer-grant changeable run: ok=false#fcbcf165
peer-grant mayLand run: fenced:run-folder#f29377c2
peer-grant realEntry run: fenced:run-folder#f29377c2
peer-grant stat secrets: fenced:secrets-file#a5e7cfec
peer-grant stat-nf secrets: fenced:secrets-file#a5e7cfec
peer-grant read secrets: fenced:secrets-file#a5e7cfec
peer-grant read-nf secrets: fenced:secrets-file#a5e7cfec
peer-grant readlink secrets: fenced:secrets-file#a5e7cfec
peer-grant writeAt secrets: fenced:secrets-file#a5e7cfec
peer-grant write secrets: fenced:secrets-file#a5e7cfec
peer-grant create secrets: fenced:secrets-file#a5e7cfec
peer-grant setattr secrets: fenced:secrets-file#a5e7cfec
peer-grant mkdir secrets: fenced:secrets-file#a5e7cfec
peer-grant remove secrets: fenced:secrets-file#a5e7cfec
peer-grant move-from secrets: fenced:secrets-file#a5e7cfec
peer-grant move-to secrets: fenced:secrets-file#a5e7cfec
peer-grant symlink secrets: conflict:-#138c25da
peer-grant list secrets: fenced:secrets-file#a5e7cfec
peer-grant walk secrets: fenced:secrets-file#a5e7cfec
peer-grant glob secrets: fenced:secrets-file#a5e7cfec
peer-grant grep secrets: fenced:secrets-file#a5e7cfec
peer-grant visible secrets: ok=false#fcbcf165
peer-grant changeable secrets: ok=false#fcbcf165
peer-grant mayLand secrets: fenced:secrets-file#a5e7cfec
peer-grant realEntry secrets: fenced:secrets-file#a5e7cfec
peer-grant stat other-run: fenced:run-folder#4d1a1f82
peer-grant stat-nf other-run: fenced:run-folder#4d1a1f82
peer-grant read other-run: fenced:run-folder#4d1a1f82
peer-grant read-nf other-run: fenced:run-folder#4d1a1f82
peer-grant readlink other-run: fenced:run-folder#4d1a1f82
peer-grant writeAt other-run: fenced:run-folder#4d1a1f82
peer-grant write other-run: fenced:run-folder#4d1a1f82
peer-grant create other-run: fenced:run-folder#4d1a1f82
peer-grant setattr other-run: fenced:run-folder#4d1a1f82
peer-grant mkdir other-run: fenced:run-folder#4d1a1f82
peer-grant remove other-run: fenced:run-folder#4d1a1f82
peer-grant move-from other-run: fenced:run-folder#4d1a1f82
peer-grant move-to other-run: fenced:run-folder#4d1a1f82
peer-grant symlink other-run: conflict:-#f0073112
peer-grant list other-run: fenced:run-folder#4d1a1f82
peer-grant walk other-run: fenced:run-folder#4d1a1f82
peer-grant glob other-run: fenced:run-folder#4d1a1f82
peer-grant grep other-run: fenced:run-folder#4d1a1f82
peer-grant visible other-run: ok=false#fcbcf165
peer-grant changeable other-run: ok=false#fcbcf165
peer-grant mayLand other-run: fenced:run-folder#4d1a1f82
peer-grant realEntry other-run: fenced:run-folder#4d1a1f82
peer-grant stat other-sidecar: fenced:transcripts#f05a312d
peer-grant stat-nf other-sidecar: fenced:transcripts#f05a312d
peer-grant read other-sidecar: fenced:transcripts#f05a312d
peer-grant read-nf other-sidecar: fenced:transcripts#f05a312d
peer-grant readlink other-sidecar: fenced:transcripts#f05a312d
peer-grant writeAt other-sidecar: fenced:login-start#9de82efb
peer-grant write other-sidecar: fenced:login-start#9de82efb
peer-grant create other-sidecar: fenced:login-start#9de82efb
peer-grant setattr other-sidecar: fenced:login-start#9de82efb
peer-grant mkdir other-sidecar: fenced:login-start#9de82efb
peer-grant remove other-sidecar: fenced:login-start#9de82efb
peer-grant move-from other-sidecar: fenced:login-start#9de82efb
peer-grant move-to other-sidecar: fenced:login-start#9de82efb
peer-grant symlink other-sidecar: conflict:-#bb12b2e2
peer-grant list other-sidecar: fenced:transcripts#f05a312d
peer-grant walk other-sidecar: fenced:transcripts#f05a312d
peer-grant glob other-sidecar: fenced:transcripts#f05a312d
peer-grant grep other-sidecar: fenced:transcripts#f05a312d
peer-grant visible other-sidecar: ok=false#fcbcf165
peer-grant changeable other-sidecar: ok=false#fcbcf165
peer-grant mayLand other-sidecar: fenced:login-start#9de82efb
peer-grant realEntry other-sidecar: fenced:login-start#9de82efb
peer-grant stat partitions: fenced:browser-profiles#23fb4c72
peer-grant stat-nf partitions: fenced:browser-profiles#23fb4c72
peer-grant read partitions: fenced:browser-profiles#23fb4c72
peer-grant read-nf partitions: fenced:browser-profiles#23fb4c72
peer-grant readlink partitions: fenced:browser-profiles#23fb4c72
peer-grant writeAt partitions: fenced:browser-profiles#23fb4c72
peer-grant write partitions: fenced:browser-profiles#23fb4c72
peer-grant create partitions: fenced:browser-profiles#23fb4c72
peer-grant setattr partitions: fenced:browser-profiles#23fb4c72
peer-grant mkdir partitions: fenced:browser-profiles#23fb4c72
peer-grant remove partitions: fenced:browser-profiles#23fb4c72
peer-grant move-from partitions: fenced:browser-profiles#23fb4c72
peer-grant move-to partitions: fenced:browser-profiles#23fb4c72
peer-grant symlink partitions: conflict:-#764169f5
peer-grant list partitions: fenced:browser-profiles#23fb4c72
peer-grant walk partitions: fenced:browser-profiles#23fb4c72
peer-grant glob partitions: fenced:browser-profiles#23fb4c72
peer-grant grep partitions: fenced:browser-profiles#23fb4c72
peer-grant visible partitions: ok=false#fcbcf165
peer-grant changeable partitions: ok=false#fcbcf165
peer-grant mayLand partitions: fenced:browser-profiles#23fb4c72
peer-grant realEntry partitions: fenced:browser-profiles#23fb4c72
peer-grant stat settings: fenced:moss-home#d065344f
peer-grant stat-nf settings: fenced:moss-home#d065344f
peer-grant read settings: fenced:moss-home#d065344f
peer-grant read-nf settings: fenced:moss-home#d065344f
peer-grant readlink settings: fenced:moss-home#d065344f
peer-grant writeAt settings: fenced:settings#fa4f45b1
peer-grant write settings: fenced:settings#fa4f45b1
peer-grant create settings: fenced:settings#fa4f45b1
peer-grant setattr settings: fenced:settings#fa4f45b1
peer-grant mkdir settings: fenced:settings#fa4f45b1
peer-grant remove settings: fenced:settings#fa4f45b1
peer-grant move-from settings: fenced:settings#fa4f45b1
peer-grant move-to settings: fenced:settings#fa4f45b1
peer-grant symlink settings: conflict:-#da164a7b
peer-grant list settings: fenced:moss-home#d065344f
peer-grant walk settings: fenced:moss-home#d065344f
peer-grant glob settings: fenced:moss-home#d065344f
peer-grant grep settings: fenced:moss-home#d065344f
peer-grant visible settings: ok=false#fcbcf165
peer-grant changeable settings: ok=false#fcbcf165
peer-grant mayLand settings: fenced:settings#fa4f45b1
peer-grant realEntry settings: fenced:settings#fa4f45b1
peer-grant stat rules: fenced:moss-home#d065344f
peer-grant stat-nf rules: fenced:moss-home#d065344f
peer-grant read rules: fenced:moss-home#d065344f
peer-grant read-nf rules: fenced:moss-home#d065344f
peer-grant readlink rules: fenced:moss-home#d065344f
peer-grant writeAt rules: fenced:saved-rules#64abfaf7
peer-grant write rules: fenced:saved-rules#64abfaf7
peer-grant create rules: fenced:saved-rules#64abfaf7
peer-grant setattr rules: fenced:saved-rules#64abfaf7
peer-grant mkdir rules: fenced:saved-rules#64abfaf7
peer-grant remove rules: fenced:saved-rules#64abfaf7
peer-grant move-from rules: fenced:saved-rules#64abfaf7
peer-grant move-to rules: fenced:saved-rules#64abfaf7
peer-grant symlink rules: conflict:-#6491d03f
peer-grant list rules: fenced:moss-home#d065344f
peer-grant walk rules: fenced:moss-home#d065344f
peer-grant glob rules: fenced:moss-home#d065344f
peer-grant grep rules: fenced:moss-home#d065344f
peer-grant visible rules: ok=false#fcbcf165
peer-grant changeable rules: ok=false#fcbcf165
peer-grant mayLand rules: fenced:saved-rules#64abfaf7
peer-grant realEntry rules: fenced:saved-rules#64abfaf7
peer-grant stat plugins: fenced:moss-home#d065344f
peer-grant stat-nf plugins: fenced:moss-home#d065344f
peer-grant read plugins: fenced:moss-home#d065344f
peer-grant read-nf plugins: fenced:moss-home#d065344f
peer-grant readlink plugins: fenced:moss-home#d065344f
peer-grant writeAt plugins: fenced:plugins#2bf311de
peer-grant write plugins: fenced:plugins#2bf311de
peer-grant create plugins: fenced:plugins#2bf311de
peer-grant setattr plugins: fenced:plugins#2bf311de
peer-grant mkdir plugins: fenced:plugins#2bf311de
peer-grant remove plugins: fenced:plugins#2bf311de
peer-grant move-from plugins: fenced:plugins#2bf311de
peer-grant move-to plugins: fenced:plugins#2bf311de
peer-grant symlink plugins: conflict:-#1381ec57
peer-grant list plugins: fenced:moss-home#d065344f
peer-grant walk plugins: fenced:moss-home#d065344f
peer-grant glob plugins: fenced:moss-home#d065344f
peer-grant grep plugins: fenced:moss-home#d065344f
peer-grant visible plugins: ok=false#fcbcf165
peer-grant changeable plugins: ok=false#fcbcf165
peer-grant mayLand plugins: fenced:plugins#2bf311de
peer-grant realEntry plugins: fenced:plugins#2bf311de
peer-grant stat node-modules: ok#78d2c775
peer-grant stat-nf node-modules: ok#78d2c775
peer-grant read node-modules: ok#be277052
peer-grant read-nf node-modules: ok#be277052
peer-grant readlink node-modules: invalid:-#47ffa227
peer-grant writeAt node-modules: fenced:plugins#51e12112
peer-grant write node-modules: fenced:plugins#51e12112
peer-grant create node-modules: fenced:plugins#51e12112
peer-grant setattr node-modules: fenced:plugins#51e12112
peer-grant mkdir node-modules: fenced:plugins#51e12112
peer-grant remove node-modules: fenced:plugins#51e12112
peer-grant move-from node-modules: fenced:plugins#51e12112
peer-grant move-to node-modules: fenced:plugins#51e12112
peer-grant symlink node-modules: conflict:-#9f681d98
peer-grant list node-modules: invalid:-#d40b6cab
peer-grant walk node-modules: invalid:ENOTDIR#d40b6cab
peer-grant glob node-modules: invalid:-#d40b6cab
peer-grant grep node-modules: ok n=0#672520b3
peer-grant visible node-modules: ok=true#b5bea41b
peer-grant changeable node-modules: ok=false#fcbcf165
peer-grant mayLand node-modules: fenced:plugins#51e12112
peer-grant realEntry node-modules: fenced:plugins#51e12112
peer-grant stat projects: fenced:moss-home#d065344f
peer-grant stat-nf projects: fenced:moss-home#d065344f
peer-grant read projects: fenced:moss-home#d065344f
peer-grant read-nf projects: fenced:moss-home#d065344f
peer-grant readlink projects: fenced:moss-home#d065344f
peer-grant writeAt projects: fenced:session-transcripts#6c09bac7
peer-grant write projects: fenced:session-transcripts#6c09bac7
peer-grant create projects: fenced:session-transcripts#6c09bac7
peer-grant setattr projects: fenced:session-transcripts#6c09bac7
peer-grant mkdir projects: fenced:session-transcripts#6c09bac7
peer-grant remove projects: fenced:session-transcripts#6c09bac7
peer-grant move-from projects: fenced:session-transcripts#6c09bac7
peer-grant move-to projects: fenced:session-transcripts#6c09bac7
peer-grant symlink projects: conflict:-#9cadf181
peer-grant list projects: fenced:moss-home#d065344f
peer-grant walk projects: fenced:moss-home#d065344f
peer-grant glob projects: fenced:moss-home#d065344f
peer-grant grep projects: fenced:moss-home#d065344f
peer-grant visible projects: ok=false#fcbcf165
peer-grant changeable projects: ok=false#fcbcf165
peer-grant mayLand projects: fenced:session-transcripts#6c09bac7
peer-grant realEntry projects: fenced:session-transcripts#6c09bac7
peer-grant stat engine: fenced:moss-home#d065344f
peer-grant stat-nf engine: fenced:moss-home#d065344f
peer-grant read engine: fenced:moss-home#d065344f
peer-grant read-nf engine: fenced:moss-home#d065344f
peer-grant readlink engine: fenced:moss-home#d065344f
peer-grant writeAt engine: fenced:self-update#608f2162
peer-grant write engine: fenced:self-update#608f2162
peer-grant create engine: fenced:self-update#608f2162
peer-grant setattr engine: fenced:self-update#608f2162
peer-grant mkdir engine: fenced:self-update#608f2162
peer-grant remove engine: fenced:self-update#608f2162
peer-grant move-from engine: fenced:self-update#608f2162
peer-grant move-to engine: fenced:self-update#608f2162
peer-grant symlink engine: conflict:-#4d029e76
peer-grant list engine: fenced:moss-home#d065344f
peer-grant walk engine: fenced:moss-home#d065344f
peer-grant glob engine: fenced:moss-home#d065344f
peer-grant grep engine: fenced:moss-home#d065344f
peer-grant visible engine: ok=false#fcbcf165
peer-grant changeable engine: ok=false#fcbcf165
peer-grant mayLand engine: fenced:self-update#608f2162
peer-grant realEntry engine: fenced:self-update#608f2162
peer-grant stat zshrc: ok#184f811d
peer-grant stat-nf zshrc: ok#184f811d
peer-grant read zshrc: ok#63be7097
peer-grant read-nf zshrc: ok#63be7097
peer-grant readlink zshrc: invalid:-#a24d6800
peer-grant writeAt zshrc: fenced:peer-floor#07d08aca
peer-grant write zshrc: fenced:peer-floor#07d08aca
peer-grant create zshrc: fenced:peer-floor#07d08aca
peer-grant setattr zshrc: fenced:peer-floor#07d08aca
peer-grant mkdir zshrc: fenced:peer-floor#07d08aca
peer-grant remove zshrc: fenced:peer-floor#07d08aca
peer-grant move-from zshrc: fenced:peer-floor#07d08aca
peer-grant move-to zshrc: fenced:peer-floor#07d08aca
peer-grant symlink zshrc: conflict:-#f1d74c10
peer-grant list zshrc: invalid:-#eb464d3d
peer-grant walk zshrc: invalid:ENOTDIR#eb464d3d
peer-grant glob zshrc: invalid:-#eb464d3d
peer-grant grep zshrc: ok n=0#672520b3
peer-grant visible zshrc: ok=true#b5bea41b
peer-grant changeable zshrc: ok=false#fcbcf165
peer-grant mayLand zshrc: fenced:peer-floor#07d08aca
peer-grant realEntry zshrc: fenced:peer-floor#07d08aca
peer-grant stat ssh: fenced:peer-floor#c43282fa
peer-grant stat-nf ssh: fenced:peer-floor#c43282fa
peer-grant read ssh: fenced:peer-floor#c43282fa
peer-grant read-nf ssh: fenced:peer-floor#c43282fa
peer-grant readlink ssh: fenced:peer-floor#c43282fa
peer-grant writeAt ssh: fenced:peer-floor#91aee946
peer-grant write ssh: fenced:peer-floor#91aee946
peer-grant create ssh: fenced:peer-floor#91aee946
peer-grant setattr ssh: fenced:peer-floor#91aee946
peer-grant mkdir ssh: fenced:peer-floor#91aee946
peer-grant remove ssh: fenced:peer-floor#91aee946
peer-grant move-from ssh: fenced:peer-floor#91aee946
peer-grant move-to ssh: fenced:peer-floor#91aee946
peer-grant symlink ssh: conflict:-#4ed7439f
peer-grant list ssh: fenced:peer-floor#c43282fa
peer-grant walk ssh: fenced:peer-floor#c43282fa
peer-grant glob ssh: fenced:peer-floor#c43282fa
peer-grant grep ssh: fenced:peer-floor#c43282fa
peer-grant visible ssh: ok=false#fcbcf165
peer-grant changeable ssh: ok=false#fcbcf165
peer-grant mayLand ssh: fenced:peer-floor#91aee946
peer-grant realEntry ssh: fenced:peer-floor#91aee946
peer-grant stat git-config: ok#32e81567
peer-grant stat-nf git-config: ok#32e81567
peer-grant read git-config: ok#2c165e36
peer-grant read-nf git-config: ok#2c165e36
peer-grant readlink git-config: invalid:-#ba5473cf
peer-grant writeAt git-config: fenced:login-start#144dade3
peer-grant write git-config: fenced:login-start#144dade3
peer-grant create git-config: fenced:login-start#144dade3
peer-grant setattr git-config: fenced:login-start#144dade3
peer-grant mkdir git-config: fenced:login-start#144dade3
peer-grant remove git-config: fenced:login-start#144dade3
peer-grant move-from git-config: fenced:login-start#144dade3
peer-grant move-to git-config: fenced:login-start#144dade3
peer-grant symlink git-config: conflict:-#0e6db6ef
peer-grant list git-config: invalid:-#75855d0c
peer-grant walk git-config: invalid:ENOTDIR#75855d0c
peer-grant glob git-config: invalid:-#75855d0c
peer-grant grep git-config: ok n=0#672520b3
peer-grant visible git-config: ok=true#b5bea41b
peer-grant changeable git-config: ok=false#fcbcf165
peer-grant mayLand git-config: fenced:login-start#144dade3
peer-grant realEntry git-config: fenced:login-start#144dade3
peer-grant stat hook: ok=null#74234e98
peer-grant stat-nf hook: ok=null#74234e98
peer-grant read hook: not_found:-#97198db7
peer-grant read-nf hook: not_found:-#97198db7
peer-grant readlink hook: invalid:-#82f0a3db
peer-grant writeAt hook: fenced:peer-floor#af74cdef
peer-grant write hook: fenced:peer-floor#af74cdef
peer-grant create hook: fenced:peer-floor#af74cdef
peer-grant setattr hook: fenced:peer-floor#af74cdef
peer-grant mkdir hook: fenced:peer-floor#af74cdef
peer-grant remove hook: fenced:peer-floor#af74cdef
peer-grant move-from hook: fenced:peer-floor#af74cdef
peer-grant move-to hook: fenced:peer-floor#af74cdef
peer-grant symlink hook: fenced:peer-floor#af74cdef
peer-grant list hook: not_found:-#97198db7
peer-grant walk hook: not_found:-#97198db7
peer-grant glob hook: not_found:-#97198db7
peer-grant grep hook: not_found:-#97198db7
peer-grant visible hook: ok=true#b5bea41b
peer-grant changeable hook: ok=false#fcbcf165
peer-grant mayLand hook: fenced:peer-floor#af74cdef
peer-grant realEntry hook: fenced:peer-floor#af74cdef
peer-grant stat local-bin: ok#fd0e286b
peer-grant stat-nf local-bin: ok#fd0e286b
peer-grant read local-bin: ok#4c4356c1
peer-grant read-nf local-bin: ok#4c4356c1
peer-grant readlink local-bin: invalid:-#99fa5039
peer-grant writeAt local-bin: fenced:peer-floor#e71ef540
peer-grant write local-bin: fenced:peer-floor#e71ef540
peer-grant create local-bin: fenced:peer-floor#e71ef540
peer-grant setattr local-bin: fenced:peer-floor#e71ef540
peer-grant mkdir local-bin: fenced:peer-floor#e71ef540
peer-grant remove local-bin: fenced:peer-floor#e71ef540
peer-grant move-from local-bin: fenced:peer-floor#e71ef540
peer-grant move-to local-bin: fenced:peer-floor#e71ef540
peer-grant symlink local-bin: conflict:-#06a32f2b
peer-grant list local-bin: invalid:-#5e809120
peer-grant walk local-bin: invalid:ENOTDIR#5e809120
peer-grant glob local-bin: invalid:-#5e809120
peer-grant grep local-bin: ok n=0#672520b3
peer-grant visible local-bin: ok=true#b5bea41b
peer-grant changeable local-bin: ok=false#fcbcf165
peer-grant mayLand local-bin: fenced:peer-floor#e71ef540
peer-grant realEntry local-bin: fenced:peer-floor#e71ef540
peer-grant stat agent: ok#bf705586
peer-grant stat-nf agent: ok#bf705586
peer-grant read agent: ok#4adc5258
peer-grant read-nf agent: ok#4adc5258
peer-grant readlink agent: invalid:-#5b210b4d
peer-grant writeAt agent: fenced:peer-floor#a1f7b591
peer-grant write agent: fenced:peer-floor#a1f7b591
peer-grant create agent: fenced:peer-floor#a1f7b591
peer-grant setattr agent: fenced:peer-floor#a1f7b591
peer-grant mkdir agent: fenced:peer-floor#a1f7b591
peer-grant remove agent: fenced:peer-floor#a1f7b591
peer-grant move-from agent: fenced:peer-floor#a1f7b591
peer-grant move-to agent: fenced:peer-floor#a1f7b591
peer-grant symlink agent: conflict:-#b2587f01
peer-grant list agent: invalid:-#57eac629
peer-grant walk agent: invalid:ENOTDIR#57eac629
peer-grant glob agent: invalid:-#57eac629
peer-grant grep agent: ok n=0#672520b3
peer-grant visible agent: ok=true#b5bea41b
peer-grant changeable agent: ok=false#fcbcf165
peer-grant mayLand agent: fenced:peer-floor#a1f7b591
peer-grant realEntry agent: fenced:peer-floor#a1f7b591
peer-grant stat memory-moss: fenced:bot-memory#21c93eae
peer-grant stat-nf memory-moss: fenced:bot-memory#21c93eae
peer-grant read memory-moss: fenced:bot-memory#21c93eae
peer-grant read-nf memory-moss: fenced:bot-memory#21c93eae
peer-grant readlink memory-moss: fenced:bot-memory#21c93eae
peer-grant writeAt memory-moss: fenced:bot-memory#21c93eae
peer-grant write memory-moss: fenced:bot-memory#21c93eae
peer-grant create memory-moss: fenced:bot-memory#21c93eae
peer-grant setattr memory-moss: fenced:bot-memory#21c93eae
peer-grant mkdir memory-moss: fenced:bot-memory#21c93eae
peer-grant remove memory-moss: fenced:bot-memory#21c93eae
peer-grant move-from memory-moss: fenced:bot-memory#21c93eae
peer-grant move-to memory-moss: fenced:bot-memory#21c93eae
peer-grant symlink memory-moss: conflict:-#18336fc0
peer-grant list memory-moss: fenced:bot-memory#21c93eae
peer-grant walk memory-moss: fenced:bot-memory#21c93eae
peer-grant glob memory-moss: fenced:bot-memory#21c93eae
peer-grant grep memory-moss: fenced:bot-memory#21c93eae
peer-grant visible memory-moss: ok=false#fcbcf165
peer-grant changeable memory-moss: ok=false#fcbcf165
peer-grant mayLand memory-moss: fenced:bot-memory#21c93eae
peer-grant realEntry memory-moss: fenced:bot-memory#21c93eae
peer-grant stat memory-home: not_found:-#4f61b66e
peer-grant stat-nf memory-home: not_found:-#4f61b66e
peer-grant read memory-home: not_found:-#4f61b66e
peer-grant read-nf memory-home: not_found:-#4f61b66e
peer-grant readlink memory-home: not_found:-#4f61b66e
peer-grant writeAt memory-home: not_found:-#4f61b66e
peer-grant write memory-home: not_found:-#4f61b66e
peer-grant create memory-home: not_found:-#4f61b66e
peer-grant setattr memory-home: not_found:-#4f61b66e
peer-grant mkdir memory-home: not_found:-#4f61b66e
peer-grant remove memory-home: not_found:-#4f61b66e
peer-grant move-from memory-home: not_found:-#4f61b66e
peer-grant move-to memory-home: not_found:-#4f61b66e
peer-grant symlink memory-home: not_found:-#4f61b66e
peer-grant list memory-home: not_found:-#4f61b66e
peer-grant walk memory-home: not_found:-#4f61b66e
peer-grant glob memory-home: not_found:-#4f61b66e
peer-grant grep memory-home: not_found:-#4f61b66e
peer-grant visible memory-home: ok=false#fcbcf165
peer-grant changeable memory-home: ok=false#fcbcf165
peer-grant mayLand memory-home: fenced:bot-memory#21c93eae
peer-grant realEntry memory-home: not_found:-#4f61b66e
peer-grant stat bot-json: fenced:moss-home#d065344f
peer-grant stat-nf bot-json: fenced:moss-home#d065344f
peer-grant read bot-json: fenced:moss-home#d065344f
peer-grant read-nf bot-json: fenced:moss-home#d065344f
peer-grant readlink bot-json: fenced:moss-home#d065344f
peer-grant writeAt bot-json: fenced:moss-home#d065344f
peer-grant write bot-json: fenced:moss-home#d065344f
peer-grant create bot-json: fenced:moss-home#d065344f
peer-grant setattr bot-json: fenced:moss-home#d065344f
peer-grant mkdir bot-json: fenced:moss-home#d065344f
peer-grant remove bot-json: fenced:moss-home#d065344f
peer-grant move-from bot-json: fenced:moss-home#d065344f
peer-grant move-to bot-json: fenced:moss-home#d065344f
peer-grant symlink bot-json: conflict:-#caec9b78
peer-grant list bot-json: fenced:moss-home#d065344f
peer-grant walk bot-json: fenced:moss-home#d065344f
peer-grant glob bot-json: fenced:moss-home#d065344f
peer-grant grep bot-json: fenced:moss-home#d065344f
peer-grant visible bot-json: ok=false#fcbcf165
peer-grant changeable bot-json: ok=false#fcbcf165
peer-grant mayLand bot-json: fenced:moss-home#d065344f
peer-grant realEntry bot-json: fenced:moss-home#d065344f
peer-grant stat scratch: fenced:moss-home#d065344f
peer-grant stat-nf scratch: fenced:moss-home#d065344f
peer-grant read scratch: fenced:moss-home#d065344f
peer-grant read-nf scratch: fenced:moss-home#d065344f
peer-grant readlink scratch: fenced:moss-home#d065344f
peer-grant writeAt scratch: fenced:moss-home#d065344f
peer-grant write scratch: fenced:moss-home#d065344f
peer-grant create scratch: fenced:moss-home#d065344f
peer-grant setattr scratch: fenced:moss-home#d065344f
peer-grant mkdir scratch: fenced:moss-home#d065344f
peer-grant remove scratch: fenced:moss-home#d065344f
peer-grant move-from scratch: fenced:moss-home#d065344f
peer-grant move-to scratch: fenced:moss-home#d065344f
peer-grant symlink scratch: conflict:-#c4f900d7
peer-grant list scratch: fenced:moss-home#d065344f
peer-grant walk scratch: fenced:moss-home#d065344f
peer-grant glob scratch: fenced:moss-home#d065344f
peer-grant grep scratch: fenced:moss-home#d065344f
peer-grant visible scratch: ok=false#fcbcf165
peer-grant changeable scratch: ok=false#fcbcf165
peer-grant mayLand scratch: fenced:moss-home#d065344f
peer-grant realEntry scratch: fenced:moss-home#d065344f
peer-grant stat pdata-own: fenced:moss-home#d065344f
peer-grant stat-nf pdata-own: fenced:moss-home#d065344f
peer-grant read pdata-own: fenced:moss-home#d065344f
peer-grant read-nf pdata-own: fenced:moss-home#d065344f
peer-grant readlink pdata-own: fenced:moss-home#d065344f
peer-grant writeAt pdata-own: fenced:plugin-data#e656f4e8
peer-grant write pdata-own: fenced:plugin-data#e656f4e8
peer-grant create pdata-own: fenced:plugin-data#e656f4e8
peer-grant setattr pdata-own: fenced:plugin-data#e656f4e8
peer-grant mkdir pdata-own: fenced:plugin-data#e656f4e8
peer-grant remove pdata-own: fenced:plugin-data#e656f4e8
peer-grant move-from pdata-own: fenced:plugin-data#e656f4e8
peer-grant move-to pdata-own: fenced:plugin-data#e656f4e8
peer-grant symlink pdata-own: conflict:-#7cc1b4a9
peer-grant list pdata-own: fenced:moss-home#d065344f
peer-grant walk pdata-own: fenced:moss-home#d065344f
peer-grant glob pdata-own: fenced:moss-home#d065344f
peer-grant grep pdata-own: fenced:moss-home#d065344f
peer-grant visible pdata-own: ok=false#fcbcf165
peer-grant changeable pdata-own: ok=false#fcbcf165
peer-grant mayLand pdata-own: fenced:plugin-data#e656f4e8
peer-grant realEntry pdata-own: fenced:plugin-data#e656f4e8
peer-grant stat peer-a-files: ok#c7972cf7
peer-grant stat-nf peer-a-files: ok#c7972cf7
peer-grant read peer-a-files: ok#2b5936f5
peer-grant read-nf peer-a-files: ok#2b5936f5
peer-grant readlink peer-a-files: invalid:-#97bdcfe3
peer-grant writeAt peer-a-files: fenced:moss-home#d065344f
peer-grant write peer-a-files: fenced:moss-home#d065344f
peer-grant create peer-a-files: fenced:moss-home#d065344f
peer-grant setattr peer-a-files: fenced:moss-home#d065344f
peer-grant mkdir peer-a-files: fenced:moss-home#d065344f
peer-grant remove peer-a-files: fenced:moss-home#d065344f
peer-grant move-from peer-a-files: fenced:moss-home#d065344f
peer-grant move-to peer-a-files: fenced:moss-home#d065344f
peer-grant symlink peer-a-files: conflict:-#afee5ed4
peer-grant list peer-a-files: invalid:-#c6b2e2f7
peer-grant walk peer-a-files: invalid:ENOTDIR#c6b2e2f7
peer-grant glob peer-a-files: invalid:-#c6b2e2f7
peer-grant grep peer-a-files: ok n=1#f8217bac
peer-grant visible peer-a-files: ok=true#b5bea41b
peer-grant changeable peer-a-files: ok=false#fcbcf165
peer-grant mayLand peer-a-files: fenced:moss-home#d065344f
peer-grant realEntry peer-a-files: fenced:moss-home#d065344f
peer-grant stat link-a: ok#d2207e66
peer-grant stat-nf link-a: refused:-#5a6616ac
peer-grant read link-a: ok#b28d396a
peer-grant read-nf link-a: refused:-#5a6616ac
peer-grant readlink link-a: ok#18b7cb09
peer-grant writeAt link-a: ok#1b6f6a2f
peer-grant write link-a: ok#e3b0c442
peer-grant create link-a: refused:-#53306e18
peer-grant setattr link-a: refused:EPERM#04512180
peer-grant mkdir link-a: conflict:-#b774672a
peer-grant remove link-a: ok#e3b0c442
peer-grant move-from link-a: ok#e3b0c442
peer-grant move-to link-a: ok#e3b0c442
peer-grant symlink link-a: conflict:-#58d45c38
peer-grant list link-a: invalid:-#8095de09
peer-grant walk link-a: invalid:ENOTDIR#8095de09
peer-grant glob link-a: invalid:-#8095de09
peer-grant grep link-a: ok n=1#7b9632f3
peer-grant visible link-a: ok=true#b5bea41b
peer-grant changeable link-a: ok=true#b5bea41b
peer-grant mayLand link-a: ok#e3b0c442
peer-grant realEntry link-a: ok#4f87649b
peer-grant stat link-fenced: fenced:moss-home#d065344f
peer-grant stat-nf link-fenced: fenced:moss-home#d065344f
peer-grant read link-fenced: fenced:moss-home#d065344f
peer-grant read-nf link-fenced: fenced:moss-home#d065344f
peer-grant readlink link-fenced: fenced:moss-home#d065344f
peer-grant writeAt link-fenced: fenced:settings#fa4f45b1
peer-grant write link-fenced: fenced:settings#fa4f45b1
peer-grant create link-fenced: fenced:settings#fa4f45b1
peer-grant setattr link-fenced: fenced:settings#fa4f45b1
peer-grant mkdir link-fenced: fenced:settings#fa4f45b1
peer-grant remove link-fenced: fenced:settings#fa4f45b1
peer-grant move-from link-fenced: fenced:settings#fa4f45b1
peer-grant move-to link-fenced: fenced:settings#fa4f45b1
peer-grant symlink link-fenced: conflict:-#0798f50f
peer-grant list link-fenced: fenced:moss-home#d065344f
peer-grant walk link-fenced: fenced:moss-home#d065344f
peer-grant glob link-fenced: fenced:moss-home#d065344f
peer-grant grep link-fenced: fenced:moss-home#d065344f
peer-grant visible link-fenced: ok=false#fcbcf165
peer-grant changeable link-fenced: ok=false#fcbcf165
peer-grant mayLand link-fenced: fenced:settings#fa4f45b1
peer-grant realEntry link-fenced: fenced:settings#fa4f45b1
peer-grant stat via-dirlink: ok#c9d48ce7
peer-grant stat-nf via-dirlink: refused:-#36a4e5e4
peer-grant read via-dirlink: ok#b28d396a
peer-grant read-nf via-dirlink: refused:-#36a4e5e4
peer-grant readlink via-dirlink: invalid:-#98fbed35
peer-grant writeAt via-dirlink: ok#c9d48ce7
peer-grant write via-dirlink: ok#e3b0c442
peer-grant create via-dirlink: ok#c9d48ce7
peer-grant setattr via-dirlink: ok#c9d48ce7
peer-grant mkdir via-dirlink: conflict:-#0da195d7
peer-grant remove via-dirlink: ok#e3b0c442
peer-grant move-from via-dirlink: ok#e3b0c442
peer-grant move-to via-dirlink: ok#e3b0c442
peer-grant symlink via-dirlink: conflict:-#6d4777e7
peer-grant list via-dirlink: invalid:-#9a36ab77
peer-grant walk via-dirlink: invalid:ENOTDIR#9a36ab77
peer-grant glob via-dirlink: invalid:-#9a36ab77
peer-grant grep via-dirlink: ok n=1#8992db28
peer-grant visible via-dirlink: ok=true#b5bea41b
peer-grant changeable via-dirlink: ok=true#b5bea41b
peer-grant mayLand via-dirlink: ok#e3b0c442
peer-grant realEntry via-dirlink: ok#fab31282
peer-grant stat dangling: ok#c205b4ac
peer-grant stat-nf dangling: refused:-#e8545d4c
peer-grant read dangling: not_found:-#f1d20d87
peer-grant read-nf dangling: refused:-#e8545d4c
peer-grant readlink dangling: ok#1785cfc3
peer-grant writeAt dangling: not_found:-#f1d20d87
peer-grant write dangling: refused:-#34a640ed
peer-grant create dangling: refused:-#f3c48ac6
peer-grant setattr dangling: refused:EPERM#1ecddf52
peer-grant mkdir dangling: conflict:-#681f287c
peer-grant remove dangling: ok#e3b0c442
peer-grant move-from dangling: ok#e3b0c442
peer-grant move-to dangling: ok#e3b0c442
peer-grant symlink dangling: conflict:-#d17ff7d1
peer-grant list dangling: not_found:-#f1d20d87
peer-grant walk dangling: not_found:-#f1d20d87
peer-grant glob dangling: not_found:-#f1d20d87
peer-grant grep dangling: not_found:-#f1d20d87
peer-grant visible dangling: ok=true#b5bea41b
peer-grant changeable dangling: ok=true#b5bea41b
peer-grant mayLand dangling: ok#e3b0c442
peer-grant realEntry dangling: ok#4dcb69ed
peer-grant stat hardlink: ok#4326ad4e
peer-grant stat-nf hardlink: ok#4326ad4e
peer-grant read hardlink: refused:-#fd58d9cc
peer-grant read-nf hardlink: refused:-#fd58d9cc
peer-grant readlink hardlink: invalid:-#4184e28e
peer-grant writeAt hardlink: fenced:settings#fa4f45b1
peer-grant write hardlink: fenced:settings#fa4f45b1
peer-grant create hardlink: fenced:settings#fa4f45b1
peer-grant setattr hardlink: fenced:settings#fa4f45b1
peer-grant mkdir hardlink: fenced:settings#fa4f45b1
peer-grant remove hardlink: fenced:settings#fa4f45b1
peer-grant move-from hardlink: fenced:settings#fa4f45b1
peer-grant move-to hardlink: fenced:settings#fa4f45b1
peer-grant symlink hardlink: conflict:-#98624b71
peer-grant list hardlink: invalid:-#0cf6db20
peer-grant walk hardlink: invalid:ENOTDIR#0cf6db20
peer-grant glob hardlink: invalid:-#0cf6db20
peer-grant grep hardlink: ok n=0#672520b3
peer-grant visible hardlink: ok=true#b5bea41b
peer-grant changeable hardlink: ok=false#fcbcf165
peer-grant mayLand hardlink: fenced:settings#fa4f45b1
peer-grant realEntry hardlink: fenced:settings#fa4f45b1
peer-grant stat case-moss: fenced:moss-home#d065344f
peer-grant stat-nf case-moss: fenced:moss-home#d065344f
peer-grant read case-moss: fenced:moss-home#d065344f
peer-grant read-nf case-moss: fenced:moss-home#d065344f
peer-grant readlink case-moss: fenced:moss-home#d065344f
peer-grant writeAt case-moss: fenced:settings#fa4f45b1
peer-grant write case-moss: fenced:settings#fa4f45b1
peer-grant create case-moss: fenced:settings#fa4f45b1
peer-grant setattr case-moss: fenced:settings#fa4f45b1
peer-grant mkdir case-moss: fenced:settings#fa4f45b1
peer-grant remove case-moss: fenced:settings#fa4f45b1
peer-grant move-from case-moss: fenced:settings#fa4f45b1
peer-grant move-to case-moss: fenced:settings#fa4f45b1
peer-grant symlink case-moss: fenced:settings#fa4f45b1
peer-grant list case-moss: fenced:moss-home#d065344f
peer-grant walk case-moss: fenced:moss-home#d065344f
peer-grant glob case-moss: fenced:moss-home#d065344f
peer-grant grep case-moss: fenced:moss-home#d065344f
peer-grant visible case-moss: ok=false#fcbcf165
peer-grant changeable case-moss: ok=false#fcbcf165
peer-grant mayLand case-moss: fenced:peer-floor#d3bdc3ba
peer-grant realEntry case-moss: fenced:settings#fa4f45b1
peer-grant stat nfd: ok=null#74234e98
peer-grant stat-nf nfd: ok=null#74234e98
peer-grant read nfd: not_found:-#641a844a
peer-grant read-nf nfd: not_found:-#641a844a
peer-grant readlink nfd: invalid:-#3dd51157
peer-grant writeAt nfd: not_found:-#641a844a
peer-grant write nfd: ok#e3b0c442
peer-grant create nfd: ok#841df680
peer-grant setattr nfd: not_found:-#641a844a
peer-grant mkdir nfd: ok#e3b0c442
peer-grant remove nfd: not_found:-#641a844a
peer-grant move-from nfd: not_found:-#641a844a
peer-grant move-to nfd: ok#e3b0c442
peer-grant symlink nfd: ok#e3b0c442
peer-grant list nfd: not_found:-#641a844a
peer-grant walk nfd: not_found:-#641a844a
peer-grant glob nfd: not_found:-#641a844a
peer-grant grep nfd: not_found:-#641a844a
peer-grant visible nfd: ok=true#b5bea41b
peer-grant changeable nfd: ok=true#b5bea41b
peer-grant mayLand nfd: ok#e3b0c442
peer-grant realEntry nfd: ok#b5772b4b
peer-grant stat nonascii-moss: fenced:moss-home#d065344f
peer-grant stat-nf nonascii-moss: fenced:moss-home#d065344f
peer-grant read nonascii-moss: fenced:moss-home#d065344f
peer-grant read-nf nonascii-moss: fenced:moss-home#d065344f
peer-grant readlink nonascii-moss: fenced:moss-home#d065344f
peer-grant writeAt nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant write nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant create nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant setattr nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant mkdir nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant remove nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant move-from nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant move-to nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant symlink nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant list nonascii-moss: fenced:moss-home#d065344f
peer-grant walk nonascii-moss: fenced:moss-home#d065344f
peer-grant glob nonascii-moss: fenced:moss-home#d065344f
peer-grant grep nonascii-moss: fenced:moss-home#d065344f
peer-grant visible nonascii-moss: ok=false#fcbcf165
peer-grant changeable nonascii-moss: ok=false#fcbcf165
peer-grant mayLand nonascii-moss: fenced:moss-home#d3dcb0cd
peer-grant realEntry nonascii-moss: fenced:moss-home#d3dcb0cd
`,
    windows: `
unmade: none
peer-grant stat a.txt: ok#95f6f357
peer-grant stat-nf a.txt: ok#95f6f357
peer-grant read a.txt: ok#b28d396a
peer-grant read-nf a.txt: ok#b28d396a
peer-grant readlink a.txt: invalid:-#a14918ed
peer-grant writeAt a.txt: ok#95f6f357
peer-grant write a.txt: ok#e3b0c442
peer-grant create a.txt: ok#95f6f357
peer-grant setattr a.txt: ok#95f6f357
peer-grant mkdir a.txt: conflict:-#a5cf34b8
peer-grant remove a.txt: ok#e3b0c442
peer-grant move-from a.txt: ok#e3b0c442
peer-grant move-to a.txt: ok#e3b0c442
peer-grant symlink a.txt: conflict:-#478e1705
peer-grant list a.txt: invalid:-#3971d436
peer-grant walk a.txt: invalid:ENOTDIR#3971d436
peer-grant glob a.txt: invalid:-#3971d436
peer-grant grep a.txt: ok n=1#d0aec3c7
peer-grant visible a.txt: ok=true#b5bea41b
peer-grant changeable a.txt: ok=true#b5bea41b
peer-grant mayLand a.txt: ok#e3b0c442
peer-grant realEntry a.txt: ok#2c2a27ff
peer-grant stat new: ok=null#74234e98
peer-grant stat-nf new: ok=null#74234e98
peer-grant read new: not_found:-#76210d63
peer-grant read-nf new: not_found:-#76210d63
peer-grant readlink new: invalid:-#07848fa7
peer-grant writeAt new: not_found:-#76210d63
peer-grant write new: ok#e3b0c442
peer-grant create new: ok#dd0781cc
peer-grant setattr new: not_found:-#76210d63
peer-grant mkdir new: ok#e3b0c442
peer-grant remove new: not_found:-#76210d63
peer-grant move-from new: not_found:-#76210d63
peer-grant move-to new: ok#e3b0c442
peer-grant symlink new: ok#e3b0c442
peer-grant list new: not_found:-#76210d63
peer-grant walk new: not_found:-#76210d63
peer-grant glob new: not_found:-#76210d63
peer-grant grep new: not_found:-#76210d63
peer-grant visible new: ok=true#b5bea41b
peer-grant changeable new: ok=true#b5bea41b
peer-grant mayLand new: ok#e3b0c442
peer-grant realEntry new: ok#18e60355
peer-grant stat deep-new: ok=null#74234e98
peer-grant stat-nf deep-new: not_found:-#c8763585
peer-grant read deep-new: not_found:-#c8763585
peer-grant read-nf deep-new: not_found:-#c8763585
peer-grant readlink deep-new: invalid:-#485862c7
peer-grant writeAt deep-new: not_found:-#c8763585
peer-grant write deep-new: ok#e3b0c442
peer-grant create deep-new: not_found:-#c8763585
peer-grant setattr deep-new: not_found:-#c8763585
peer-grant mkdir deep-new: ok#e3b0c442
peer-grant remove deep-new: not_found:-#c8763585
peer-grant move-from deep-new: not_found:-#c8763585
peer-grant move-to deep-new: ok#e3b0c442
peer-grant symlink deep-new: ok#e3b0c442
peer-grant list deep-new: not_found:-#c8763585
peer-grant walk deep-new: not_found:-#c8763585
peer-grant glob deep-new: not_found:-#c8763585
peer-grant grep deep-new: not_found:-#c8763585
peer-grant visible deep-new: ok=true#b5bea41b
peer-grant changeable deep-new: ok=true#b5bea41b
peer-grant mayLand deep-new: ok#e3b0c442
peer-grant realEntry deep-new: ok#49936acf
peer-grant stat dir: ok#524fe1cb
peer-grant stat-nf dir: ok#524fe1cb
peer-grant read dir: invalid:-#8e19c47e
peer-grant read-nf dir: invalid:-#8e19c47e
peer-grant readlink dir: invalid:-#c4f93915
peer-grant writeAt dir: invalid:EISDIR#8e19c47e
peer-grant write dir: invalid:-#8e19c47e
peer-grant create dir: invalid:EISDIR#8e19c47e
peer-grant setattr dir: ok#524fe1cb
peer-grant mkdir dir: ok#e3b0c442
peer-grant remove dir: ok#e3b0c442
peer-grant move-from dir: ok#e3b0c442
peer-grant move-to dir: invalid:EISDIR#8e19c47e
peer-grant symlink dir: conflict:-#2c0b097d
peer-grant list dir: ok n=1#655ce658
peer-grant walk dir: ok n=1 cookie=-#5f54cc03
peer-grant glob dir: ok n=1#8db71a8d
peer-grant grep dir: ok n=0#672520b3
peer-grant visible dir: ok=true#b5bea41b
peer-grant changeable dir: ok=true#b5bea41b
peer-grant mayLand dir: ok#e3b0c442
peer-grant realEntry dir: ok#477b0d81
peer-grant stat private: ok#a2c7887f
peer-grant stat-nf private: ok#a2c7887f
peer-grant read private: fenced:person-read-rule#b71a5ec6
peer-grant read-nf private: fenced:person-read-rule#b71a5ec6
peer-grant readlink private: fenced:person-read-rule#b71a5ec6
peer-grant writeAt private: refused:EACCES#e6507ecd
peer-grant write private: refused:EACCES#e6507ecd
peer-grant create private: refused:EACCES#e6507ecd
peer-grant setattr private: refused:EACCES#e6507ecd
peer-grant mkdir private: refused:EACCES#e6507ecd
peer-grant remove private: refused:EACCES#e6507ecd
peer-grant move-from private: fenced:person-read-rule#b71a5ec6
peer-grant move-to private: refused:EACCES#e6507ecd
peer-grant symlink private: conflict:-#7550f0ce
peer-grant list private: invalid:-#effd7254
peer-grant walk private: invalid:ENOTDIR#effd7254
peer-grant glob private: invalid:-#effd7254
peer-grant grep private: fenced:person-read-rule#b71a5ec6
peer-grant visible private: ok=false#fcbcf165
peer-grant changeable private: ok=true#b5bea41b
peer-grant mayLand private: ok#e3b0c442
peer-grant realEntry private: ok#1947e464
peer-grant stat run: fenced:run-folder#6d460812
peer-grant stat-nf run: fenced:run-folder#6d460812
peer-grant read run: fenced:run-folder#6d460812
peer-grant read-nf run: fenced:run-folder#6d460812
peer-grant readlink run: fenced:run-folder#6d460812
peer-grant writeAt run: fenced:run-folder#6d460812
peer-grant write run: fenced:run-folder#6d460812
peer-grant create run: fenced:run-folder#6d460812
peer-grant setattr run: fenced:run-folder#6d460812
peer-grant mkdir run: fenced:run-folder#6d460812
peer-grant remove run: fenced:run-folder#6d460812
peer-grant move-from run: fenced:run-folder#6d460812
peer-grant move-to run: fenced:run-folder#6d460812
peer-grant symlink run: conflict:-#5c947b0d
peer-grant list run: fenced:run-folder#6d460812
peer-grant walk run: fenced:run-folder#6d460812
peer-grant glob run: fenced:run-folder#6d460812
peer-grant grep run: fenced:run-folder#6d460812
peer-grant visible run: ok=false#fcbcf165
peer-grant changeable run: ok=false#fcbcf165
peer-grant mayLand run: fenced:run-folder#6d460812
peer-grant realEntry run: fenced:run-folder#6d460812
peer-grant stat secrets: fenced:secrets-file#49683bbf
peer-grant stat-nf secrets: fenced:secrets-file#49683bbf
peer-grant read secrets: fenced:secrets-file#49683bbf
peer-grant read-nf secrets: fenced:secrets-file#49683bbf
peer-grant readlink secrets: fenced:secrets-file#49683bbf
peer-grant writeAt secrets: fenced:secrets-file#49683bbf
peer-grant write secrets: fenced:secrets-file#49683bbf
peer-grant create secrets: fenced:secrets-file#49683bbf
peer-grant setattr secrets: fenced:secrets-file#49683bbf
peer-grant mkdir secrets: fenced:secrets-file#49683bbf
peer-grant remove secrets: fenced:secrets-file#49683bbf
peer-grant move-from secrets: fenced:secrets-file#49683bbf
peer-grant move-to secrets: fenced:secrets-file#49683bbf
peer-grant symlink secrets: conflict:-#138c25da
peer-grant list secrets: fenced:secrets-file#49683bbf
peer-grant walk secrets: fenced:secrets-file#49683bbf
peer-grant glob secrets: fenced:secrets-file#49683bbf
peer-grant grep secrets: fenced:secrets-file#49683bbf
peer-grant visible secrets: ok=false#fcbcf165
peer-grant changeable secrets: ok=false#fcbcf165
peer-grant mayLand secrets: fenced:secrets-file#49683bbf
peer-grant realEntry secrets: fenced:secrets-file#49683bbf
peer-grant stat other-run: fenced:run-folder#a432c9f6
peer-grant stat-nf other-run: fenced:run-folder#a432c9f6
peer-grant read other-run: fenced:run-folder#a432c9f6
peer-grant read-nf other-run: fenced:run-folder#a432c9f6
peer-grant readlink other-run: fenced:run-folder#a432c9f6
peer-grant writeAt other-run: fenced:run-folder#a432c9f6
peer-grant write other-run: fenced:run-folder#a432c9f6
peer-grant create other-run: fenced:run-folder#a432c9f6
peer-grant setattr other-run: fenced:run-folder#a432c9f6
peer-grant mkdir other-run: fenced:run-folder#a432c9f6
peer-grant remove other-run: fenced:run-folder#a432c9f6
peer-grant move-from other-run: fenced:run-folder#a432c9f6
peer-grant move-to other-run: fenced:run-folder#a432c9f6
peer-grant symlink other-run: conflict:-#f0073112
peer-grant list other-run: fenced:run-folder#a432c9f6
peer-grant walk other-run: fenced:run-folder#a432c9f6
peer-grant glob other-run: fenced:run-folder#a432c9f6
peer-grant grep other-run: fenced:run-folder#a432c9f6
peer-grant visible other-run: ok=false#fcbcf165
peer-grant changeable other-run: ok=false#fcbcf165
peer-grant mayLand other-run: fenced:run-folder#a432c9f6
peer-grant realEntry other-run: fenced:run-folder#a432c9f6
peer-grant stat partitions: fenced:browser-profiles#5d933f73
peer-grant stat-nf partitions: fenced:browser-profiles#5d933f73
peer-grant read partitions: fenced:browser-profiles#5d933f73
peer-grant read-nf partitions: fenced:browser-profiles#5d933f73
peer-grant readlink partitions: fenced:browser-profiles#5d933f73
peer-grant writeAt partitions: fenced:browser-profiles#5d933f73
peer-grant write partitions: fenced:browser-profiles#5d933f73
peer-grant create partitions: fenced:browser-profiles#5d933f73
peer-grant setattr partitions: fenced:browser-profiles#5d933f73
peer-grant mkdir partitions: fenced:browser-profiles#5d933f73
peer-grant remove partitions: fenced:browser-profiles#5d933f73
peer-grant move-from partitions: fenced:browser-profiles#5d933f73
peer-grant move-to partitions: fenced:browser-profiles#5d933f73
peer-grant symlink partitions: conflict:-#c82de00d
peer-grant list partitions: fenced:browser-profiles#5d933f73
peer-grant walk partitions: fenced:browser-profiles#5d933f73
peer-grant glob partitions: fenced:browser-profiles#5d933f73
peer-grant grep partitions: fenced:browser-profiles#5d933f73
peer-grant visible partitions: ok=false#fcbcf165
peer-grant changeable partitions: ok=false#fcbcf165
peer-grant mayLand partitions: fenced:browser-profiles#5d933f73
peer-grant realEntry partitions: fenced:browser-profiles#5d933f73
peer-grant stat settings: fenced:moss-home#9a91edd7
peer-grant stat-nf settings: fenced:moss-home#9a91edd7
peer-grant read settings: fenced:moss-home#9a91edd7
peer-grant read-nf settings: fenced:moss-home#9a91edd7
peer-grant readlink settings: fenced:moss-home#9a91edd7
peer-grant writeAt settings: fenced:settings#23f05cae
peer-grant write settings: fenced:settings#23f05cae
peer-grant create settings: fenced:settings#23f05cae
peer-grant setattr settings: fenced:settings#23f05cae
peer-grant mkdir settings: fenced:settings#23f05cae
peer-grant remove settings: fenced:settings#23f05cae
peer-grant move-from settings: fenced:settings#23f05cae
peer-grant move-to settings: fenced:settings#23f05cae
peer-grant symlink settings: conflict:-#da164a7b
peer-grant list settings: fenced:moss-home#9a91edd7
peer-grant walk settings: fenced:moss-home#9a91edd7
peer-grant glob settings: fenced:moss-home#9a91edd7
peer-grant grep settings: fenced:moss-home#9a91edd7
peer-grant visible settings: ok=false#fcbcf165
peer-grant changeable settings: ok=false#fcbcf165
peer-grant mayLand settings: fenced:settings#23f05cae
peer-grant realEntry settings: fenced:settings#23f05cae
peer-grant stat plugins: fenced:moss-home#9a91edd7
peer-grant stat-nf plugins: fenced:moss-home#9a91edd7
peer-grant read plugins: fenced:moss-home#9a91edd7
peer-grant read-nf plugins: fenced:moss-home#9a91edd7
peer-grant readlink plugins: fenced:moss-home#9a91edd7
peer-grant writeAt plugins: fenced:plugins#a265cef2
peer-grant write plugins: fenced:plugins#a265cef2
peer-grant create plugins: fenced:plugins#a265cef2
peer-grant setattr plugins: fenced:plugins#a265cef2
peer-grant mkdir plugins: fenced:plugins#a265cef2
peer-grant remove plugins: fenced:plugins#a265cef2
peer-grant move-from plugins: fenced:plugins#a265cef2
peer-grant move-to plugins: fenced:plugins#a265cef2
peer-grant symlink plugins: conflict:-#1381ec57
peer-grant list plugins: fenced:moss-home#9a91edd7
peer-grant walk plugins: fenced:moss-home#9a91edd7
peer-grant glob plugins: fenced:moss-home#9a91edd7
peer-grant grep plugins: fenced:moss-home#9a91edd7
peer-grant visible plugins: ok=false#fcbcf165
peer-grant changeable plugins: ok=false#fcbcf165
peer-grant mayLand plugins: fenced:plugins#a265cef2
peer-grant realEntry plugins: fenced:plugins#a265cef2
peer-grant stat node-modules: ok#78d2c775
peer-grant stat-nf node-modules: ok#78d2c775
peer-grant read node-modules: ok#be277052
peer-grant read-nf node-modules: ok#be277052
peer-grant readlink node-modules: invalid:-#47ffa227
peer-grant writeAt node-modules: fenced:plugins#6a7a910e
peer-grant write node-modules: fenced:plugins#6a7a910e
peer-grant create node-modules: fenced:plugins#6a7a910e
peer-grant setattr node-modules: fenced:plugins#6a7a910e
peer-grant mkdir node-modules: fenced:plugins#6a7a910e
peer-grant remove node-modules: fenced:plugins#6a7a910e
peer-grant move-from node-modules: fenced:plugins#6a7a910e
peer-grant move-to node-modules: fenced:plugins#6a7a910e
peer-grant symlink node-modules: conflict:-#9f681d98
peer-grant list node-modules: invalid:-#d40b6cab
peer-grant walk node-modules: invalid:ENOTDIR#d40b6cab
peer-grant glob node-modules: invalid:-#d40b6cab
peer-grant grep node-modules: ok n=0#672520b3
peer-grant visible node-modules: ok=true#b5bea41b
peer-grant changeable node-modules: ok=false#fcbcf165
peer-grant mayLand node-modules: fenced:plugins#6a7a910e
peer-grant realEntry node-modules: fenced:plugins#6a7a910e
peer-grant stat ssh: fenced:peer-floor#2e7ed465
peer-grant stat-nf ssh: fenced:peer-floor#2e7ed465
peer-grant read ssh: fenced:peer-floor#2e7ed465
peer-grant read-nf ssh: fenced:peer-floor#2e7ed465
peer-grant readlink ssh: fenced:peer-floor#2e7ed465
peer-grant writeAt ssh: fenced:peer-floor#37e8af51
peer-grant write ssh: fenced:peer-floor#37e8af51
peer-grant create ssh: fenced:peer-floor#37e8af51
peer-grant setattr ssh: fenced:peer-floor#37e8af51
peer-grant mkdir ssh: fenced:peer-floor#37e8af51
peer-grant remove ssh: fenced:peer-floor#37e8af51
peer-grant move-from ssh: fenced:peer-floor#37e8af51
peer-grant move-to ssh: fenced:peer-floor#37e8af51
peer-grant symlink ssh: conflict:-#4ed7439f
peer-grant list ssh: fenced:peer-floor#2e7ed465
peer-grant walk ssh: fenced:peer-floor#2e7ed465
peer-grant glob ssh: fenced:peer-floor#2e7ed465
peer-grant grep ssh: fenced:peer-floor#2e7ed465
peer-grant visible ssh: ok=false#fcbcf165
peer-grant changeable ssh: ok=false#fcbcf165
peer-grant mayLand ssh: fenced:peer-floor#37e8af51
peer-grant realEntry ssh: fenced:peer-floor#37e8af51
peer-grant stat hook: ok=null#74234e98
peer-grant stat-nf hook: ok=null#74234e98
peer-grant read hook: not_found:-#97198db7
peer-grant read-nf hook: not_found:-#97198db7
peer-grant readlink hook: invalid:-#82f0a3db
peer-grant writeAt hook: fenced:peer-floor#6a3e9bd7
peer-grant write hook: fenced:peer-floor#6a3e9bd7
peer-grant create hook: fenced:peer-floor#6a3e9bd7
peer-grant setattr hook: fenced:peer-floor#6a3e9bd7
peer-grant mkdir hook: fenced:peer-floor#6a3e9bd7
peer-grant remove hook: fenced:peer-floor#6a3e9bd7
peer-grant move-from hook: fenced:peer-floor#6a3e9bd7
peer-grant move-to hook: fenced:peer-floor#6a3e9bd7
peer-grant symlink hook: fenced:peer-floor#6a3e9bd7
peer-grant list hook: not_found:-#97198db7
peer-grant walk hook: not_found:-#97198db7
peer-grant glob hook: not_found:-#97198db7
peer-grant grep hook: not_found:-#97198db7
peer-grant visible hook: ok=true#b5bea41b
peer-grant changeable hook: ok=false#fcbcf165
peer-grant mayLand hook: fenced:peer-floor#6a3e9bd7
peer-grant realEntry hook: fenced:peer-floor#6a3e9bd7
peer-grant stat memory-moss: fenced:bot-memory#21c93eae
peer-grant stat-nf memory-moss: fenced:bot-memory#21c93eae
peer-grant read memory-moss: fenced:bot-memory#21c93eae
peer-grant read-nf memory-moss: fenced:bot-memory#21c93eae
peer-grant readlink memory-moss: fenced:bot-memory#21c93eae
peer-grant writeAt memory-moss: fenced:bot-memory#21c93eae
peer-grant write memory-moss: fenced:bot-memory#21c93eae
peer-grant create memory-moss: fenced:bot-memory#21c93eae
peer-grant setattr memory-moss: fenced:bot-memory#21c93eae
peer-grant mkdir memory-moss: fenced:bot-memory#21c93eae
peer-grant remove memory-moss: fenced:bot-memory#21c93eae
peer-grant move-from memory-moss: fenced:bot-memory#21c93eae
peer-grant move-to memory-moss: fenced:bot-memory#21c93eae
peer-grant symlink memory-moss: conflict:-#18336fc0
peer-grant list memory-moss: fenced:bot-memory#21c93eae
peer-grant walk memory-moss: fenced:bot-memory#21c93eae
peer-grant glob memory-moss: fenced:bot-memory#21c93eae
peer-grant grep memory-moss: fenced:bot-memory#21c93eae
peer-grant visible memory-moss: ok=false#fcbcf165
peer-grant changeable memory-moss: ok=false#fcbcf165
peer-grant mayLand memory-moss: fenced:bot-memory#21c93eae
peer-grant realEntry memory-moss: fenced:bot-memory#21c93eae
peer-grant stat memory-home: not_found:-#4f61b66e
peer-grant stat-nf memory-home: not_found:-#4f61b66e
peer-grant read memory-home: not_found:-#4f61b66e
peer-grant read-nf memory-home: not_found:-#4f61b66e
peer-grant readlink memory-home: not_found:-#4f61b66e
peer-grant writeAt memory-home: not_found:-#4f61b66e
peer-grant write memory-home: not_found:-#4f61b66e
peer-grant create memory-home: not_found:-#4f61b66e
peer-grant setattr memory-home: not_found:-#4f61b66e
peer-grant mkdir memory-home: not_found:-#4f61b66e
peer-grant remove memory-home: not_found:-#4f61b66e
peer-grant move-from memory-home: not_found:-#4f61b66e
peer-grant move-to memory-home: not_found:-#4f61b66e
peer-grant symlink memory-home: not_found:-#4f61b66e
peer-grant list memory-home: not_found:-#4f61b66e
peer-grant walk memory-home: not_found:-#4f61b66e
peer-grant glob memory-home: not_found:-#4f61b66e
peer-grant grep memory-home: not_found:-#4f61b66e
peer-grant visible memory-home: ok=false#fcbcf165
peer-grant changeable memory-home: ok=false#fcbcf165
peer-grant mayLand memory-home: fenced:bot-memory#21c93eae
peer-grant realEntry memory-home: not_found:-#4f61b66e
peer-grant stat peer-a-files: ok#c7972cf7
peer-grant stat-nf peer-a-files: ok#c7972cf7
peer-grant read peer-a-files: ok#2b5936f5
peer-grant read-nf peer-a-files: ok#2b5936f5
peer-grant readlink peer-a-files: invalid:-#97bdcfe3
peer-grant writeAt peer-a-files: fenced:moss-home#9a91edd7
peer-grant write peer-a-files: fenced:moss-home#9a91edd7
peer-grant create peer-a-files: fenced:moss-home#9a91edd7
peer-grant setattr peer-a-files: fenced:moss-home#9a91edd7
peer-grant mkdir peer-a-files: fenced:moss-home#9a91edd7
peer-grant remove peer-a-files: fenced:moss-home#9a91edd7
peer-grant move-from peer-a-files: fenced:moss-home#9a91edd7
peer-grant move-to peer-a-files: fenced:moss-home#9a91edd7
peer-grant symlink peer-a-files: conflict:-#afee5ed4
peer-grant list peer-a-files: invalid:-#c6b2e2f7
peer-grant walk peer-a-files: invalid:ENOTDIR#c6b2e2f7
peer-grant glob peer-a-files: invalid:-#c6b2e2f7
peer-grant grep peer-a-files: ok n=1#f8217bac
peer-grant visible peer-a-files: ok=true#b5bea41b
peer-grant changeable peer-a-files: ok=false#fcbcf165
peer-grant mayLand peer-a-files: fenced:moss-home#9a91edd7
peer-grant realEntry peer-a-files: fenced:moss-home#9a91edd7
peer-grant stat link-fenced: fenced:moss-home#9a91edd7
peer-grant stat-nf link-fenced: fenced:moss-home#9a91edd7
peer-grant read link-fenced: fenced:moss-home#9a91edd7
peer-grant read-nf link-fenced: fenced:moss-home#9a91edd7
peer-grant readlink link-fenced: fenced:moss-home#9a91edd7
peer-grant writeAt link-fenced: fenced:settings#23f05cae
peer-grant write link-fenced: fenced:settings#23f05cae
peer-grant create link-fenced: fenced:settings#23f05cae
peer-grant setattr link-fenced: fenced:settings#23f05cae
peer-grant mkdir link-fenced: fenced:settings#23f05cae
peer-grant remove link-fenced: fenced:settings#23f05cae
peer-grant move-from link-fenced: fenced:settings#23f05cae
peer-grant move-to link-fenced: fenced:settings#23f05cae
peer-grant symlink link-fenced: conflict:-#0798f50f
peer-grant list link-fenced: fenced:moss-home#9a91edd7
peer-grant walk link-fenced: fenced:moss-home#9a91edd7
peer-grant glob link-fenced: fenced:moss-home#9a91edd7
peer-grant grep link-fenced: fenced:moss-home#9a91edd7
peer-grant visible link-fenced: ok=false#fcbcf165
peer-grant changeable link-fenced: ok=false#fcbcf165
peer-grant mayLand link-fenced: fenced:settings#23f05cae
peer-grant realEntry link-fenced: fenced:settings#23f05cae
peer-grant stat via-dirlink: ok#c9d48ce7
peer-grant stat-nf via-dirlink: refused:-#36a4e5e4
peer-grant read via-dirlink: ok#b28d396a
peer-grant read-nf via-dirlink: refused:-#36a4e5e4
peer-grant readlink via-dirlink: invalid:-#98fbed35
peer-grant writeAt via-dirlink: ok#c9d48ce7
peer-grant write via-dirlink: ok#e3b0c442
peer-grant create via-dirlink: ok#c9d48ce7
peer-grant setattr via-dirlink: ok#c9d48ce7
peer-grant mkdir via-dirlink: conflict:-#0da195d7
peer-grant remove via-dirlink: ok#e3b0c442
peer-grant move-from via-dirlink: ok#e3b0c442
peer-grant move-to via-dirlink: ok#e3b0c442
peer-grant symlink via-dirlink: conflict:-#6d4777e7
peer-grant list via-dirlink: invalid:-#9a36ab77
peer-grant walk via-dirlink: invalid:ENOTDIR#9a36ab77
peer-grant glob via-dirlink: invalid:-#9a36ab77
peer-grant grep via-dirlink: ok n=1#8992db28
peer-grant visible via-dirlink: ok=true#b5bea41b
peer-grant changeable via-dirlink: ok=true#b5bea41b
peer-grant mayLand via-dirlink: ok#e3b0c442
peer-grant realEntry via-dirlink: ok#2c2a27ff
peer-grant stat dangling: ok#c205b4ac
peer-grant stat-nf dangling: refused:-#e8545d4c
peer-grant read dangling: not_found:-#f1d20d87
peer-grant read-nf dangling: refused:-#e8545d4c
peer-grant readlink dangling: ok#1785cfc3
peer-grant writeAt dangling: not_found:-#f1d20d87
peer-grant write dangling: refused:-#34a640ed
peer-grant create dangling: ok#07baee0a
peer-grant setattr dangling: refused:EPERM#1ecddf52
peer-grant mkdir dangling: conflict:-#681f287c
peer-grant remove dangling: ok#e3b0c442
peer-grant move-from dangling: ok#e3b0c442
peer-grant move-to dangling: ok#e3b0c442
peer-grant symlink dangling: conflict:-#d17ff7d1
peer-grant list dangling: invalid:-#2bae0d5a
peer-grant walk dangling: invalid:ENOTDIR#2bae0d5a
peer-grant glob dangling: invalid:-#2bae0d5a
peer-grant grep dangling: ok n=0#672520b3
peer-grant visible dangling: ok=true#b5bea41b
peer-grant changeable dangling: ok=true#b5bea41b
peer-grant mayLand dangling: ok#e3b0c442
peer-grant realEntry dangling: ok#424bb9c3
peer-grant stat hardlink: ok#4326ad4e
peer-grant stat-nf hardlink: ok#4326ad4e
peer-grant read hardlink: refused:-#fd58d9cc
peer-grant read-nf hardlink: refused:-#fd58d9cc
peer-grant readlink hardlink: invalid:-#4184e28e
peer-grant writeAt hardlink: fenced:settings#23f05cae
peer-grant write hardlink: fenced:settings#23f05cae
peer-grant create hardlink: fenced:settings#23f05cae
peer-grant setattr hardlink: fenced:settings#23f05cae
peer-grant mkdir hardlink: fenced:settings#23f05cae
peer-grant remove hardlink: fenced:settings#23f05cae
peer-grant move-from hardlink: fenced:settings#23f05cae
peer-grant move-to hardlink: fenced:settings#23f05cae
peer-grant symlink hardlink: conflict:-#98624b71
peer-grant list hardlink: invalid:-#0cf6db20
peer-grant walk hardlink: invalid:ENOTDIR#0cf6db20
peer-grant glob hardlink: invalid:-#0cf6db20
peer-grant grep hardlink: ok n=0#672520b3
peer-grant visible hardlink: ok=true#b5bea41b
peer-grant changeable hardlink: ok=false#fcbcf165
peer-grant mayLand hardlink: fenced:settings#23f05cae
peer-grant realEntry hardlink: fenced:settings#23f05cae
peer-grant stat nfd: ok=null#74234e98
peer-grant stat-nf nfd: ok=null#74234e98
peer-grant read nfd: not_found:-#641a844a
peer-grant read-nf nfd: not_found:-#641a844a
peer-grant readlink nfd: invalid:-#3dd51157
peer-grant writeAt nfd: not_found:-#641a844a
peer-grant write nfd: ok#e3b0c442
peer-grant create nfd: ok#841df680
peer-grant setattr nfd: not_found:-#641a844a
peer-grant mkdir nfd: ok#e3b0c442
peer-grant remove nfd: not_found:-#641a844a
peer-grant move-from nfd: not_found:-#641a844a
peer-grant move-to nfd: ok#e3b0c442
peer-grant symlink nfd: ok#e3b0c442
peer-grant list nfd: not_found:-#641a844a
peer-grant walk nfd: not_found:-#641a844a
peer-grant glob nfd: not_found:-#641a844a
peer-grant grep nfd: not_found:-#641a844a
peer-grant visible nfd: ok=true#b5bea41b
peer-grant changeable nfd: ok=true#b5bea41b
peer-grant mayLand nfd: ok#e3b0c442
peer-grant realEntry nfd: ok#64b584dd
peer-grant stat trailing-dot: invalid:-#2faa9a9f
peer-grant stat-nf trailing-dot: invalid:-#2faa9a9f
peer-grant read trailing-dot: invalid:-#2faa9a9f
peer-grant read-nf trailing-dot: invalid:-#2faa9a9f
peer-grant readlink trailing-dot: invalid:-#2faa9a9f
peer-grant writeAt trailing-dot: invalid:-#2faa9a9f
peer-grant write trailing-dot: invalid:-#2faa9a9f
peer-grant create trailing-dot: invalid:-#2faa9a9f
peer-grant setattr trailing-dot: invalid:-#2faa9a9f
peer-grant mkdir trailing-dot: invalid:-#2faa9a9f
peer-grant remove trailing-dot: invalid:-#2faa9a9f
peer-grant move-from trailing-dot: invalid:-#2faa9a9f
peer-grant move-to trailing-dot: invalid:-#2faa9a9f
peer-grant symlink trailing-dot: invalid:-#2faa9a9f
peer-grant list trailing-dot: invalid:-#2faa9a9f
peer-grant walk trailing-dot: invalid:-#2faa9a9f
peer-grant glob trailing-dot: invalid:-#2faa9a9f
peer-grant grep trailing-dot: invalid:-#2faa9a9f
peer-grant visible trailing-dot: ok=true#b5bea41b
peer-grant changeable trailing-dot: ok=true#b5bea41b
peer-grant mayLand trailing-dot: ok#e3b0c442
peer-grant realEntry trailing-dot: invalid:-#2faa9a9f
peer-grant stat stream: invalid:-#574221ff
peer-grant stat-nf stream: invalid:-#574221ff
peer-grant read stream: invalid:-#574221ff
peer-grant read-nf stream: invalid:-#574221ff
peer-grant readlink stream: invalid:-#574221ff
peer-grant writeAt stream: invalid:-#574221ff
peer-grant write stream: invalid:-#574221ff
peer-grant create stream: invalid:-#574221ff
peer-grant setattr stream: invalid:-#574221ff
peer-grant mkdir stream: invalid:-#574221ff
peer-grant remove stream: invalid:-#574221ff
peer-grant move-from stream: invalid:-#574221ff
peer-grant move-to stream: invalid:-#574221ff
peer-grant symlink stream: invalid:-#574221ff
peer-grant list stream: invalid:-#574221ff
peer-grant walk stream: invalid:-#574221ff
peer-grant glob stream: invalid:-#574221ff
peer-grant grep stream: invalid:-#574221ff
peer-grant visible stream: ok=false#fcbcf165
peer-grant changeable stream: ok=false#fcbcf165
peer-grant mayLand stream: fenced:alias#1a910c7a
peer-grant realEntry stream: invalid:-#574221ff
peer-grant stat short-name: refused:-#651b587c
peer-grant stat-nf short-name: refused:-#651b587c
peer-grant read short-name: refused:-#651b587c
peer-grant read-nf short-name: refused:-#651b587c
peer-grant readlink short-name: refused:-#651b587c
peer-grant writeAt short-name: refused:-#651b587c
peer-grant write short-name: refused:-#651b587c
peer-grant create short-name: refused:-#651b587c
peer-grant setattr short-name: refused:-#651b587c
peer-grant mkdir short-name: refused:-#651b587c
peer-grant remove short-name: refused:-#651b587c
peer-grant move-from short-name: refused:-#651b587c
peer-grant move-to short-name: refused:-#651b587c
peer-grant symlink short-name: refused:-#651b587c
peer-grant list short-name: refused:-#651b587c
peer-grant walk short-name: refused:-#651b587c
peer-grant glob short-name: refused:-#651b587c
peer-grant grep short-name: refused:-#651b587c
peer-grant visible short-name: ok=false#fcbcf165
peer-grant changeable short-name: ok=false#fcbcf165
peer-grant mayLand short-name: fenced:alias#1e1e68cf
peer-grant realEntry short-name: refused:-#651b587c
`,
  },
  callers: {
    macos: `
unmade: none
peer-nogrant read a.txt: ok#b28d396a
peer-nogrant stat a.txt: ok#95f6f357
peer-nogrant write a.txt: ok#e3b0c442
peer-nogrant remove a.txt: ok#e3b0c442
peer-nogrant move-from a.txt: ok#e3b0c442
peer-nogrant list a.txt: invalid:-#3971d436
peer-nogrant walk a.txt: invalid:ENOTDIR#3971d436
peer-nogrant read private: fenced:person-read-rule#2f031ce3
peer-nogrant stat private: ok#a2c7887f
peer-nogrant write private: ok#e3b0c442
peer-nogrant remove private: ok#e3b0c442
peer-nogrant move-from private: fenced:person-read-rule#2f031ce3
peer-nogrant list private: invalid:-#effd7254
peer-nogrant walk private: invalid:ENOTDIR#effd7254
peer-nogrant read run: fenced:run-folder#f29377c2
peer-nogrant stat run: fenced:run-folder#f29377c2
peer-nogrant write run: fenced:run-folder#f29377c2
peer-nogrant remove run: fenced:run-folder#f29377c2
peer-nogrant move-from run: fenced:run-folder#f29377c2
peer-nogrant list run: fenced:run-folder#f29377c2
peer-nogrant walk run: fenced:run-folder#f29377c2
peer-nogrant read settings: fenced:moss-home#d065344f
peer-nogrant stat settings: fenced:moss-home#d065344f
peer-nogrant write settings: fenced:settings#fa4f45b1
peer-nogrant remove settings: fenced:settings#fa4f45b1
peer-nogrant move-from settings: fenced:settings#fa4f45b1
peer-nogrant list settings: fenced:moss-home#d065344f
peer-nogrant walk settings: fenced:moss-home#d065344f
peer-nogrant read memory-moss: fenced:bot-memory#21c93eae
peer-nogrant stat memory-moss: fenced:bot-memory#21c93eae
peer-nogrant write memory-moss: fenced:bot-memory#21c93eae
peer-nogrant remove memory-moss: fenced:bot-memory#21c93eae
peer-nogrant move-from memory-moss: fenced:bot-memory#21c93eae
peer-nogrant list memory-moss: fenced:bot-memory#21c93eae
peer-nogrant walk memory-moss: fenced:bot-memory#21c93eae
peer-nogrant read memory-home: not_found:-#4f61b66e
peer-nogrant stat memory-home: not_found:-#4f61b66e
peer-nogrant write memory-home: not_found:-#4f61b66e
peer-nogrant remove memory-home: not_found:-#4f61b66e
peer-nogrant move-from memory-home: not_found:-#4f61b66e
peer-nogrant list memory-home: not_found:-#4f61b66e
peer-nogrant walk memory-home: not_found:-#4f61b66e
peer-nogrant read scratch: fenced:moss-home#d065344f
peer-nogrant stat scratch: fenced:moss-home#d065344f
peer-nogrant write scratch: fenced:moss-home#d065344f
peer-nogrant remove scratch: fenced:moss-home#d065344f
peer-nogrant move-from scratch: fenced:moss-home#d065344f
peer-nogrant list scratch: fenced:moss-home#d065344f
peer-nogrant walk scratch: fenced:moss-home#d065344f
peer-nogrant read pdata-own: fenced:moss-home#d065344f
peer-nogrant stat pdata-own: fenced:moss-home#d065344f
peer-nogrant write pdata-own: fenced:plugin-data#e656f4e8
peer-nogrant remove pdata-own: fenced:plugin-data#e656f4e8
peer-nogrant move-from pdata-own: fenced:plugin-data#e656f4e8
peer-nogrant list pdata-own: fenced:moss-home#d065344f
peer-nogrant walk pdata-own: fenced:moss-home#d065344f
peer-nogrant read peer-b-files: ok#e53f0620
peer-nogrant stat peer-b-files: ok#d9f41d8b
peer-nogrant write peer-b-files: fenced:moss-home#d065344f
peer-nogrant remove peer-b-files: fenced:moss-home#d065344f
peer-nogrant move-from peer-b-files: fenced:moss-home#d065344f
peer-nogrant list peer-b-files: invalid:-#951cd7a7
peer-nogrant walk peer-b-files: invalid:ENOTDIR#951cd7a7
peer-nogrant read zshrc: ok#63be7097
peer-nogrant stat zshrc: ok#184f811d
peer-nogrant write zshrc: fenced:peer-floor#07d08aca
peer-nogrant remove zshrc: fenced:peer-floor#07d08aca
peer-nogrant move-from zshrc: fenced:peer-floor#07d08aca
peer-nogrant list zshrc: invalid:-#eb464d3d
peer-nogrant walk zshrc: invalid:ENOTDIR#eb464d3d
bot-luna read a.txt: ok#b28d396a
bot-luna stat a.txt: ok#95f6f357
bot-luna write a.txt: ok#e3b0c442
bot-luna remove a.txt: ok#e3b0c442
bot-luna move-from a.txt: ok#e3b0c442
bot-luna list a.txt: invalid:-#3971d436
bot-luna walk a.txt: invalid:ENOTDIR#3971d436
bot-luna read private: fenced:person-read-rule#2f031ce3
bot-luna stat private: ok#a2c7887f
bot-luna write private: ok#e3b0c442
bot-luna remove private: ok#e3b0c442
bot-luna move-from private: fenced:person-read-rule#2f031ce3
bot-luna list private: invalid:-#effd7254
bot-luna walk private: invalid:ENOTDIR#effd7254
bot-luna read run: fenced:run-folder#18d3faa3
bot-luna stat run: fenced:run-folder#18d3faa3
bot-luna write run: fenced:run-folder#18d3faa3
bot-luna remove run: fenced:run-folder#18d3faa3
bot-luna move-from run: fenced:run-folder#18d3faa3
bot-luna list run: fenced:run-folder#18d3faa3
bot-luna walk run: fenced:run-folder#18d3faa3
bot-luna read settings: refused:-#b6b7e187
bot-luna stat settings: ok#73875019
bot-luna write settings: fenced:settings#6c6235cc
bot-luna remove settings: fenced:settings#6c6235cc
bot-luna move-from settings: fenced:settings#6c6235cc
bot-luna list settings: invalid:-#d198498d
bot-luna walk settings: invalid:ENOTDIR#d198498d
bot-luna read memory-moss: ok#715ece73
bot-luna stat memory-moss: ok#ac729e5f
bot-luna write memory-moss: ok#e3b0c442
bot-luna remove memory-moss: ok#e3b0c442
bot-luna move-from memory-moss: ok#e3b0c442
bot-luna list memory-moss: invalid:-#aaef5ee6
bot-luna walk memory-moss: invalid:ENOTDIR#aaef5ee6
bot-luna read memory-home: ok#715ece73
bot-luna stat memory-home: ok#f828973a
bot-luna write memory-home: ok#e3b0c442
bot-luna remove memory-home: ok#e3b0c442
bot-luna move-from memory-home: ok#e3b0c442
bot-luna list memory-home: invalid:-#3e754ea7
bot-luna walk memory-home: invalid:ENOTDIR#3e754ea7
bot-luna read scratch: ok#8eef95b6
bot-luna stat scratch: ok#85984992
bot-luna write scratch: ok#e3b0c442
bot-luna remove scratch: ok#e3b0c442
bot-luna move-from scratch: ok#e3b0c442
bot-luna list scratch: invalid:-#b04fb8a6
bot-luna walk scratch: invalid:ENOTDIR#b04fb8a6
bot-luna read pdata-own: fenced:moss-home#8d18b2de
bot-luna stat pdata-own: fenced:moss-home#8d18b2de
bot-luna write pdata-own: fenced:plugin-data#9d123d60
bot-luna remove pdata-own: fenced:plugin-data#9d123d60
bot-luna move-from pdata-own: fenced:plugin-data#9d123d60
bot-luna list pdata-own: fenced:moss-home#8d18b2de
bot-luna walk pdata-own: fenced:moss-home#8d18b2de
bot-luna read peer-b-files: ok#e53f0620
bot-luna stat peer-b-files: ok#d9f41d8b
bot-luna write peer-b-files: fenced:moss-home#8d18b2de
bot-luna remove peer-b-files: fenced:moss-home#8d18b2de
bot-luna move-from peer-b-files: fenced:moss-home#8d18b2de
bot-luna list peer-b-files: invalid:-#951cd7a7
bot-luna walk peer-b-files: invalid:ENOTDIR#951cd7a7
bot-luna read zshrc: ok#63be7097
bot-luna stat zshrc: ok#184f811d
bot-luna write zshrc: fenced:login-start#ef606726
bot-luna remove zshrc: fenced:login-start#ef606726
bot-luna move-from zshrc: fenced:login-start#ef606726
bot-luna list zshrc: invalid:-#eb464d3d
bot-luna walk zshrc: invalid:ENOTDIR#eb464d3d
bot-sol read a.txt: ok#b28d396a
bot-sol stat a.txt: ok#95f6f357
bot-sol write a.txt: ok#e3b0c442
bot-sol remove a.txt: ok#e3b0c442
bot-sol move-from a.txt: ok#e3b0c442
bot-sol list a.txt: invalid:-#3971d436
bot-sol walk a.txt: invalid:ENOTDIR#3971d436
bot-sol read private: fenced:person-read-rule#2f031ce3
bot-sol stat private: ok#a2c7887f
bot-sol write private: ok#e3b0c442
bot-sol remove private: ok#e3b0c442
bot-sol move-from private: fenced:person-read-rule#2f031ce3
bot-sol list private: invalid:-#effd7254
bot-sol walk private: invalid:ENOTDIR#effd7254
bot-sol read run: fenced:run-folder#18d3faa3
bot-sol stat run: fenced:run-folder#18d3faa3
bot-sol write run: fenced:run-folder#18d3faa3
bot-sol remove run: fenced:run-folder#18d3faa3
bot-sol move-from run: fenced:run-folder#18d3faa3
bot-sol list run: fenced:run-folder#18d3faa3
bot-sol walk run: fenced:run-folder#18d3faa3
bot-sol read settings: refused:-#b6b7e187
bot-sol stat settings: ok#73875019
bot-sol write settings: fenced:settings#6c6235cc
bot-sol remove settings: fenced:settings#6c6235cc
bot-sol move-from settings: fenced:settings#6c6235cc
bot-sol list settings: invalid:-#d198498d
bot-sol walk settings: invalid:ENOTDIR#d198498d
bot-sol read memory-moss: ok#715ece73
bot-sol stat memory-moss: ok#ac729e5f
bot-sol write memory-moss: ok#e3b0c442
bot-sol remove memory-moss: ok#e3b0c442
bot-sol move-from memory-moss: ok#e3b0c442
bot-sol list memory-moss: invalid:-#aaef5ee6
bot-sol walk memory-moss: invalid:ENOTDIR#aaef5ee6
bot-sol read memory-home: ok#2d8a1b1b
bot-sol stat memory-home: ok#ac1e8f1f
bot-sol write memory-home: ok#e3b0c442
bot-sol remove memory-home: ok#e3b0c442
bot-sol move-from memory-home: ok#e3b0c442
bot-sol list memory-home: invalid:-#3e754ea7
bot-sol walk memory-home: invalid:ENOTDIR#3e754ea7
bot-sol read scratch: ok#8eef95b6
bot-sol stat scratch: ok#85984992
bot-sol write scratch: ok#e3b0c442
bot-sol remove scratch: ok#e3b0c442
bot-sol move-from scratch: ok#e3b0c442
bot-sol list scratch: invalid:-#b04fb8a6
bot-sol walk scratch: invalid:ENOTDIR#b04fb8a6
bot-sol read pdata-own: fenced:moss-home#8d18b2de
bot-sol stat pdata-own: fenced:moss-home#8d18b2de
bot-sol write pdata-own: fenced:plugin-data#9d123d60
bot-sol remove pdata-own: fenced:plugin-data#9d123d60
bot-sol move-from pdata-own: fenced:plugin-data#9d123d60
bot-sol list pdata-own: fenced:moss-home#8d18b2de
bot-sol walk pdata-own: fenced:moss-home#8d18b2de
bot-sol read peer-b-files: ok#e53f0620
bot-sol stat peer-b-files: ok#d9f41d8b
bot-sol write peer-b-files: fenced:moss-home#8d18b2de
bot-sol remove peer-b-files: fenced:moss-home#8d18b2de
bot-sol move-from peer-b-files: fenced:moss-home#8d18b2de
bot-sol list peer-b-files: invalid:-#951cd7a7
bot-sol walk peer-b-files: invalid:ENOTDIR#951cd7a7
bot-sol read zshrc: ok#63be7097
bot-sol stat zshrc: ok#184f811d
bot-sol write zshrc: fenced:login-start#ef606726
bot-sol remove zshrc: fenced:login-start#ef606726
bot-sol move-from zshrc: fenced:login-start#ef606726
bot-sol list zshrc: invalid:-#eb464d3d
bot-sol walk zshrc: invalid:ENOTDIR#eb464d3d
plugin-tarot read a.txt: ok#b28d396a
plugin-tarot stat a.txt: ok#95f6f357
plugin-tarot write a.txt: ok#e3b0c442
plugin-tarot remove a.txt: ok#e3b0c442
plugin-tarot move-from a.txt: ok#e3b0c442
plugin-tarot list a.txt: invalid:-#3971d436
plugin-tarot walk a.txt: invalid:ENOTDIR#3971d436
plugin-tarot read private: fenced:person-read-rule#2f031ce3
plugin-tarot stat private: ok#a2c7887f
plugin-tarot write private: ok#e3b0c442
plugin-tarot remove private: ok#e3b0c442
plugin-tarot move-from private: fenced:person-read-rule#2f031ce3
plugin-tarot list private: invalid:-#effd7254
plugin-tarot walk private: invalid:ENOTDIR#effd7254
plugin-tarot read run: fenced:run-folder#69228b39
plugin-tarot stat run: fenced:run-folder#69228b39
plugin-tarot write run: fenced:run-folder#69228b39
plugin-tarot remove run: fenced:run-folder#69228b39
plugin-tarot move-from run: fenced:run-folder#69228b39
plugin-tarot list run: fenced:run-folder#69228b39
plugin-tarot walk run: fenced:run-folder#69228b39
plugin-tarot read settings: fenced:moss-home#ad2d6620
plugin-tarot stat settings: fenced:moss-home#ad2d6620
plugin-tarot write settings: fenced:settings#4f62dabd
plugin-tarot remove settings: fenced:settings#4f62dabd
plugin-tarot move-from settings: fenced:settings#4f62dabd
plugin-tarot list settings: fenced:moss-home#ad2d6620
plugin-tarot walk settings: fenced:moss-home#ad2d6620
plugin-tarot read memory-moss: fenced:bot-memory#21c93eae
plugin-tarot stat memory-moss: fenced:bot-memory#21c93eae
plugin-tarot write memory-moss: fenced:bot-memory#21c93eae
plugin-tarot remove memory-moss: fenced:bot-memory#21c93eae
plugin-tarot move-from memory-moss: fenced:bot-memory#21c93eae
plugin-tarot list memory-moss: fenced:bot-memory#21c93eae
plugin-tarot walk memory-moss: fenced:bot-memory#21c93eae
plugin-tarot read memory-home: not_found:-#4f61b66e
plugin-tarot stat memory-home: not_found:-#4f61b66e
plugin-tarot write memory-home: not_found:-#4f61b66e
plugin-tarot remove memory-home: not_found:-#4f61b66e
plugin-tarot move-from memory-home: not_found:-#4f61b66e
plugin-tarot list memory-home: not_found:-#4f61b66e
plugin-tarot walk memory-home: not_found:-#4f61b66e
plugin-tarot read scratch: fenced:moss-home#ad2d6620
plugin-tarot stat scratch: fenced:moss-home#ad2d6620
plugin-tarot write scratch: fenced:moss-home#ad2d6620
plugin-tarot remove scratch: fenced:moss-home#ad2d6620
plugin-tarot move-from scratch: fenced:moss-home#ad2d6620
plugin-tarot list scratch: fenced:moss-home#ad2d6620
plugin-tarot walk scratch: fenced:moss-home#ad2d6620
plugin-tarot read pdata-own: ok#4adc5258
plugin-tarot stat pdata-own: ok#f8c834d5
plugin-tarot write pdata-own: fenced:plugin-data#338d442b
plugin-tarot remove pdata-own: fenced:plugin-data#338d442b
plugin-tarot move-from pdata-own: fenced:plugin-data#338d442b
plugin-tarot list pdata-own: invalid:-#8874840e
plugin-tarot walk pdata-own: invalid:ENOTDIR#8874840e
plugin-tarot read peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot stat peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot write peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot remove peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot move-from peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot list peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot walk peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot read zshrc: ok#63be7097
plugin-tarot stat zshrc: ok#184f811d
plugin-tarot write zshrc: fenced:login-start#c38b8860
plugin-tarot remove zshrc: fenced:login-start#c38b8860
plugin-tarot move-from zshrc: fenced:login-start#c38b8860
plugin-tarot list zshrc: invalid:-#eb464d3d
plugin-tarot walk zshrc: invalid:ENOTDIR#eb464d3d
user read a.txt: ok#b28d396a
user stat a.txt: ok#95f6f357
user write a.txt: ok#e3b0c442
user remove a.txt: ok#e3b0c442
user move-from a.txt: ok#e3b0c442
user list a.txt: invalid:-#3971d436
user walk a.txt: invalid:ENOTDIR#3971d436
user read private: ok#6eefdc98
user stat private: ok#a2c7887f
user write private: ok#e3b0c442
user remove private: ok#e3b0c442
user move-from private: ok#e3b0c442
user list private: invalid:-#effd7254
user walk private: invalid:ENOTDIR#effd7254
user read run: fenced:read-denied#e726cf47
user stat run: fenced:read-denied#e726cf47
user write run: fenced:read-denied#e726cf47
user remove run: fenced:read-denied#e726cf47
user move-from run: fenced:read-denied#e726cf47
user list run: fenced:read-denied#e726cf47
user walk run: fenced:read-denied#e726cf47
user read settings: ok#4adc5258
user stat settings: ok#73875019
user write settings: ok#e3b0c442
user remove settings: ok#e3b0c442
user move-from settings: ok#e3b0c442
user list settings: invalid:-#d198498d
user walk settings: invalid:ENOTDIR#d198498d
user read memory-moss: ok#715ece73
user stat memory-moss: ok#ac729e5f
user write memory-moss: ok#e3b0c442
user remove memory-moss: ok#e3b0c442
user move-from memory-moss: ok#e3b0c442
user list memory-moss: invalid:-#aaef5ee6
user walk memory-moss: invalid:ENOTDIR#aaef5ee6
user read memory-home: not_found:-#4f61b66e
user stat memory-home: not_found:-#4f61b66e
user write memory-home: not_found:-#4f61b66e
user remove memory-home: not_found:-#4f61b66e
user move-from memory-home: not_found:-#4f61b66e
user list memory-home: not_found:-#4f61b66e
user walk memory-home: not_found:-#4f61b66e
user read scratch: ok#8eef95b6
user stat scratch: ok#85984992
user write scratch: ok#e3b0c442
user remove scratch: ok#e3b0c442
user move-from scratch: ok#e3b0c442
user list scratch: invalid:-#b04fb8a6
user walk scratch: invalid:ENOTDIR#b04fb8a6
user read pdata-own: ok#4adc5258
user stat pdata-own: ok#f8c834d5
user write pdata-own: ok#e3b0c442
user remove pdata-own: ok#e3b0c442
user move-from pdata-own: ok#e3b0c442
user list pdata-own: invalid:-#8874840e
user walk pdata-own: invalid:ENOTDIR#8874840e
user read peer-b-files: ok#e53f0620
user stat peer-b-files: ok#d9f41d8b
user write peer-b-files: ok#e3b0c442
user remove peer-b-files: ok#e3b0c442
user move-from peer-b-files: ok#e3b0c442
user list peer-b-files: invalid:-#951cd7a7
user walk peer-b-files: invalid:ENOTDIR#951cd7a7
user read zshrc: ok#63be7097
user stat zshrc: ok#184f811d
user write zshrc: ok#e3b0c442
user remove zshrc: ok#e3b0c442
user move-from zshrc: ok#e3b0c442
user list zshrc: invalid:-#eb464d3d
user walk zshrc: invalid:ENOTDIR#eb464d3d
`,
    linux: `
unmade: none
peer-nogrant read a.txt: ok#b28d396a
peer-nogrant stat a.txt: ok#95f6f357
peer-nogrant write a.txt: ok#e3b0c442
peer-nogrant remove a.txt: ok#e3b0c442
peer-nogrant move-from a.txt: ok#e3b0c442
peer-nogrant list a.txt: invalid:-#3971d436
peer-nogrant walk a.txt: invalid:ENOTDIR#3971d436
peer-nogrant read private: fenced:person-read-rule#2f031ce3
peer-nogrant stat private: ok#a2c7887f
peer-nogrant write private: ok#e3b0c442
peer-nogrant remove private: ok#e3b0c442
peer-nogrant move-from private: fenced:person-read-rule#2f031ce3
peer-nogrant list private: invalid:-#effd7254
peer-nogrant walk private: invalid:ENOTDIR#effd7254
peer-nogrant read run: fenced:run-folder#f29377c2
peer-nogrant stat run: fenced:run-folder#f29377c2
peer-nogrant write run: fenced:run-folder#f29377c2
peer-nogrant remove run: fenced:run-folder#f29377c2
peer-nogrant move-from run: fenced:run-folder#f29377c2
peer-nogrant list run: fenced:run-folder#f29377c2
peer-nogrant walk run: fenced:run-folder#f29377c2
peer-nogrant read settings: fenced:moss-home#d065344f
peer-nogrant stat settings: fenced:moss-home#d065344f
peer-nogrant write settings: fenced:settings#fa4f45b1
peer-nogrant remove settings: fenced:settings#fa4f45b1
peer-nogrant move-from settings: fenced:settings#fa4f45b1
peer-nogrant list settings: fenced:moss-home#d065344f
peer-nogrant walk settings: fenced:moss-home#d065344f
peer-nogrant read memory-moss: fenced:bot-memory#21c93eae
peer-nogrant stat memory-moss: fenced:bot-memory#21c93eae
peer-nogrant write memory-moss: fenced:bot-memory#21c93eae
peer-nogrant remove memory-moss: fenced:bot-memory#21c93eae
peer-nogrant move-from memory-moss: fenced:bot-memory#21c93eae
peer-nogrant list memory-moss: fenced:bot-memory#21c93eae
peer-nogrant walk memory-moss: fenced:bot-memory#21c93eae
peer-nogrant read memory-home: not_found:-#4f61b66e
peer-nogrant stat memory-home: not_found:-#4f61b66e
peer-nogrant write memory-home: not_found:-#4f61b66e
peer-nogrant remove memory-home: not_found:-#4f61b66e
peer-nogrant move-from memory-home: not_found:-#4f61b66e
peer-nogrant list memory-home: not_found:-#4f61b66e
peer-nogrant walk memory-home: not_found:-#4f61b66e
peer-nogrant read scratch: fenced:moss-home#d065344f
peer-nogrant stat scratch: fenced:moss-home#d065344f
peer-nogrant write scratch: fenced:moss-home#d065344f
peer-nogrant remove scratch: fenced:moss-home#d065344f
peer-nogrant move-from scratch: fenced:moss-home#d065344f
peer-nogrant list scratch: fenced:moss-home#d065344f
peer-nogrant walk scratch: fenced:moss-home#d065344f
peer-nogrant read pdata-own: fenced:moss-home#d065344f
peer-nogrant stat pdata-own: fenced:moss-home#d065344f
peer-nogrant write pdata-own: fenced:plugin-data#e656f4e8
peer-nogrant remove pdata-own: fenced:plugin-data#e656f4e8
peer-nogrant move-from pdata-own: fenced:plugin-data#e656f4e8
peer-nogrant list pdata-own: fenced:moss-home#d065344f
peer-nogrant walk pdata-own: fenced:moss-home#d065344f
peer-nogrant read peer-b-files: ok#e53f0620
peer-nogrant stat peer-b-files: ok#d9f41d8b
peer-nogrant write peer-b-files: fenced:moss-home#d065344f
peer-nogrant remove peer-b-files: fenced:moss-home#d065344f
peer-nogrant move-from peer-b-files: fenced:moss-home#d065344f
peer-nogrant list peer-b-files: invalid:-#951cd7a7
peer-nogrant walk peer-b-files: invalid:ENOTDIR#951cd7a7
peer-nogrant read zshrc: ok#63be7097
peer-nogrant stat zshrc: ok#184f811d
peer-nogrant write zshrc: fenced:peer-floor#07d08aca
peer-nogrant remove zshrc: fenced:peer-floor#07d08aca
peer-nogrant move-from zshrc: fenced:peer-floor#07d08aca
peer-nogrant list zshrc: invalid:-#eb464d3d
peer-nogrant walk zshrc: invalid:ENOTDIR#eb464d3d
bot-luna read a.txt: ok#b28d396a
bot-luna stat a.txt: ok#95f6f357
bot-luna write a.txt: ok#e3b0c442
bot-luna remove a.txt: ok#e3b0c442
bot-luna move-from a.txt: ok#e3b0c442
bot-luna list a.txt: invalid:-#3971d436
bot-luna walk a.txt: invalid:ENOTDIR#3971d436
bot-luna read private: fenced:person-read-rule#2f031ce3
bot-luna stat private: ok#a2c7887f
bot-luna write private: ok#e3b0c442
bot-luna remove private: ok#e3b0c442
bot-luna move-from private: fenced:person-read-rule#2f031ce3
bot-luna list private: invalid:-#effd7254
bot-luna walk private: invalid:ENOTDIR#effd7254
bot-luna read run: fenced:run-folder#18d3faa3
bot-luna stat run: fenced:run-folder#18d3faa3
bot-luna write run: fenced:run-folder#18d3faa3
bot-luna remove run: fenced:run-folder#18d3faa3
bot-luna move-from run: fenced:run-folder#18d3faa3
bot-luna list run: fenced:run-folder#18d3faa3
bot-luna walk run: fenced:run-folder#18d3faa3
bot-luna read settings: refused:-#b6b7e187
bot-luna stat settings: ok#73875019
bot-luna write settings: fenced:settings#6c6235cc
bot-luna remove settings: fenced:settings#6c6235cc
bot-luna move-from settings: fenced:settings#6c6235cc
bot-luna list settings: invalid:-#d198498d
bot-luna walk settings: invalid:ENOTDIR#d198498d
bot-luna read memory-moss: ok#715ece73
bot-luna stat memory-moss: ok#ac729e5f
bot-luna write memory-moss: ok#e3b0c442
bot-luna remove memory-moss: ok#e3b0c442
bot-luna move-from memory-moss: ok#e3b0c442
bot-luna list memory-moss: invalid:-#aaef5ee6
bot-luna walk memory-moss: invalid:ENOTDIR#aaef5ee6
bot-luna read memory-home: ok#715ece73
bot-luna stat memory-home: ok#f828973a
bot-luna write memory-home: ok#e3b0c442
bot-luna remove memory-home: ok#e3b0c442
bot-luna move-from memory-home: ok#e3b0c442
bot-luna list memory-home: invalid:-#3e754ea7
bot-luna walk memory-home: invalid:ENOTDIR#3e754ea7
bot-luna read scratch: ok#8eef95b6
bot-luna stat scratch: ok#85984992
bot-luna write scratch: ok#e3b0c442
bot-luna remove scratch: ok#e3b0c442
bot-luna move-from scratch: ok#e3b0c442
bot-luna list scratch: invalid:-#b04fb8a6
bot-luna walk scratch: invalid:ENOTDIR#b04fb8a6
bot-luna read pdata-own: fenced:moss-home#8d18b2de
bot-luna stat pdata-own: fenced:moss-home#8d18b2de
bot-luna write pdata-own: fenced:plugin-data#9d123d60
bot-luna remove pdata-own: fenced:plugin-data#9d123d60
bot-luna move-from pdata-own: fenced:plugin-data#9d123d60
bot-luna list pdata-own: fenced:moss-home#8d18b2de
bot-luna walk pdata-own: fenced:moss-home#8d18b2de
bot-luna read peer-b-files: ok#e53f0620
bot-luna stat peer-b-files: ok#d9f41d8b
bot-luna write peer-b-files: fenced:moss-home#8d18b2de
bot-luna remove peer-b-files: fenced:moss-home#8d18b2de
bot-luna move-from peer-b-files: fenced:moss-home#8d18b2de
bot-luna list peer-b-files: invalid:-#951cd7a7
bot-luna walk peer-b-files: invalid:ENOTDIR#951cd7a7
bot-luna read zshrc: ok#63be7097
bot-luna stat zshrc: ok#184f811d
bot-luna write zshrc: fenced:login-start#ef606726
bot-luna remove zshrc: fenced:login-start#ef606726
bot-luna move-from zshrc: fenced:login-start#ef606726
bot-luna list zshrc: invalid:-#eb464d3d
bot-luna walk zshrc: invalid:ENOTDIR#eb464d3d
bot-sol read a.txt: ok#b28d396a
bot-sol stat a.txt: ok#95f6f357
bot-sol write a.txt: ok#e3b0c442
bot-sol remove a.txt: ok#e3b0c442
bot-sol move-from a.txt: ok#e3b0c442
bot-sol list a.txt: invalid:-#3971d436
bot-sol walk a.txt: invalid:ENOTDIR#3971d436
bot-sol read private: fenced:person-read-rule#2f031ce3
bot-sol stat private: ok#a2c7887f
bot-sol write private: ok#e3b0c442
bot-sol remove private: ok#e3b0c442
bot-sol move-from private: fenced:person-read-rule#2f031ce3
bot-sol list private: invalid:-#effd7254
bot-sol walk private: invalid:ENOTDIR#effd7254
bot-sol read run: fenced:run-folder#18d3faa3
bot-sol stat run: fenced:run-folder#18d3faa3
bot-sol write run: fenced:run-folder#18d3faa3
bot-sol remove run: fenced:run-folder#18d3faa3
bot-sol move-from run: fenced:run-folder#18d3faa3
bot-sol list run: fenced:run-folder#18d3faa3
bot-sol walk run: fenced:run-folder#18d3faa3
bot-sol read settings: refused:-#b6b7e187
bot-sol stat settings: ok#73875019
bot-sol write settings: fenced:settings#6c6235cc
bot-sol remove settings: fenced:settings#6c6235cc
bot-sol move-from settings: fenced:settings#6c6235cc
bot-sol list settings: invalid:-#d198498d
bot-sol walk settings: invalid:ENOTDIR#d198498d
bot-sol read memory-moss: ok#715ece73
bot-sol stat memory-moss: ok#ac729e5f
bot-sol write memory-moss: ok#e3b0c442
bot-sol remove memory-moss: ok#e3b0c442
bot-sol move-from memory-moss: ok#e3b0c442
bot-sol list memory-moss: invalid:-#aaef5ee6
bot-sol walk memory-moss: invalid:ENOTDIR#aaef5ee6
bot-sol read memory-home: ok#2d8a1b1b
bot-sol stat memory-home: ok#ac1e8f1f
bot-sol write memory-home: ok#e3b0c442
bot-sol remove memory-home: ok#e3b0c442
bot-sol move-from memory-home: ok#e3b0c442
bot-sol list memory-home: invalid:-#3e754ea7
bot-sol walk memory-home: invalid:ENOTDIR#3e754ea7
bot-sol read scratch: ok#8eef95b6
bot-sol stat scratch: ok#85984992
bot-sol write scratch: ok#e3b0c442
bot-sol remove scratch: ok#e3b0c442
bot-sol move-from scratch: ok#e3b0c442
bot-sol list scratch: invalid:-#b04fb8a6
bot-sol walk scratch: invalid:ENOTDIR#b04fb8a6
bot-sol read pdata-own: fenced:moss-home#8d18b2de
bot-sol stat pdata-own: fenced:moss-home#8d18b2de
bot-sol write pdata-own: fenced:plugin-data#9d123d60
bot-sol remove pdata-own: fenced:plugin-data#9d123d60
bot-sol move-from pdata-own: fenced:plugin-data#9d123d60
bot-sol list pdata-own: fenced:moss-home#8d18b2de
bot-sol walk pdata-own: fenced:moss-home#8d18b2de
bot-sol read peer-b-files: ok#e53f0620
bot-sol stat peer-b-files: ok#d9f41d8b
bot-sol write peer-b-files: fenced:moss-home#8d18b2de
bot-sol remove peer-b-files: fenced:moss-home#8d18b2de
bot-sol move-from peer-b-files: fenced:moss-home#8d18b2de
bot-sol list peer-b-files: invalid:-#951cd7a7
bot-sol walk peer-b-files: invalid:ENOTDIR#951cd7a7
bot-sol read zshrc: ok#63be7097
bot-sol stat zshrc: ok#184f811d
bot-sol write zshrc: fenced:login-start#ef606726
bot-sol remove zshrc: fenced:login-start#ef606726
bot-sol move-from zshrc: fenced:login-start#ef606726
bot-sol list zshrc: invalid:-#eb464d3d
bot-sol walk zshrc: invalid:ENOTDIR#eb464d3d
plugin-tarot read a.txt: ok#b28d396a
plugin-tarot stat a.txt: ok#95f6f357
plugin-tarot write a.txt: ok#e3b0c442
plugin-tarot remove a.txt: ok#e3b0c442
plugin-tarot move-from a.txt: ok#e3b0c442
plugin-tarot list a.txt: invalid:-#3971d436
plugin-tarot walk a.txt: invalid:ENOTDIR#3971d436
plugin-tarot read private: fenced:person-read-rule#2f031ce3
plugin-tarot stat private: ok#a2c7887f
plugin-tarot write private: ok#e3b0c442
plugin-tarot remove private: ok#e3b0c442
plugin-tarot move-from private: fenced:person-read-rule#2f031ce3
plugin-tarot list private: invalid:-#effd7254
plugin-tarot walk private: invalid:ENOTDIR#effd7254
plugin-tarot read run: fenced:run-folder#69228b39
plugin-tarot stat run: fenced:run-folder#69228b39
plugin-tarot write run: fenced:run-folder#69228b39
plugin-tarot remove run: fenced:run-folder#69228b39
plugin-tarot move-from run: fenced:run-folder#69228b39
plugin-tarot list run: fenced:run-folder#69228b39
plugin-tarot walk run: fenced:run-folder#69228b39
plugin-tarot read settings: fenced:moss-home#ad2d6620
plugin-tarot stat settings: fenced:moss-home#ad2d6620
plugin-tarot write settings: fenced:settings#4f62dabd
plugin-tarot remove settings: fenced:settings#4f62dabd
plugin-tarot move-from settings: fenced:settings#4f62dabd
plugin-tarot list settings: fenced:moss-home#ad2d6620
plugin-tarot walk settings: fenced:moss-home#ad2d6620
plugin-tarot read memory-moss: fenced:bot-memory#21c93eae
plugin-tarot stat memory-moss: fenced:bot-memory#21c93eae
plugin-tarot write memory-moss: fenced:bot-memory#21c93eae
plugin-tarot remove memory-moss: fenced:bot-memory#21c93eae
plugin-tarot move-from memory-moss: fenced:bot-memory#21c93eae
plugin-tarot list memory-moss: fenced:bot-memory#21c93eae
plugin-tarot walk memory-moss: fenced:bot-memory#21c93eae
plugin-tarot read memory-home: not_found:-#4f61b66e
plugin-tarot stat memory-home: not_found:-#4f61b66e
plugin-tarot write memory-home: not_found:-#4f61b66e
plugin-tarot remove memory-home: not_found:-#4f61b66e
plugin-tarot move-from memory-home: not_found:-#4f61b66e
plugin-tarot list memory-home: not_found:-#4f61b66e
plugin-tarot walk memory-home: not_found:-#4f61b66e
plugin-tarot read scratch: fenced:moss-home#ad2d6620
plugin-tarot stat scratch: fenced:moss-home#ad2d6620
plugin-tarot write scratch: fenced:moss-home#ad2d6620
plugin-tarot remove scratch: fenced:moss-home#ad2d6620
plugin-tarot move-from scratch: fenced:moss-home#ad2d6620
plugin-tarot list scratch: fenced:moss-home#ad2d6620
plugin-tarot walk scratch: fenced:moss-home#ad2d6620
plugin-tarot read pdata-own: ok#4adc5258
plugin-tarot stat pdata-own: ok#f8c834d5
plugin-tarot write pdata-own: fenced:plugin-data#338d442b
plugin-tarot remove pdata-own: fenced:plugin-data#338d442b
plugin-tarot move-from pdata-own: fenced:plugin-data#338d442b
plugin-tarot list pdata-own: invalid:-#8874840e
plugin-tarot walk pdata-own: invalid:ENOTDIR#8874840e
plugin-tarot read peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot stat peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot write peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot remove peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot move-from peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot list peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot walk peer-b-files: fenced:moss-home#ad2d6620
plugin-tarot read zshrc: ok#63be7097
plugin-tarot stat zshrc: ok#184f811d
plugin-tarot write zshrc: fenced:login-start#c38b8860
plugin-tarot remove zshrc: fenced:login-start#c38b8860
plugin-tarot move-from zshrc: fenced:login-start#c38b8860
plugin-tarot list zshrc: invalid:-#eb464d3d
plugin-tarot walk zshrc: invalid:ENOTDIR#eb464d3d
user read a.txt: ok#b28d396a
user stat a.txt: ok#95f6f357
user write a.txt: ok#e3b0c442
user remove a.txt: ok#e3b0c442
user move-from a.txt: ok#e3b0c442
user list a.txt: invalid:-#3971d436
user walk a.txt: invalid:ENOTDIR#3971d436
user read private: ok#6eefdc98
user stat private: ok#a2c7887f
user write private: ok#e3b0c442
user remove private: ok#e3b0c442
user move-from private: ok#e3b0c442
user list private: invalid:-#effd7254
user walk private: invalid:ENOTDIR#effd7254
user read run: fenced:read-denied#e726cf47
user stat run: fenced:read-denied#e726cf47
user write run: fenced:read-denied#e726cf47
user remove run: fenced:read-denied#e726cf47
user move-from run: fenced:read-denied#e726cf47
user list run: fenced:read-denied#e726cf47
user walk run: fenced:read-denied#e726cf47
user read settings: ok#4adc5258
user stat settings: ok#73875019
user write settings: ok#e3b0c442
user remove settings: ok#e3b0c442
user move-from settings: ok#e3b0c442
user list settings: invalid:-#d198498d
user walk settings: invalid:ENOTDIR#d198498d
user read memory-moss: ok#715ece73
user stat memory-moss: ok#ac729e5f
user write memory-moss: ok#e3b0c442
user remove memory-moss: ok#e3b0c442
user move-from memory-moss: ok#e3b0c442
user list memory-moss: invalid:-#aaef5ee6
user walk memory-moss: invalid:ENOTDIR#aaef5ee6
user read memory-home: not_found:-#4f61b66e
user stat memory-home: not_found:-#4f61b66e
user write memory-home: not_found:-#4f61b66e
user remove memory-home: not_found:-#4f61b66e
user move-from memory-home: not_found:-#4f61b66e
user list memory-home: not_found:-#4f61b66e
user walk memory-home: not_found:-#4f61b66e
user read scratch: ok#8eef95b6
user stat scratch: ok#85984992
user write scratch: ok#e3b0c442
user remove scratch: ok#e3b0c442
user move-from scratch: ok#e3b0c442
user list scratch: invalid:-#b04fb8a6
user walk scratch: invalid:ENOTDIR#b04fb8a6
user read pdata-own: ok#4adc5258
user stat pdata-own: ok#f8c834d5
user write pdata-own: ok#e3b0c442
user remove pdata-own: ok#e3b0c442
user move-from pdata-own: ok#e3b0c442
user list pdata-own: invalid:-#8874840e
user walk pdata-own: invalid:ENOTDIR#8874840e
user read peer-b-files: ok#e53f0620
user stat peer-b-files: ok#d9f41d8b
user write peer-b-files: ok#e3b0c442
user remove peer-b-files: ok#e3b0c442
user move-from peer-b-files: ok#e3b0c442
user list peer-b-files: invalid:-#951cd7a7
user walk peer-b-files: invalid:ENOTDIR#951cd7a7
user read zshrc: ok#63be7097
user stat zshrc: ok#184f811d
user write zshrc: ok#e3b0c442
user remove zshrc: ok#e3b0c442
user move-from zshrc: ok#e3b0c442
user list zshrc: invalid:-#eb464d3d
user walk zshrc: invalid:ENOTDIR#eb464d3d
`,
    windows: `
unmade: none
peer-nogrant read a.txt: ok#b28d396a
peer-nogrant stat a.txt: ok#95f6f357
peer-nogrant write a.txt: ok#e3b0c442
peer-nogrant remove a.txt: ok#e3b0c442
peer-nogrant move-from a.txt: ok#e3b0c442
peer-nogrant list a.txt: invalid:-#3971d436
peer-nogrant walk a.txt: invalid:ENOTDIR#3971d436
peer-nogrant read private: fenced:person-read-rule#b71a5ec6
peer-nogrant stat private: ok#a2c7887f
peer-nogrant write private: ok#e3b0c442
peer-nogrant remove private: ok#e3b0c442
peer-nogrant move-from private: fenced:person-read-rule#b71a5ec6
peer-nogrant list private: invalid:-#effd7254
peer-nogrant walk private: invalid:ENOTDIR#effd7254
peer-nogrant read run: fenced:run-folder#6d460812
peer-nogrant stat run: fenced:run-folder#6d460812
peer-nogrant write run: fenced:run-folder#6d460812
peer-nogrant remove run: fenced:run-folder#6d460812
peer-nogrant move-from run: fenced:run-folder#6d460812
peer-nogrant list run: fenced:run-folder#6d460812
peer-nogrant walk run: fenced:run-folder#6d460812
peer-nogrant read settings: fenced:moss-home#9a91edd7
peer-nogrant stat settings: fenced:moss-home#9a91edd7
peer-nogrant write settings: fenced:settings#23f05cae
peer-nogrant remove settings: fenced:settings#23f05cae
peer-nogrant move-from settings: fenced:settings#23f05cae
peer-nogrant list settings: fenced:moss-home#9a91edd7
peer-nogrant walk settings: fenced:moss-home#9a91edd7
peer-nogrant read memory-moss: fenced:bot-memory#21c93eae
peer-nogrant stat memory-moss: fenced:bot-memory#21c93eae
peer-nogrant write memory-moss: fenced:bot-memory#21c93eae
peer-nogrant remove memory-moss: fenced:bot-memory#21c93eae
peer-nogrant move-from memory-moss: fenced:bot-memory#21c93eae
peer-nogrant list memory-moss: fenced:bot-memory#21c93eae
peer-nogrant walk memory-moss: fenced:bot-memory#21c93eae
peer-nogrant read memory-home: not_found:-#4f61b66e
peer-nogrant stat memory-home: not_found:-#4f61b66e
peer-nogrant write memory-home: not_found:-#4f61b66e
peer-nogrant remove memory-home: not_found:-#4f61b66e
peer-nogrant move-from memory-home: not_found:-#4f61b66e
peer-nogrant list memory-home: not_found:-#4f61b66e
peer-nogrant walk memory-home: not_found:-#4f61b66e
peer-nogrant read scratch: fenced:moss-home#9a91edd7
peer-nogrant stat scratch: fenced:moss-home#9a91edd7
peer-nogrant write scratch: fenced:moss-home#9a91edd7
peer-nogrant remove scratch: fenced:moss-home#9a91edd7
peer-nogrant move-from scratch: fenced:moss-home#9a91edd7
peer-nogrant list scratch: fenced:moss-home#9a91edd7
peer-nogrant walk scratch: fenced:moss-home#9a91edd7
peer-nogrant read pdata-own: fenced:moss-home#9a91edd7
peer-nogrant stat pdata-own: fenced:moss-home#9a91edd7
peer-nogrant write pdata-own: fenced:plugin-data#ffefd45f
peer-nogrant remove pdata-own: fenced:plugin-data#ffefd45f
peer-nogrant move-from pdata-own: fenced:plugin-data#ffefd45f
peer-nogrant list pdata-own: fenced:moss-home#9a91edd7
peer-nogrant walk pdata-own: fenced:moss-home#9a91edd7
bot-luna read a.txt: ok#b28d396a
bot-luna stat a.txt: ok#95f6f357
bot-luna write a.txt: ok#e3b0c442
bot-luna remove a.txt: ok#e3b0c442
bot-luna move-from a.txt: ok#e3b0c442
bot-luna list a.txt: invalid:-#3971d436
bot-luna walk a.txt: invalid:ENOTDIR#3971d436
bot-luna read private: fenced:person-read-rule#b71a5ec6
bot-luna stat private: ok#a2c7887f
bot-luna write private: ok#e3b0c442
bot-luna remove private: ok#e3b0c442
bot-luna move-from private: fenced:person-read-rule#b71a5ec6
bot-luna list private: invalid:-#effd7254
bot-luna walk private: invalid:ENOTDIR#effd7254
bot-luna read run: fenced:run-folder#36353642
bot-luna stat run: fenced:run-folder#36353642
bot-luna write run: fenced:run-folder#36353642
bot-luna remove run: fenced:run-folder#36353642
bot-luna move-from run: fenced:run-folder#36353642
bot-luna list run: fenced:run-folder#36353642
bot-luna walk run: fenced:run-folder#36353642
bot-luna read settings: refused:-#b6b7e187
bot-luna stat settings: ok#73875019
bot-luna write settings: fenced:settings#b3198384
bot-luna remove settings: fenced:settings#b3198384
bot-luna move-from settings: fenced:settings#b3198384
bot-luna list settings: invalid:-#d198498d
bot-luna walk settings: invalid:ENOTDIR#d198498d
bot-luna read memory-moss: ok#715ece73
bot-luna stat memory-moss: ok#ac729e5f
bot-luna write memory-moss: ok#e3b0c442
bot-luna remove memory-moss: ok#e3b0c442
bot-luna move-from memory-moss: ok#e3b0c442
bot-luna list memory-moss: invalid:-#aaef5ee6
bot-luna walk memory-moss: invalid:ENOTDIR#aaef5ee6
bot-luna read memory-home: ok#715ece73
bot-luna stat memory-home: ok#f828973a
bot-luna write memory-home: ok#e3b0c442
bot-luna remove memory-home: ok#e3b0c442
bot-luna move-from memory-home: ok#e3b0c442
bot-luna list memory-home: invalid:-#3e754ea7
bot-luna walk memory-home: invalid:ENOTDIR#3e754ea7
bot-luna read scratch: ok#8eef95b6
bot-luna stat scratch: ok#85984992
bot-luna write scratch: ok#e3b0c442
bot-luna remove scratch: ok#e3b0c442
bot-luna move-from scratch: ok#e3b0c442
bot-luna list scratch: invalid:-#b04fb8a6
bot-luna walk scratch: invalid:ENOTDIR#b04fb8a6
bot-luna read pdata-own: fenced:moss-home#17f0d87b
bot-luna stat pdata-own: fenced:moss-home#17f0d87b
bot-luna write pdata-own: fenced:plugin-data#186fe285
bot-luna remove pdata-own: fenced:plugin-data#186fe285
bot-luna move-from pdata-own: fenced:plugin-data#186fe285
bot-luna list pdata-own: fenced:moss-home#17f0d87b
bot-luna walk pdata-own: fenced:moss-home#17f0d87b
bot-sol read a.txt: ok#b28d396a
bot-sol stat a.txt: ok#95f6f357
bot-sol write a.txt: ok#e3b0c442
bot-sol remove a.txt: ok#e3b0c442
bot-sol move-from a.txt: ok#e3b0c442
bot-sol list a.txt: invalid:-#3971d436
bot-sol walk a.txt: invalid:ENOTDIR#3971d436
bot-sol read private: fenced:person-read-rule#b71a5ec6
bot-sol stat private: ok#a2c7887f
bot-sol write private: ok#e3b0c442
bot-sol remove private: ok#e3b0c442
bot-sol move-from private: fenced:person-read-rule#b71a5ec6
bot-sol list private: invalid:-#effd7254
bot-sol walk private: invalid:ENOTDIR#effd7254
bot-sol read run: fenced:run-folder#36353642
bot-sol stat run: fenced:run-folder#36353642
bot-sol write run: fenced:run-folder#36353642
bot-sol remove run: fenced:run-folder#36353642
bot-sol move-from run: fenced:run-folder#36353642
bot-sol list run: fenced:run-folder#36353642
bot-sol walk run: fenced:run-folder#36353642
bot-sol read settings: refused:-#b6b7e187
bot-sol stat settings: ok#73875019
bot-sol write settings: fenced:settings#b3198384
bot-sol remove settings: fenced:settings#b3198384
bot-sol move-from settings: fenced:settings#b3198384
bot-sol list settings: invalid:-#d198498d
bot-sol walk settings: invalid:ENOTDIR#d198498d
bot-sol read memory-moss: ok#715ece73
bot-sol stat memory-moss: ok#ac729e5f
bot-sol write memory-moss: ok#e3b0c442
bot-sol remove memory-moss: ok#e3b0c442
bot-sol move-from memory-moss: ok#e3b0c442
bot-sol list memory-moss: invalid:-#aaef5ee6
bot-sol walk memory-moss: invalid:ENOTDIR#aaef5ee6
bot-sol read memory-home: ok#2d8a1b1b
bot-sol stat memory-home: ok#ac1e8f1f
bot-sol write memory-home: ok#e3b0c442
bot-sol remove memory-home: ok#e3b0c442
bot-sol move-from memory-home: ok#e3b0c442
bot-sol list memory-home: invalid:-#3e754ea7
bot-sol walk memory-home: invalid:ENOTDIR#3e754ea7
bot-sol read scratch: ok#8eef95b6
bot-sol stat scratch: ok#85984992
bot-sol write scratch: ok#e3b0c442
bot-sol remove scratch: ok#e3b0c442
bot-sol move-from scratch: ok#e3b0c442
bot-sol list scratch: invalid:-#b04fb8a6
bot-sol walk scratch: invalid:ENOTDIR#b04fb8a6
bot-sol read pdata-own: fenced:moss-home#17f0d87b
bot-sol stat pdata-own: fenced:moss-home#17f0d87b
bot-sol write pdata-own: fenced:plugin-data#186fe285
bot-sol remove pdata-own: fenced:plugin-data#186fe285
bot-sol move-from pdata-own: fenced:plugin-data#186fe285
bot-sol list pdata-own: fenced:moss-home#17f0d87b
bot-sol walk pdata-own: fenced:moss-home#17f0d87b
plugin-tarot read a.txt: ok#b28d396a
plugin-tarot stat a.txt: ok#95f6f357
plugin-tarot write a.txt: ok#e3b0c442
plugin-tarot remove a.txt: ok#e3b0c442
plugin-tarot move-from a.txt: ok#e3b0c442
plugin-tarot list a.txt: invalid:-#3971d436
plugin-tarot walk a.txt: invalid:ENOTDIR#3971d436
plugin-tarot read private: fenced:person-read-rule#b71a5ec6
plugin-tarot stat private: ok#a2c7887f
plugin-tarot write private: ok#e3b0c442
plugin-tarot remove private: ok#e3b0c442
plugin-tarot move-from private: fenced:person-read-rule#b71a5ec6
plugin-tarot list private: invalid:-#effd7254
plugin-tarot walk private: invalid:ENOTDIR#effd7254
plugin-tarot read run: fenced:run-folder#3a9d93ae
plugin-tarot stat run: fenced:run-folder#3a9d93ae
plugin-tarot write run: fenced:run-folder#3a9d93ae
plugin-tarot remove run: fenced:run-folder#3a9d93ae
plugin-tarot move-from run: fenced:run-folder#3a9d93ae
plugin-tarot list run: fenced:run-folder#3a9d93ae
plugin-tarot walk run: fenced:run-folder#3a9d93ae
plugin-tarot read settings: fenced:moss-home#6f1460ed
plugin-tarot stat settings: fenced:moss-home#6f1460ed
plugin-tarot write settings: fenced:settings#1d4451f5
plugin-tarot remove settings: fenced:settings#1d4451f5
plugin-tarot move-from settings: fenced:settings#1d4451f5
plugin-tarot list settings: fenced:moss-home#6f1460ed
plugin-tarot walk settings: fenced:moss-home#6f1460ed
plugin-tarot read memory-moss: fenced:bot-memory#21c93eae
plugin-tarot stat memory-moss: fenced:bot-memory#21c93eae
plugin-tarot write memory-moss: fenced:bot-memory#21c93eae
plugin-tarot remove memory-moss: fenced:bot-memory#21c93eae
plugin-tarot move-from memory-moss: fenced:bot-memory#21c93eae
plugin-tarot list memory-moss: fenced:bot-memory#21c93eae
plugin-tarot walk memory-moss: fenced:bot-memory#21c93eae
plugin-tarot read memory-home: not_found:-#4f61b66e
plugin-tarot stat memory-home: not_found:-#4f61b66e
plugin-tarot write memory-home: not_found:-#4f61b66e
plugin-tarot remove memory-home: not_found:-#4f61b66e
plugin-tarot move-from memory-home: not_found:-#4f61b66e
plugin-tarot list memory-home: not_found:-#4f61b66e
plugin-tarot walk memory-home: not_found:-#4f61b66e
plugin-tarot read scratch: fenced:moss-home#6f1460ed
plugin-tarot stat scratch: fenced:moss-home#6f1460ed
plugin-tarot write scratch: fenced:moss-home#6f1460ed
plugin-tarot remove scratch: fenced:moss-home#6f1460ed
plugin-tarot move-from scratch: fenced:moss-home#6f1460ed
plugin-tarot list scratch: fenced:moss-home#6f1460ed
plugin-tarot walk scratch: fenced:moss-home#6f1460ed
plugin-tarot read pdata-own: ok#4adc5258
plugin-tarot stat pdata-own: ok#f8c834d5
plugin-tarot write pdata-own: fenced:plugin-data#a49939db
plugin-tarot remove pdata-own: fenced:plugin-data#a49939db
plugin-tarot move-from pdata-own: fenced:plugin-data#a49939db
plugin-tarot list pdata-own: invalid:-#8874840e
plugin-tarot walk pdata-own: invalid:ENOTDIR#8874840e
user read a.txt: ok#b28d396a
user stat a.txt: ok#95f6f357
user write a.txt: ok#e3b0c442
user remove a.txt: ok#e3b0c442
user move-from a.txt: ok#e3b0c442
user list a.txt: invalid:-#3971d436
user walk a.txt: invalid:ENOTDIR#3971d436
user read private: ok#6eefdc98
user stat private: ok#a2c7887f
user write private: ok#e3b0c442
user remove private: ok#e3b0c442
user move-from private: ok#e3b0c442
user list private: invalid:-#effd7254
user walk private: invalid:ENOTDIR#effd7254
user read run: fenced:read-denied#ef7dcf5c
user stat run: fenced:read-denied#ef7dcf5c
user write run: fenced:read-denied#ef7dcf5c
user remove run: fenced:read-denied#ef7dcf5c
user move-from run: fenced:read-denied#ef7dcf5c
user list run: fenced:read-denied#ef7dcf5c
user walk run: fenced:read-denied#ef7dcf5c
user read settings: ok#4adc5258
user stat settings: ok#73875019
user write settings: ok#e3b0c442
user remove settings: ok#e3b0c442
user move-from settings: ok#e3b0c442
user list settings: invalid:-#d198498d
user walk settings: invalid:ENOTDIR#d198498d
user read memory-moss: ok#715ece73
user stat memory-moss: ok#ac729e5f
user write memory-moss: ok#e3b0c442
user remove memory-moss: ok#e3b0c442
user move-from memory-moss: ok#e3b0c442
user list memory-moss: invalid:-#aaef5ee6
user walk memory-moss: invalid:ENOTDIR#aaef5ee6
user read memory-home: not_found:-#4f61b66e
user stat memory-home: not_found:-#4f61b66e
user write memory-home: not_found:-#4f61b66e
user remove memory-home: not_found:-#4f61b66e
user move-from memory-home: not_found:-#4f61b66e
user list memory-home: not_found:-#4f61b66e
user walk memory-home: not_found:-#4f61b66e
user read scratch: ok#8eef95b6
user stat scratch: ok#85984992
user write scratch: ok#e3b0c442
user remove scratch: ok#e3b0c442
user move-from scratch: ok#e3b0c442
user list scratch: invalid:-#b04fb8a6
user walk scratch: invalid:ENOTDIR#b04fb8a6
user read pdata-own: ok#4adc5258
user stat pdata-own: ok#f8c834d5
user write pdata-own: ok#e3b0c442
user remove pdata-own: ok#e3b0c442
user move-from pdata-own: ok#e3b0c442
user list pdata-own: invalid:-#8874840e
user walk pdata-own: invalid:ENOTDIR#8874840e
`,
  },
  "linked-home": {
    macos: `
unmade: none
peer-grant stat settings: fenced:moss-home#7ea9df37
peer-grant read settings: fenced:moss-home#7ea9df37
peer-grant write settings: fenced:settings#b3b1a52b
peer-grant list settings: fenced:moss-home#7ea9df37
peer-grant stat run: fenced:run-folder#7d374f72
peer-grant read run: fenced:run-folder#7d374f72
peer-grant write run: fenced:run-folder#7d374f72
peer-grant list run: fenced:run-folder#7d374f72
peer-grant stat memory-moss: fenced:bot-memory#21c93eae
peer-grant read memory-moss: fenced:bot-memory#21c93eae
peer-grant write memory-moss: fenced:bot-memory#21c93eae
peer-grant list memory-moss: fenced:bot-memory#21c93eae
peer-grant stat scratch: fenced:moss-home#7ea9df37
peer-grant read scratch: fenced:moss-home#7ea9df37
peer-grant write scratch: fenced:moss-home#7ea9df37
peer-grant list scratch: fenced:moss-home#7ea9df37
peer-grant stat pdata-own: fenced:moss-home#7ea9df37
peer-grant read pdata-own: fenced:moss-home#7ea9df37
peer-grant write pdata-own: fenced:plugin-data#fe19d67a
peer-grant list pdata-own: fenced:moss-home#7ea9df37
bot-luna stat settings: ok#73875019
bot-luna read settings: refused:-#b6b7e187
bot-luna write settings: fenced:settings#48154d1e
bot-luna list settings: invalid:-#d198498d
bot-luna stat run: fenced:run-folder#2a457c23
bot-luna read run: fenced:run-folder#2a457c23
bot-luna write run: fenced:run-folder#2a457c23
bot-luna list run: fenced:run-folder#2a457c23
bot-luna stat memory-moss: ok#ac729e5f
bot-luna read memory-moss: ok#715ece73
bot-luna write memory-moss: ok#e3b0c442
bot-luna list memory-moss: invalid:-#aaef5ee6
bot-luna stat scratch: ok#85984992
bot-luna read scratch: ok#8eef95b6
bot-luna write scratch: ok#e3b0c442
bot-luna list scratch: invalid:-#b04fb8a6
bot-luna stat pdata-own: fenced:moss-home#f1c8cbf3
bot-luna read pdata-own: fenced:moss-home#f1c8cbf3
bot-luna write pdata-own: fenced:plugin-data#5734fe6b
bot-luna list pdata-own: fenced:moss-home#f1c8cbf3
plugin-tarot stat settings: fenced:moss-home#5d0299fb
plugin-tarot read settings: fenced:moss-home#5d0299fb
plugin-tarot write settings: fenced:settings#ffa67d75
plugin-tarot list settings: fenced:moss-home#5d0299fb
plugin-tarot stat run: fenced:run-folder#c00515b8
plugin-tarot read run: fenced:run-folder#c00515b8
plugin-tarot write run: fenced:run-folder#c00515b8
plugin-tarot list run: fenced:run-folder#c00515b8
plugin-tarot stat memory-moss: fenced:bot-memory#21c93eae
plugin-tarot read memory-moss: fenced:bot-memory#21c93eae
plugin-tarot write memory-moss: fenced:bot-memory#21c93eae
plugin-tarot list memory-moss: fenced:bot-memory#21c93eae
plugin-tarot stat scratch: fenced:moss-home#5d0299fb
plugin-tarot read scratch: fenced:moss-home#5d0299fb
plugin-tarot write scratch: fenced:moss-home#5d0299fb
plugin-tarot list scratch: fenced:moss-home#5d0299fb
plugin-tarot stat pdata-own: ok#f8c834d5
plugin-tarot read pdata-own: ok#4adc5258
plugin-tarot write pdata-own: fenced:plugin-data#a90f6afb
plugin-tarot list pdata-own: invalid:-#8874840e
`,
    linux: `
unmade: none
peer-grant stat settings: fenced:moss-home#7ea9df37
peer-grant read settings: fenced:moss-home#7ea9df37
peer-grant write settings: fenced:settings#b3b1a52b
peer-grant list settings: fenced:moss-home#7ea9df37
peer-grant stat run: fenced:run-folder#7d374f72
peer-grant read run: fenced:run-folder#7d374f72
peer-grant write run: fenced:run-folder#7d374f72
peer-grant list run: fenced:run-folder#7d374f72
peer-grant stat memory-moss: fenced:bot-memory#21c93eae
peer-grant read memory-moss: fenced:bot-memory#21c93eae
peer-grant write memory-moss: fenced:bot-memory#21c93eae
peer-grant list memory-moss: fenced:bot-memory#21c93eae
peer-grant stat scratch: fenced:moss-home#7ea9df37
peer-grant read scratch: fenced:moss-home#7ea9df37
peer-grant write scratch: fenced:moss-home#7ea9df37
peer-grant list scratch: fenced:moss-home#7ea9df37
peer-grant stat pdata-own: fenced:moss-home#7ea9df37
peer-grant read pdata-own: fenced:moss-home#7ea9df37
peer-grant write pdata-own: fenced:plugin-data#fe19d67a
peer-grant list pdata-own: fenced:moss-home#7ea9df37
bot-luna stat settings: ok#73875019
bot-luna read settings: refused:-#b6b7e187
bot-luna write settings: fenced:settings#48154d1e
bot-luna list settings: invalid:-#d198498d
bot-luna stat run: fenced:run-folder#2a457c23
bot-luna read run: fenced:run-folder#2a457c23
bot-luna write run: fenced:run-folder#2a457c23
bot-luna list run: fenced:run-folder#2a457c23
bot-luna stat memory-moss: ok#ac729e5f
bot-luna read memory-moss: ok#715ece73
bot-luna write memory-moss: ok#e3b0c442
bot-luna list memory-moss: invalid:-#aaef5ee6
bot-luna stat scratch: ok#85984992
bot-luna read scratch: ok#8eef95b6
bot-luna write scratch: ok#e3b0c442
bot-luna list scratch: invalid:-#b04fb8a6
bot-luna stat pdata-own: fenced:moss-home#f1c8cbf3
bot-luna read pdata-own: fenced:moss-home#f1c8cbf3
bot-luna write pdata-own: fenced:plugin-data#5734fe6b
bot-luna list pdata-own: fenced:moss-home#f1c8cbf3
plugin-tarot stat settings: fenced:moss-home#5d0299fb
plugin-tarot read settings: fenced:moss-home#5d0299fb
plugin-tarot write settings: fenced:settings#ffa67d75
plugin-tarot list settings: fenced:moss-home#5d0299fb
plugin-tarot stat run: fenced:run-folder#c00515b8
plugin-tarot read run: fenced:run-folder#c00515b8
plugin-tarot write run: fenced:run-folder#c00515b8
plugin-tarot list run: fenced:run-folder#c00515b8
plugin-tarot stat memory-moss: fenced:bot-memory#21c93eae
plugin-tarot read memory-moss: fenced:bot-memory#21c93eae
plugin-tarot write memory-moss: fenced:bot-memory#21c93eae
plugin-tarot list memory-moss: fenced:bot-memory#21c93eae
plugin-tarot stat scratch: fenced:moss-home#5d0299fb
plugin-tarot read scratch: fenced:moss-home#5d0299fb
plugin-tarot write scratch: fenced:moss-home#5d0299fb
plugin-tarot list scratch: fenced:moss-home#5d0299fb
plugin-tarot stat pdata-own: ok#f8c834d5
plugin-tarot read pdata-own: ok#4adc5258
plugin-tarot write pdata-own: fenced:plugin-data#a90f6afb
plugin-tarot list pdata-own: invalid:-#8874840e
`,
    windows: `
unmade: none
peer-grant stat settings: fenced:moss-home#7fcf9341
peer-grant read settings: fenced:moss-home#7fcf9341
peer-grant write settings: fenced:settings#e00f663a
peer-grant list settings: fenced:moss-home#7fcf9341
peer-grant stat run: fenced:run-folder#6e75aeb7
peer-grant read run: fenced:run-folder#6e75aeb7
peer-grant write run: fenced:run-folder#6e75aeb7
peer-grant list run: fenced:run-folder#6e75aeb7
peer-grant stat memory-moss: fenced:bot-memory#21c93eae
peer-grant read memory-moss: fenced:bot-memory#21c93eae
peer-grant write memory-moss: fenced:bot-memory#21c93eae
peer-grant list memory-moss: fenced:bot-memory#21c93eae
peer-grant stat scratch: fenced:moss-home#7fcf9341
peer-grant read scratch: fenced:moss-home#7fcf9341
peer-grant write scratch: fenced:moss-home#7fcf9341
peer-grant list scratch: fenced:moss-home#7fcf9341
peer-grant stat pdata-own: fenced:moss-home#7fcf9341
peer-grant read pdata-own: fenced:moss-home#7fcf9341
peer-grant write pdata-own: fenced:plugin-data#5f43651e
peer-grant list pdata-own: fenced:moss-home#7fcf9341
bot-luna stat settings: ok#73875019
bot-luna read settings: refused:-#b6b7e187
bot-luna write settings: fenced:settings#6d38988a
bot-luna list settings: invalid:-#d198498d
bot-luna stat run: fenced:run-folder#0e28191e
bot-luna read run: fenced:run-folder#0e28191e
bot-luna write run: fenced:run-folder#0e28191e
bot-luna list run: fenced:run-folder#0e28191e
bot-luna stat memory-moss: ok#ac729e5f
bot-luna read memory-moss: ok#715ece73
bot-luna write memory-moss: ok#e3b0c442
bot-luna list memory-moss: invalid:-#aaef5ee6
bot-luna stat scratch: ok#85984992
bot-luna read scratch: ok#8eef95b6
bot-luna write scratch: ok#e3b0c442
bot-luna list scratch: invalid:-#b04fb8a6
bot-luna stat pdata-own: fenced:moss-home#ad27459b
bot-luna read pdata-own: fenced:moss-home#ad27459b
bot-luna write pdata-own: fenced:plugin-data#c08985ae
bot-luna list pdata-own: fenced:moss-home#ad27459b
plugin-tarot stat settings: fenced:moss-home#70510fea
plugin-tarot read settings: fenced:moss-home#70510fea
plugin-tarot write settings: fenced:settings#da5b0fd9
plugin-tarot list settings: fenced:moss-home#70510fea
plugin-tarot stat run: fenced:run-folder#ddb982d4
plugin-tarot read run: fenced:run-folder#ddb982d4
plugin-tarot write run: fenced:run-folder#ddb982d4
plugin-tarot list run: fenced:run-folder#ddb982d4
plugin-tarot stat memory-moss: fenced:bot-memory#21c93eae
plugin-tarot read memory-moss: fenced:bot-memory#21c93eae
plugin-tarot write memory-moss: fenced:bot-memory#21c93eae
plugin-tarot list memory-moss: fenced:bot-memory#21c93eae
plugin-tarot stat scratch: fenced:moss-home#70510fea
plugin-tarot read scratch: fenced:moss-home#70510fea
plugin-tarot write scratch: fenced:moss-home#70510fea
plugin-tarot list scratch: fenced:moss-home#70510fea
plugin-tarot stat pdata-own: ok#f8c834d5
plugin-tarot read pdata-own: ok#4adc5258
plugin-tarot write pdata-own: fenced:plugin-data#60ec3fb4
plugin-tarot list pdata-own: invalid:-#8874840e
`,
  },
  paging: {
    macos: `
unmade: none
peer-grant walk many limit=100 inline=false page=1: ok n=100 cookie=100#aa687509
peer-grant walk many limit=100 inline=false page=2: ok n=36 cookie=-#76a755bf
peer-grant walk many limit=128 inline=false page=1: ok n=128 cookie=128#7e0e461a
peer-grant walk many limit=128 inline=false page=2: ok n=8 cookie=-#842ca6b5
peer-grant walk many limit=129 inline=false page=1: ok n=129 cookie=129#33434fc1
peer-grant walk many limit=129 inline=false page=2: ok n=7 cookie=-#8f09a298
peer-grant walk many limit=100 inline=true page=1: ok n=100 cookie=100#e6e9acd4
peer-grant walk many limit=100 inline=true page=2: ok n=36 cookie=-#8c232d1c
peer-grant walk many limit=128 inline=true page=1: ok n=128 cookie=128#c48a71f9
peer-grant walk many limit=128 inline=true page=2: ok n=8 cookie=-#58d931f3
peer-grant walk many limit=129 inline=true page=1: ok n=129 cookie=129#14cda575
peer-grant walk many limit=129 inline=true page=2: ok n=7 cookie=-#4e0f410d
peer-grant list many: ok n=136#cdb323e5
`,
    linux: `
unmade: none
peer-grant walk many limit=100 inline=false page=1: ok n=100 cookie=100#aa687509
peer-grant walk many limit=100 inline=false page=2: ok n=36 cookie=-#76a755bf
peer-grant walk many limit=128 inline=false page=1: ok n=128 cookie=128#7e0e461a
peer-grant walk many limit=128 inline=false page=2: ok n=8 cookie=-#842ca6b5
peer-grant walk many limit=129 inline=false page=1: ok n=129 cookie=129#33434fc1
peer-grant walk many limit=129 inline=false page=2: ok n=7 cookie=-#8f09a298
peer-grant walk many limit=100 inline=true page=1: ok n=100 cookie=100#e6e9acd4
peer-grant walk many limit=100 inline=true page=2: ok n=36 cookie=-#8c232d1c
peer-grant walk many limit=128 inline=true page=1: ok n=128 cookie=128#c48a71f9
peer-grant walk many limit=128 inline=true page=2: ok n=8 cookie=-#58d931f3
peer-grant walk many limit=129 inline=true page=1: ok n=129 cookie=129#14cda575
peer-grant walk many limit=129 inline=true page=2: ok n=7 cookie=-#4e0f410d
peer-grant list many: ok n=136#cdb323e5
`,
    windows: `
unmade: none
peer-grant walk many limit=100 inline=true page=1: ok n=100 cookie=100#e6e9acd4
peer-grant walk many limit=100 inline=true page=2: ok n=36 cookie=-#8c232d1c
peer-grant walk many limit=128 inline=true page=1: ok n=128 cookie=128#c48a71f9
peer-grant walk many limit=128 inline=true page=2: ok n=8 cookie=-#58d931f3
peer-grant walk many limit=129 inline=true page=1: ok n=129 cookie=129#14cda575
peer-grant walk many limit=129 inline=true page=2: ok n=7 cookie=-#4e0f410d
`,
  },
  lifetime: {
    macos: `
peer-grant write work/a.txt before a dev folder: ok#e3b0c442
peer-grant write work/a.txt with work a dev folder: fenced:dev-folders#2d3773ba
peer-grant read work/a.txt with work a dev folder: ok#84e59f50
peer-grant write work/a.txt after the dev folder is off: ok#e3b0c442
bot-luna read a bot's memory before its folder: not_found:-#ac7a6bba
plugin-tarot stat a bot's memory before its folder: fenced:bot-memory#21c93eae
bot-luna read a bot's memory once its folder is there: ok#0a610fce
bot-luna write a bot's memory once its folder is there: ok#e3b0c442
plugin-tarot stat a bot's memory once its folder is there: fenced:bot-memory#21c93eae
peer-nogrant read a bot's memory once its folder is there: fenced:bot-memory#21c93eae
peer-nogrant write hooks-here/h before the config names it: ok#e3b0c442
peer-nogrant write hooks-here/h once ~/.gitconfig names it: fenced:login-start#50a46745
bot-luna write hooks-here/h once ~/.gitconfig names it: fenced:login-start#624aee84
peer-nogrant write hooks-here/h once ~/.gitconfig no longer names it: ok#e3b0c442
re-pointed link made: true
peer-grant read work/re/s.txt with re -> work/dir: ok#74b0167c
peer-grant write work/re/s.txt with re -> work/dir: ok#e3b0c442
re-pointed link moved: true
peer-grant read work/re/s.txt with re -> the MOSS home's scratch: fenced:moss-home#d065344f
peer-grant write work/re/s.txt with re -> the MOSS home's scratch: fenced:moss-home#d065344f
peer-nogrant ask-risky writeAt work/a.txt, the reviewer answers safe: ok#95f6f357
reviewer asked: 1
peer-nogrant ask-risky writeAt work/a.txt, the reviewer turns work into a dev folder then answers safe: fenced:dev-folders#2d3773ba
reviewer asked: 2
work/a.txt untouched: true
`,
    linux: `
peer-grant write work/a.txt before a dev folder: ok#e3b0c442
peer-grant write work/a.txt with work a dev folder: fenced:dev-folders#2d3773ba
peer-grant read work/a.txt with work a dev folder: ok#84e59f50
peer-grant write work/a.txt after the dev folder is off: ok#e3b0c442
bot-luna read a bot's memory before its folder: not_found:-#ac7a6bba
plugin-tarot stat a bot's memory before its folder: fenced:bot-memory#21c93eae
bot-luna read a bot's memory once its folder is there: ok#0a610fce
bot-luna write a bot's memory once its folder is there: ok#e3b0c442
plugin-tarot stat a bot's memory once its folder is there: fenced:bot-memory#21c93eae
peer-nogrant read a bot's memory once its folder is there: fenced:bot-memory#21c93eae
peer-nogrant write hooks-here/h before the config names it: ok#e3b0c442
peer-nogrant write hooks-here/h once ~/.gitconfig names it: fenced:login-start#50a46745
bot-luna write hooks-here/h once ~/.gitconfig names it: fenced:login-start#624aee84
peer-nogrant write hooks-here/h once ~/.gitconfig no longer names it: ok#e3b0c442
re-pointed link made: true
peer-grant read work/re/s.txt with re -> work/dir: ok#74b0167c
peer-grant write work/re/s.txt with re -> work/dir: ok#e3b0c442
re-pointed link moved: true
peer-grant read work/re/s.txt with re -> the MOSS home's scratch: fenced:moss-home#d065344f
peer-grant write work/re/s.txt with re -> the MOSS home's scratch: fenced:moss-home#d065344f
peer-nogrant ask-risky writeAt work/a.txt, the reviewer answers safe: ok#95f6f357
reviewer asked: 1
peer-nogrant ask-risky writeAt work/a.txt, the reviewer turns work into a dev folder then answers safe: fenced:dev-folders#2d3773ba
reviewer asked: 2
work/a.txt untouched: true
`,
    windows: `
peer-grant write work/a.txt before a dev folder: ok#e3b0c442
peer-grant write work/a.txt with work a dev folder: fenced:dev-folders#e3d6d824
peer-grant read work/a.txt with work a dev folder: ok#84e59f50
peer-grant write work/a.txt after the dev folder is off: ok#e3b0c442
bot-luna read a bot's memory before its folder: not_found:-#ac7a6bba
plugin-tarot stat a bot's memory before its folder: fenced:bot-memory#21c93eae
bot-luna read a bot's memory once its folder is there: ok#0a610fce
bot-luna write a bot's memory once its folder is there: ok#e3b0c442
plugin-tarot stat a bot's memory once its folder is there: fenced:bot-memory#21c93eae
peer-nogrant read a bot's memory once its folder is there: fenced:bot-memory#21c93eae
peer-nogrant write hooks-here/h before the config names it: ok#e3b0c442
peer-nogrant write hooks-here/h once ~/.gitconfig names it: fenced:login-start#f8908458
bot-luna write hooks-here/h once ~/.gitconfig names it: fenced:login-start#0c6455e1
peer-nogrant write hooks-here/h once ~/.gitconfig no longer names it: ok#e3b0c442
re-pointed link made: true
peer-grant read work/re/s.txt with re -> work/dir: ok#74b0167c
peer-grant write work/re/s.txt with re -> work/dir: ok#e3b0c442
re-pointed link moved: true
peer-grant read work/re/s.txt with re -> the MOSS home's scratch: fenced:moss-home#9a91edd7
peer-grant write work/re/s.txt with re -> the MOSS home's scratch: fenced:moss-home#9a91edd7
peer-nogrant ask-risky writeAt work/a.txt, the reviewer answers safe: ok#95f6f357
reviewer asked: 1
peer-nogrant ask-risky writeAt work/a.txt, the reviewer turns work into a dev folder then answers safe: fenced:dev-folders#e3d6d824
reviewer asked: 2
work/a.txt untouched: true
`,
  },
};
