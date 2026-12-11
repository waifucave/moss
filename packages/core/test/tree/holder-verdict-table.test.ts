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
    runsBot: (bot) => bot === "luna" || bot === "sol", fence, level: () => w.level, fileIdKey: new Uint8Array(32).fill(7),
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
function normalizer(w: World): (s: string) => string {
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
  const norm = normalizer(w);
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
  // 300 entries walked six ways took 274 s on a Mac today. 140 still pages at each limit (two pages each), and one file in
  // seven is small enough to be inlined, so the inline flags show without every file's three checks.
  test("paging: work/many's 140 entries (every 37th a link into the run folder) walked at limits 100, 128 and 129", async () => {
    const w = world("p", { many: true });
    const norm = normalizer(w);
    const t0 = performance.now();
    const rows = [unmadeRow(w)];
    const who = peerGrant(w);
    for (const inline of [false, true]) for (const limit of [100, 128, 129]) {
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
    const tl = performance.now();
    rows.push(`${who.id} list many: ${await outcome(w, norm, () => w.h.list(`${T}/work/many`, who.read))}`);
    console.log(`FC1-TIME ${host} paging list ms=${Math.round(performance.now() - tl)}`);
    expectTable("paging", rows, performance.now() - t0);
  }, GROUP_MS);

  test("lifetime: what changes between two calls shows at the next call, and a dev folder added while a write waits on the reviewer refuses it at its open", async () => {
    const w = world("t");
    const norm = normalizer(w);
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
  "peer-grant": {},
  callers: {},
  "linked-home": {},
  paging: {},
  lifetime: {},
};
