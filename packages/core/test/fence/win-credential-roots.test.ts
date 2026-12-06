// A write root on Windows never holds a credential name (lane PW, the fully automatic level): the folders that can hold
// one are written out by their entries, down to the name, and the name is never a root.
import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { credentialPlaces, droppedRootsNoteWin, homeTopRefusalNote, noLinkOnTheWay, runLaterFolders, standingDenies, SRT_WIN_PROTECTED, WIN_ROOTS_MAX, withoutCredentialHolders } from "../../src/fence/win-credential-roots";
import { readRootsRecord, windowsRoots, windowsRootsRecordPath, writeRootsRecord } from "../../src/fence/win-fenced";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SRT_WIN_COMMIT } from "../../src/fence/win-sandbox";

const HOME = "C:\\Users\\me";
type Kind = "folder" | "file" | "link" | "other";
/** A fake tree: folded path to its entries. */
function tree(entries: Record<string, Record<string, Kind>>) {
  const map = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]));
  return (dir: string) => { const e = map.get(dir.toLowerCase()); return e === undefined ? undefined : Object.entries(e).map(([name, kind]) => ({ name, kind })); };
}
const places = credentialPlaces(HOME);
const j = (...p: string[]) => win32.join(HOME, ...p);

describe("withoutCredentialHolders", () => {
  test("the credential places include every CREDENTIAL_FILES name under the home", () => {
    for (const rel of [".cargo\\credentials", ".cargo\\credentials.toml", ".docker\\config.json", ".config\\gh", ".config\\git\\credentials", ".npmrc", ".netrc", ".local\\share\\uv\\credentials", ".bun\\install\\credentials", ".ssh", ".aws"]) {
      expect(places.map((p) => p.toLowerCase())).toContain(j(rel).toLowerCase());
    }
  });

  test("~\\.cargo as a root: written out by its entries, the credential names never roots (existing or not)", () => {
    const list = tree({ [j(".cargo")]: { registry: "folder", bin: "folder", "config.toml": "file", credentials: "file", "credentials.toml": "file" } });
    // Folder roots only (the Windows reviewer's ruling 2): .cargo's own files are never roots.
    expect(withoutCredentialHolders([j(".cargo")], places, { list })).toEqual([j(".cargo", "registry"), j(".cargo", "bin")]);
    // An empty .cargo: no root at all (a credentials file made later is under no root).
    expect(withoutCredentialHolders([j(".cargo")], places, { list: tree({ [j(".cargo")]: {} }) })).toEqual([]);
  });

  test("deeper holders (.config\\git\\credentials, .local\\share\\uv\\credentials) are written out level by level; links are never roots", () => {
    const list = tree({
      [j(".config")]: { git: "folder", gh: "folder", nvim: "folder", "settings.json": "file", lnk: "link" },
      [j(".config", "git")]: { config: "file", credentials: "file", ignore: "file" },
      [j(".local")]: { share: "folder", state: "folder" },
      [j(".local", "share")]: { uv: "folder", fonts: "folder" },
      [j(".local", "share", "uv")]: { python: "folder", credentials: "folder" },
    });
    expect(withoutCredentialHolders([j(".config"), j(".local")], places, { list }).sort()).toEqual([
      j(".config", "nvim"), j(".local", "share", "fonts"), j(".local", "share", "uv", "python"), j(".local", "state"),
    ].sort());
  });

  test("a root at or inside a credential name is dropped; one that holds none is kept untouched (never listed)", () => {
    const list = () => { throw new Error("listed"); };
    expect(withoutCredentialHolders([j(".npmrc"), j(".ssh"), j(".aws", "x"), j("Documents"), "D:\\work"], places, { list })).toEqual([j("Documents"), "D:\\work"]);
  });

  test("a holder that can't be read is no root (fails closed)", () => {
    expect(withoutCredentialHolders([j(".docker")], places, { list: () => undefined })).toEqual([]);
  });

  test("windowsRoots applies it: the fully automatic level's home entries never hold a credential name", () => {
    const list = tree({
      [HOME]: { ".cargo": "folder", ".docker": "folder", Projects: "folder", ".npmrc": "file", "NTUSER.DAT": "file", "ntuser.ini": "file" },
      [j(".cargo")]: { registry: "folder", credentials: "file" }, [j(".docker")]: {},
    });
    const o = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list };
    // Run 46572056795's roots, in part: the home's own files (its registry hive) are never roots either.
    expect(windowsRoots([j(".cargo"), j(".docker"), j("Projects"), j(".npmrc"), j("NTUSER.DAT"), j("ntuser.ini")], o)).toEqual([j(".cargo", "registry"), j("Projects")]);
  });

  test("another MOSS home, named anything in the home, is never a write root; a folder that holds it is written out by its entries", () => {
    const list = tree({ [HOME]: { "second-home": "folder", Projects: "folder", Stuff: "folder" }, [j("Stuff")]: { "moss-b": "folder", notes: "folder" }, [j("Stuff", "moss-b")]: { run: "folder" }, [j("Stuff", "notes")]: {} });
    const o = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list, excluded: [j("second-home"), j("Stuff", "moss-b")] };
    expect(windowsRoots([j("second-home"), j("Projects"), j("Stuff")], o)).toEqual([j("Projects"), j("Stuff", "notes")]);
  });

  test("no root is a run-later folder nor inside one (.config\\git, .config\\fish, .vim, git's own hooks folder); a root that holds one stays whole, with a standing deny on each that exists", () => {
    const later = runLaterFolders(HOME, { gitDirs: [j("dev", "hooks")] });
    for (const rel of [".config\\git", ".config\\fish", ".config\\nvim", ".config\\zsh", ".bashrc.d", ".vim", "bin", ".local\\bin", ".cargo\\bin", "Documents\\PowerShell", "Documents\\WindowsPowerShell", "dev\\hooks"]) {
      expect(later.map((p) => p.toLowerCase())).toContain(j(rel).toLowerCase());
    }
    // Only folders: the run-later FILES (.bashrc, .gitconfig, .ssh\\config) are no part of it.
    expect(later.map((p) => p.toLowerCase())).not.toContain(j(".bashrc").toLowerCase());
    const list = tree({
      [HOME]: { ".config": "folder", Documents: "folder", dev: "folder", ".vim": "folder" },
      [j(".config")]: { git: "folder", fish: "folder", htop: "folder" },
      [j(".config", "git")]: { hooks: "folder", config: "file" },
    });
    const base = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list, lstat: () => undefined };
    // Documents and dev stay whole roots; the run-later folders themselves, and what is inside them, are none.
    const got = windowsRoots([j(".config"), j("Documents"), j("dev"), j(".vim"), j(".config", "git", "hooks"), j(".config", "fish"), j("Documents", "PowerShell", "Modules")], { ...base, runLater: later });
    expect(got).toEqual([j(".config", "htop"), j("Documents"), j("dev")]);
    // The default is the shared list without extras: Documents whole, its PowerShell folder no root.
    expect(windowsRoots([j("Documents"), j("Documents", "WindowsPowerShell")], base)).toEqual([j("Documents")]);
    // The standing denies: each run-later folder that exists as a plain folder strictly under a root; a missing one,
    // a link, or one under no root is not one.
    const exists = new Set([j("Documents", "PowerShell"), j("dev", "hooks"), j(".config", "git"), j("Documents"), j("dev")].map((p) => p.toLowerCase()));
    const linked = j("Documents", "WindowsPowerShell").toLowerCase();
    const lstat = (p: string) => (p.toLowerCase() === linked ? { isSymbolicLink: () => true, isDirectory: () => false }
      : exists.has(p.toLowerCase()) ? { isSymbolicLink: () => false, isDirectory: () => true } : undefined);
    expect(standingDenies([j("Documents"), j("dev"), j(".config", "htop")], later, lstat)).toEqual([j("Documents", "PowerShell"), j("dev", "hooks")]);
  });

  test("no root is a link or reached through one: a junction at the home's top pointing at .ssh is dropped, as is a root under a linked folder", () => {
    // What lstat says (folded path): the links; anything else a plain folder; `gone` missing; `shut` unreadable.
    const links = new Set([j("ssh-link"), j("work")].map((p) => p.toLowerCase()));
    const lstat = (p: string) => {
      const k = p.toLowerCase();
      if (k === j("shut").toLowerCase()) throw new Error("EACCES");
      if (k.startsWith(j("gone").toLowerCase())) return undefined;
      return { isSymbolicLink: () => links.has(k) };
    };
    expect(noLinkOnTheWay(j("ssh-link"), lstat)).toBe(false);
    expect(noLinkOnTheWay(j("work", "app"), lstat)).toBe(false);
    expect(noLinkOnTheWay(j("Projects", "app"), lstat)).toBe(true);
    // A part not there yet is no link; one that can't be read fails closed.
    expect(noLinkOnTheWay(j("gone", "new"), lstat)).toBe(true);
    expect(noLinkOnTheWay(j("shut", "x"), lstat)).toBe(false);
    // The volume's root is never judged; a trailing separator changes nothing.
    expect(noLinkOnTheWay("C:\\", lstat)).toBe(true);
    expect(noLinkOnTheWay(`${j("ssh-link")}\\`, lstat)).toBe(false);
    // windowsRoots drops them even when the home's listing (taken earlier) called the junction a folder.
    const list = tree({ [HOME]: { "ssh-link": "folder", work: "folder", Projects: "folder", ".ssh": "folder" } });
    const o = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list, lstat };
    expect(windowsRoots([j("ssh-link"), j("work", "app"), j("Projects"), j(".ssh")], o)).toEqual([j("Projects")]);
  });

  test("srt-win's own list is in: its dot-folders, its files under them, the registry hive by pattern", () => {
    // Read from srt-win's source at this pin: a new pin reads BUILT_IN again (this line fails until then).
    expect(SRT_WIN_COMMIT).toBe("c40cf14a65d025e3cd27f071f13a73c12b3b1f92");
    for (const rel of [".netlify", ".vercel", ".wrangler", ".claude", ".config\\configstore", ".pulumi\\credentials.json", "NTUSER.DAT*", "AppData\\Local\\sandbox-runtime"]) expect(SRT_WIN_PROTECTED).toContain(rel);
    const list = tree({ [j(".pulumi")]: { plugins: "folder", "credentials.json": "file" }, [j(".config")]: { configstore: "folder", nvim: "folder" } });
    expect(withoutCredentialHolders([j(".pulumi"), j(".config"), j(".netlify"), j("NTUSER.DAT.LOG1")], places, { list })).toEqual([j(".pulumi", "plugins"), j(".config", "nvim")]);
    // The fence's own exclusions join them (srt-win keeps each recorded once granted).
    const extra = credentialPlaces(HOME, [j("work", "secret.env")]);
    expect(withoutCredentialHolders([j("work")], extra, { list: tree({ [j("work")]: { "secret.env": "file", src: "folder" } }) })).toEqual([j("work", "src")]);
  });

  test("AppData is never a root, nor anything in it but the command's own temp folders; the home unreadable: no top-level root", () => {
    const list = tree({ [HOME]: { AppData: "folder", Projects: "folder", ".cargo": "folder" }, [j(".cargo")]: { bin: "folder" } });
    const o = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list, keep: [j(".moss")] };
    expect(windowsRoots([j("AppData", "Roaming"), j("AppData", "Roaming", "npm"), j("AppData", "LocalLow"), j("AppData", "Local", "Temp", "peer-1"), j("Projects"), j(".moss", "scratch", "b")], o))
      .toEqual([j("AppData", "Local", "Temp", "peer-1"), j("Projects"), j(".moss", "scratch", "b")]);
    // The home can't be listed: no root at its top (its own places stay).
    const blind = { ...o, list: (d: string) => (d.toLowerCase() === HOME.toLowerCase() ? undefined : list(d)) };
    expect(windowsRoots([j("Projects"), j(".cargo"), j("Projects", "app"), j(".moss", "scratch", "b")], blind)).toEqual([j("Projects", "app"), j(".moss", "scratch", "b")]);
  });

  test("at most WIN_ROOTS_MAX roots: the session's own kept first, the rest in order, what is left out returned and said", () => {
    const many = Array.from({ length: 70 }, (_, i) => j(".config", `app${String(i).padStart(2, "0")}`));
    const list = tree({ [HOME]: { ".config": "folder" }, [j(".config")]: { gh: "folder", ...Object.fromEntries(many.map((m) => [win32.basename(m), "folder" as const])) } });
    const dropped: string[] = [];
    const o = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list, keep: [j(".moss")], dropped };
    const got = windowsRoots([j(".moss", "scratch", "b"), j(".config"), j("AppData", "Local", "Temp")], o);
    expect(WIN_ROOTS_MAX).toBe(64);
    expect(got.length).toBe(64);
    expect(got).toContain(j(".moss", "scratch", "b"));
    expect(got).toContain(o.sessionTemp);
    expect(dropped).toEqual(many.slice(62));
    expect(droppedRootsNoteWin(dropped, HOME)).toBe(`moss: 8 folder(s) weren't writable for this command (more than 64 write roots): ~\\.config\\app62, ~\\.config\\app63, ~\\.config\\app64, ~\\.config\\app65, ~\\.config\\app66, …. Run it in one of them, or ask to run it outside the sandbox.\n`);
    expect(droppedRootsNoteWin([], HOME)).toBeNull();
  });

  test("a refused write at the home's top or in AppData gets one line saying why; one inside a root or a credential folder doesn't", () => {
    const roots = [j("Documents"), j(".cargo", "bin")];
    const note = "moss: at this level a command writes inside the home's existing folders, never at the home's top or in its AppData; work inside an existing folder, or ask to run this command outside the sandbox.\n";
    expect(homeTopRefusalNote("/usr/bin/bash: line 1: C:/Users/me/new.txt: Permission denied", HOME, roots)).toBe(note);
    expect(homeTopRefusalNote("mkdir: cannot create directory 'C:/Users/me/newdir': Permission denied", HOME, roots)).toBe(note);
    expect(homeTopRefusalNote("Access to the path 'C:\\Users\\me\\AppData\\Roaming\\x.json' is denied.", HOME, roots)).toBe(note);
    expect(homeTopRefusalNote("bash: C:/Users/me/.cargo/credentials: Permission denied", HOME, roots)).toBeNull();
    expect(homeTopRefusalNote("bash: C:/Users/me/Documents: Permission denied", HOME, roots)).toBeNull();
    expect(homeTopRefusalNote("ok", HOME, roots)).toBeNull();
  });

  test("this MOSS home's record of the person's-folder roots: added before a grant, pruned as each is forgotten, never another home's", () => {
    const a = mkdtempSync(join(tmpdir(), "moss-roots-a-"));
    const b = mkdtempSync(join(tmpdir(), "moss-roots-b-"));
    try {
      expect(readRootsRecord(a)).toEqual([]);
      expect(writeRootsRecord(a, [j("Documents"), j("Desktop"), j("documents")])).toBe(true);
      expect(readRootsRecord(a)).toEqual([j("Documents"), j("Desktop")]);
      expect(readRootsRecord(b)).toEqual([]);
      expect(writeRootsRecord(a, [], [j("DOCUMENTS")])).toBe(true);
      expect(readRootsRecord(a)).toEqual([j("Desktop")]);
      // A damaged record reads as empty (nothing forgotten that isn't named).
      writeFileSync(windowsRootsRecordPath(a), "{not json");
      expect(readRootsRecord(a)).toEqual([]);
    } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
  });
});
