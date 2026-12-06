// macOS: the fence as a Seatbelt profile, for a command run under it (bots' Bash, a hook's command; spec §9.1). Built
// from the fence's `SandboxPolicy`, on the base the inherited sandboxed Bash ran on for months (deny by default,
// processes, a few mach services, reads anywhere, writes only under the allowed roots), then the fence's denies.
//
// Measured on a real `/usr/bin/sandbox-exec` (macOS 26, APFS), and pinned by the tests that run it:
//   * literal, subpath and regex rules match the way the volume does: `LEVELS`, `KEY.json` and `levelſ` are caught by
//     a lower-case rule on a case-insensitive volume, so the fence's fold needs no character classes here;
//   * renaming a folder that holds a fenced item is a write to that folder only, so each such folder inside a writable
//     root gets its own literal deny (creating files inside it stays allowed);
//   * a hard link from a fenced file is refused under the write deny, and a symbolic link is followed to its target;
//   * names that aren't ASCII where MOSS names things outside its home (the login places, an agent's install) are
//     refused by a deny on every new name there followed by an allow for ASCII names, which the sandbox also takes
//     for the names that fold to ASCII (`ſ`, `ß`, the Kelvin sign) as the disk does. Inside the home the home deny
//     refuses every new name outright, with no allow after it.
import { dirname } from "node:path";
import type { SandboxPolicy } from "../contracts/fence";
import { gitTemplateDir } from "./layout";
import type { CallerPlaces } from "./per-caller";

export interface MacProfileInput {
  readonly policy: SandboxPolicy;
  /** The MOSS home: its top level is where MOSS names things. */
  readonly mossHome: string;
  /** The user's home folder: a hook planted in any repo under it runs later, outside the sandbox. */
  readonly home: string;
  /** macOS's per-user temp folder (`getconf DARWIN_USER_TEMP_DIR`): `mktemp` writes there whatever TMPDIR says. */
  readonly perUserTemp?: string | null;
  /** Programs' real paths for `closedDoors` (default: where macOS keeps them). */
  readonly doorPaths?: Readonly<Record<string, readonly string[]>>;
  /** The runner's caller (`callerPlaces`): its own folders, opened after the denies. */
  readonly caller?: CallerPlaces;
}

/** The closed doors' programs, refused by path. Belt and braces only: what holds is `(deny default)` above them, which
 *  gives the command no Mach services but the few listed, so it can't reach launchd to create a job or ask another
 *  process (LaunchServices, Apple events) to start one, whichever program or copy it runs. */
const DOOR_PATHS: Record<string, readonly string[]> = {
  open: ["/usr/bin/open"],
  launchctl: ["/bin/launchctl"],
  osascript: ["/usr/bin/osascript"],
};

/** SBPL string literal. */
const q = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** A path as an SBPL regex literal. */
const rx = (p: string) => p.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&").replace(/"/g, '\\"');

const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

/** An SBPL path filter for a deny entry: a subpath, or for a glob (`*` any one name, `*.x` any name ending `.x`, as the
 *  policy's patterns are) a regex. A glob with a `**` segment (any folders or none) is the bot sandbox's dialect
 *  (`shellRunLaterDenies`, drawn for another computer's command in its folder: fence/peer-floor.ts), whose closed `[…]`
 *  is a class too. */
export const filterOf = (d: string): string => (d.split("/").includes("**")
  ? `(regex #"^${deepGlob(d)}(/|$)")`
  : d.includes("*")
  // `[[]` is the runtime's escape for a literal `[` (`mountHomePatterns`'s MOSS home): read back as that `[`.
  ? `(regex #"^${d.split("/").map((seg) => seg.split("[[]").map((piece) => rx(piece).replace(/\\\*/g, "[^/]*")).join("\\[")).join("/")}(/|$)")`
  : `(subpath ${q(d)})`);

/** A `**` glob as a regex body: `**` any folders or none, `*` within one name, a closed `[…]` of letters a class, the
 *  rest literal. */
function deepGlob(d: string): string {
  const segs = d.split("/");
  let out = "";
  segs.forEach((seg, i) => {
    if (i > 0 && segs[i - 1] !== "**") out += "/";
    if (seg === "**") { out += "(.*/)?"; return; }
    out += seg.replace(/\[[A-Za-z]+\]|\*|[^*[]+|\[/g, (t) => (t === "*" ? "[^/]*" : /^\[[A-Za-z]+\]$/.test(t) ? t : rx(t)));
  });
  return out;
}

/** The folders a rename would move a fenced item with: each one between a writable root and the item. */
function holders(denied: readonly string[], writable: readonly string[]): string[] {
  const out = new Set<string>();
  for (const d of denied) {
    // A `**` glob's regex holds its names wherever they are moved to: no folder holds it.
    if (d.split("/").includes("**")) continue;
    for (let p = dirname(d); p !== dirname(p); p = dirname(p)) {
      if (writable.some((w) => inside(p, w))) out.add(p);
      else break;
    }
  }
  return [...out].sort();
}

export function macFenceProfile(input: MacProfileInput): string {
  const { policy } = input;
  const writable = policy.allowWrite;
  // Naming folders: folders holding a fenced item outside the MOSS home (the login places, an agent's install), up
  // to their writable root. A name that isn't ASCII there is refused outright, as the fence's second wall is, and an
  // ASCII name stays allowed. Inside the MOSS home there is no naming handling: the home deny above already refuses
  // every new name there, and a later allow must never open one (a bot's own folders come last, for their runner).
  // A naming folder that contains the home is skipped for the same reason: its allow must never reach inside the deny.
  // Only a folder INSIDE a writable root gets naming rules (#321's review): outside every root nothing is writable to
  // begin with, and an ASCII-name allow there would open it (a fenced agent install in a global `node_modules` would
  // make the whole folder writable).
  const naming = new Set<string>();
  for (const d of policy.denyWrite) {
    // A `**` glob names no one folder: it holds by its regex wherever its names land.
    if (d.split("/").includes("**")) continue;
    if (!inside(d, input.mossHome) && d !== input.mossHome) {
      const parent = dirname(d);
      if (!inside(parent, input.mossHome) && !inside(input.mossHome, parent) && !writable.some((w) => w === parent)
        && writable.some((w) => inside(parent, w))) naming.add(parent);
    }
  }
  const doors = policy.closedDoors.flatMap((d) => (input.doorPaths ?? DOOR_PATHS)[d] ?? []);
  const mach = [
    "com.apple.system.notification_center",
    "com.apple.system.logger",
    "com.apple.CoreServices.coreservicesd",
    "com.apple.bsd.dirhelper",
  ];
  const lines: string[] = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow ipc-posix-shm)",
    "(allow ipc-posix-sem)",
    `(allow mach-lookup ${mach.map((m) => `(global-name ${q(m)})`).join(" ")})`,
    "(allow file-read*)",
    `(allow file-write* ${writable.map((w) => `(subpath ${q(w)})`).join(" ")})`,
    '(allow file-write-data (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
    "(allow file-ioctl (literal \"/dev/tty\"))",
  ];
  if (input.perUserTemp) lines.push(`(allow file-write* (regex #"^${rx(input.perUserTemp)}/[^/]+$"))`);
  // 1. MOSS home default-deny: subpath deny on the MOSS home itself (broad deny for everything under it).
  const mossHomeDenyWrite = policy.denyWrite.filter((d) => d === input.mossHome);
  const mossHomeDenyRead = policy.denyRead.filter((d) => d === input.mossHome);
  if (mossHomeDenyWrite.length > 0) lines.push(`(deny file-write* ${mossHomeDenyWrite.map((d) => `(subpath ${q(d)})`).join(" ")})`);
  if (mossHomeDenyRead.length > 0) lines.push(`(deny file-read* ${mossHomeDenyRead.map((d) => `(subpath ${q(d)})`).join(" ")})`);
  // 3. Naming folders outside the home (where MOSS names things beyond it): deny non-ASCII names, then allow
  // ASCII names. Inside the home the home deny rules alone: no allow ever reopens a new name there.
  for (const f of [...naming].sort()) {
    lines.push(`(deny file-write* (regex #"^${rx(f)}/[^/]"))`);
    lines.push(`(allow file-write* (regex #"^${rx(f)}/[ -.0-~]+(/|$)"))`);
  }
  // 4. Specific fenced item denies: the rest of denyWrite/denyRead (excluding the MOSS home).
  // These come AFTER naming folder allows so they can't be overridden by them.
  const specificDenyWrite = policy.denyWrite.filter((d) => d !== input.mossHome);
  const specificDenyRead = policy.denyRead.filter((d) => d !== input.mossHome);
  if (specificDenyWrite.length > 0) lines.push(`(deny file-write* ${specificDenyWrite.map(filterOf).join(" ")})`);
  // The links on the way to a fenced item, each under its own name (never resolved): not removed, replaced or made
  // (#392's review). After the naming folders' allows, which would otherwise take a new name there back. A write
  // through one lands at its target, which its item's own deny judges.
  for (const l of policy.holdLinks ?? []) lines.push(`(deny file-write* (literal ${q(l)}))`);
  // Holder folders, every folder between a writable root and a fenced item or a held link (#392's review): a literal
  // deny on each, so none is renamed away and replaced (a rename is a write to the folder itself). After the naming
  // folders' allows, whose ASCII-name allow would otherwise take the folder's own entry back.
  for (const h of holders([...policy.denyWrite, ...(policy.holdLinks ?? [])], writable)) lines.push(`(deny file-write* (literal ${q(h)}))`);
  if (specificDenyRead.length > 0) lines.push(`(deny file-read* ${specificDenyRead.map(filterOf).join(" ")})`);
  if (doors.length > 0) lines.push(`(deny process-exec ${doors.map((d) => `(literal ${q(d)})`).join(" ")})`);
  // 5. The caller's rules (B's contract, `policyAllows`'s order): the home deny above refuses everything under
  // the MOSS home; the caller's own folders below open its own ways back in, and nothing else. Each read-and-write
  // folder reads on itself, reads and writes strictly inside it, and never writes over itself (deleting or moving
  // it stays denied, while moves inside it stay allowed); the bot's own folder reads only.
  const c = input.caller;
  if (c) {
    for (const p of [c.ownOutputs, c.ownScratch, c.ownRoutines, c.ownPluginData, c.ownMemory, ...(c.ownPlugins ?? [])]) {
      if (p === null) continue;
      lines.push(`(allow file-read* (literal ${q(p)}))`);
      lines.push(`(allow file-read* file-write* (regex #"^${rx(p)}/"))`);
      lines.push(`(deny file-write* (literal ${q(p)}))`);
    }
    // A bot's workshop: no `.git` anywhere inside a plugin it built (a planted hook or config runs later, outside).
    for (const p of c.ownPlugins ?? []) lines.push(`(deny file-write* (regex #"^${rx(p)}/(.*/)?\\.git(/|$)"))`);
    if (c.ownBot !== null) lines.push(`(allow file-read* (regex #"^${rx(c.ownBot)}(/|$)"))`);
    // A bot's open access (the owner's ruling of November 9): the whole home read, and inside any bot's scratch folder
    // read and write (the folders themselves never written over); the denies inside come again below.
    if (c.botAccess !== null) {
      lines.push(`(allow file-read* (subpath ${q(c.botAccess.home)}))`);
      // Every BOT's scratch folder, never `_` (a session without a bot's, written only by that session).
      lines.push(`(allow file-read* file-write* (regex #"^${rx(c.botAccess.scratch)}/([^/_][^/]*|_[^/]+)/"))`);
      lines.push(`(deny file-write* (regex #"^${rx(c.botAccess.scratch)}/[^/]+$"))`);
      // …and inside every bot's memory (the owner's amendment), the memory folder itself never written over.
      lines.push(`(allow file-read* file-write* (regex #"^${rx(c.botAccess.bots)}/[^/]+/memory/"))`);
      lines.push(`(deny file-write* (regex #"^${rx(c.botAccess.bots)}/[^/]+/memory$"))`);
    }
    // A deny always wins over an allow (the controller's ruling): any deny strictly inside one of the caller's own
    // folders comes again after its allows, so no allow re-opens it. The denies that hold an own folder (the home,
    // `bots`) aren't repeated: the own folder is carved out of those.
    const own = [c.ownOutputs, c.ownScratch, c.ownRoutines, c.ownPluginData, c.ownMemory, c.ownBot, ...(c.ownPlugins ?? [])].filter((p): p is string => p !== null);
    const readOpen = [...own, ...(c.botAccess === null ? [] : [c.botAccess.home])];
    const writeOpen = [...own, ...(c.botAccess === null ? [] : [c.botAccess.scratch, c.botAccess.bots])];
    // A pattern spells a literal `[` as `[[]` (the runtime's escape): compared as the path it stands for.
    const plain = (d: string) => d.replace(/\[\[\]/g, "[");
    const innerW = policy.denyWrite.filter((d) => writeOpen.some((o) => d !== o && inside(plain(d), o)));
    const innerR = policy.denyRead.filter((d) => readOpen.some((o) => d !== o && inside(plain(d), o)));
    if (innerW.length > 0) lines.push(`(deny file-write* ${innerW.map(filterOf).join(" ")})`);
    if (innerR.length > 0) lines.push(`(deny file-read* ${innerR.map(filterOf).join(" ")})`);
    // Its own live folders (lane XC): every scratch's `home/` is read-denied above; the runner's own scratch's comes
    // back for reads only (writes there stay denied for everyone: nothing it runs swaps or renames a point).
    if (c.ownScratch !== null && policy.denyRead.some((d) => d.endsWith("/scratch/*/home"))) lines.push(`(allow file-read* (regex #"^${rx(c.ownScratch)}/home(/|$)"))`);
  }
  // A hook planted in any repo under the home runs later, outside the sandbox (spec item 1116): refused everywhere
  // under it, after the caller's own allows (a runner's own folders may hold a repo too). Bare repos (`*.git`)
  // match the same way.
  lines.push(`(deny file-write* (regex #"^${rx(input.home)}/.*\\.git/hooks(/|$)"))`);
  // MOSS's empty git template, read-only: `git init` and `git clone` install no hooks from it.
  lines.push(`(allow file-read* (subpath ${q(gitTemplateDir(input.mossHome))}))`);
  // No network (the daemon's socket included); `filtered` comes with the escape floor's ports.
  lines.push("(deny network*)");
  return `${lines.join("\n")}\n`;
}
