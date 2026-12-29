// The Windows sandbox's end (`moss-core sandbox uninstall`): the person's half (nothing set up asks nothing, one prompt else, what is said when it
// isn't taken away), the elevated half (the protected copy brought up to date, its `remove`, then the copy and the logs), and the records that say
// what is MOSS's. Plain rows over folders of this test's own, on any system.
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ELEVATION_DECLINED } from "../../src/fence/win-first-run";
import {
  giveBackCommand, isAccountsProfile, launcherKeyRemoveArgs, launcherStore, markerToRemove, otherOwners, parseLauncherRecord, parseShutFolders, recordsNotSetups, removeAccountProfile, removeEmptyFolders, removeEntriesArgs, removeLauncherStore, runSandboxUninstall, sandboxPlaces, setupThere, shutFoldersArgs, shutFoldersNeeded, takeMarker, UNINSTALL_EXIT, uninstallSandbox,
  type ElevatedUninstallDeps, type PersonUninstallDeps,
} from "../../src/fence/win-uninstall";

const SID = "S-1-5-21-1000-2000-3000-1001", OTHER = "S-1-5-21-1000-2000-3000-1002";
const root = mkdtempSync(join(tmpdir(), "moss-uninstall-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A folder's owner as Windows says it: setup's (Administrators), and a person's own. */
const SETUPS = "O:BAG:SYD:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)", PERSONS = `O:${OTHER}G:SYD:AI(A;OICIID;FA;;;SY)`;

/** A computer: the last app's folder, and what `first-run` made for `owners`. */
function computer(name: string, owners: readonly string[]) {
  const at = join(root, name), pf = join(at, "pf"), pd = join(at, "pd"), install = join(at, "install");
  const put = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  put(join(install, "moss-core.exe"), "new engine");
  put(join(install, "srt-win.exe"), "pinned");
  mkdirSync(pf, { recursive: true });
  mkdirSync(pd, { recursive: true });
  for (const sid of owners) {
    const p = sandboxPlaces(pf, pd, sid);
    put(join(p.copy, "moss-core.exe"), "old engine");
    put(join(p.copy, "srt-win.exe"), "pinned");
    put(p.marker, "{}");
    put(join(p.pool, "a.lock"), "");
    for (const l of p.logs) put(l, "x");
  }
  return { pf, pd, install, places: sandboxPlaces(pf, pd, SID) };
}

describe("the person's half", () => {
  const half = (c: ReturnType<typeof computer>, over: Partial<PersonUninstallDeps> = {}) => {
    const did: string[] = [], said: string[] = [];
    const deps: PersonUninstallDeps = {
      ownerSid: SID, programFiles: c.pf, programData: c.pd, execPath: join(c.install, "moss-core.exe"), finishWith: "C:\\Users\\mo\\.moss\\bin\\daemon\\moss-core.exe", exists: existsSync, sddl: () => SETUPS,
      forget: async () => { did.push("forget"); return 0; }, startElevated: async (plan) => { did.push(plan.args.join(" ")); return 0; }, say: (l) => said.push(l), ...over,
    };
    return { did, said, run: () => uninstallSandbox(deps) };
  };

  test("nothing set up for this person: done, and Windows is asked nothing, though another person has a sandbox", async () => {
    const h = half(computer("none", [OTHER]));
    expect(await h.run()).toBe(UNINSTALL_EXIT.GONE);
    expect(h.did).toEqual([]);
  });
  test("a sandbox set up: the person's grants are let go of first, then one prompt for this install's engine, with the person's SID", async () => {
    const h = half(computer("one", [SID]));
    expect(await h.run()).toBe(UNINSTALL_EXIT.GONE);
    expect(h.did).toEqual(["forget", `sandbox uninstall --owner ${SID}`]);
  });
  test("records MOSS's setup did not write, and no protected copy: no sandbox is set up, Windows is asked nothing; an owner Windows doesn't tell is asked about", async () => {
    const c = computer("persons", [SID]);
    rmSync(c.places.copies, { recursive: true });
    const h = half(c, { sddl: () => PERSONS });
    expect(await h.run()).toBe(UNINSTALL_EXIT.GONE);
    expect(h.did).toEqual([]);
    const unread = half(c, { sddl: () => null });
    await unread.run();
    expect(unread.did).toHaveLength(2);
  });
  test("a No to the prompt, or a removal that failed: what is left is named, with the command that removes it", async () => {
    for (const [code, why] of [[ELEVATION_DECLINED, "answered No"], [1, "didn't finish (exit 1)"]] as const) {
      const c = computer(`no-${code}`, [SID]);
      const h = half(c, { startElevated: async () => code });
      expect(await h.run()).toBe(UNINSTALL_EXIT.STAYS);
      const last = h.said.at(-1)!;
      for (const part of [why, "moss-sb-", "MOSS Sandbox Reset", "MOSS Sandbox Reap", c.places.copy, c.places.records, '"C:\\Users\\mo\\.moss\\bin\\daemon\\moss-core.exe" sandbox uninstall']) expect(last).toContain(part);
    }
  });
  test("a folder of records that no longer belongs to the administrators: the command that gives it back, then the one that removes the sandbox", async () => {
    const c = computer("given", [SID]);
    const h = half(c, { startElevated: async () => UNINSTALL_EXIT.OWNER, readLog: () => "why\r\n" });
    expect(await h.run()).toBe(UNINSTALL_EXIT.OWNER);
    expect(h.said[0]).toBe("why");
    expect(h.said).toHaveLength(2);
    const [back, remove] = [h.said[1]!.indexOf(giveBackCommand(c.places.records)), h.said[1]!.indexOf('moss-core.exe" sandbox uninstall')];
    expect(back).toBeGreaterThan(0);
    expect(remove).toBeGreaterThan(back);
  });
  test("what the elevated half said is all that is said when it is done: one sentence, no second one", async () => {
    const h = half(computer("said", [SID]), { startElevated: async () => UNINSTALL_EXIT.GONE, readLog: () => "one sentence\r\n" });
    await h.run();
    expect(h.said).toEqual(["one sentence"]);
  });
  test("files that couldn't be deleted are the elevated half's to name: its lines are said here", async () => {
    const h = half(computer("files", [SID]), { startElevated: async () => UNINSTALL_EXIT.FILES, readLog: () => "one line\r\nthese are left: X\r\n" });
    expect(await h.run()).toBe(UNINSTALL_EXIT.FILES);
    expect(h.said).toEqual(["one line", "these are left: X"]);
  });
});

describe("the elevated half", () => {
  const half = (c: ReturnType<typeof computer>, over: Partial<ElevatedUninstallDeps> = {}) => {
    const ran: string[] = [], said: string[] = [];
    const deps: ElevatedUninstallDeps = {
      elevated: async () => true, selfPath: join(c.install, "moss-core.exe"), programFiles: c.pf, programData: c.pd, sddl: () => SETUPS,
      problemOf: (p) => { try { return readFileSync(p, "utf8") === "pinned" ? null : "not the pinned launcher"; } catch { return "missing"; } },
      // What the real `sandbox remove` takes: this person's marker and pool state.
      runRemove: async (engine) => { ran.push(readFileSync(engine, "utf8")); rmSync(c.places.marker); rmSync(c.places.pool, { recursive: true }); return 0; },
      say: (l) => said.push(l), ...over,
    };
    return { ran, said, run: (args = ["--owner", SID]) => runSandboxUninstall(args, deps) };
  };

  test("this install's engine removes the sandbox from the protected copy; then the copy, the logs and every empty folder are gone", async () => {
    const c = computer("gone", [SID]);
    const h = half(c);
    expect(await h.run()).toBe(UNINSTALL_EXIT.GONE);
    expect(h.ran).toEqual(["new engine"]);
    expect([readdirSync(c.pf), readdirSync(c.pd)]).toEqual([[], []]);
  });
  test("another person's setup on the same computer keeps every file", async () => {
    const c = computer("two", [SID, OTHER]);
    expect(await half(c).run()).toBe(UNINSTALL_EXIT.GONE);
    const p = sandboxPlaces(c.pf, c.pd, OTHER);
    expect(setupThere(p)).toEqual([p.copy, p.marker, p.pool, ...p.logs]);
    expect(readdirSync(p.copy).sort()).toEqual(["moss-core.exe", "srt-win.exe"]);
    expect(setupThere(c.places)).toEqual([]);
  });
  test("a removal that failed keeps the protected copy and the records: it is run again later", async () => {
    const c = computer("failed", [SID]);
    expect(await half(c, { runRemove: async () => 1 }).run()).toBe(UNINSTALL_EXIT.STAYS);
    expect(setupThere(c.places)).toEqual([c.places.copy, c.places.marker, c.places.pool, ...c.places.logs]);
  });
  test("a file MOSS didn't put in the copy's folder stays, and is named", async () => {
    const c = computer("foreign", [SID]);
    writeFileSync(join(c.places.copy, "winfsp-2.2.26323.msi"), "the mount's installer, MOSS's too");
    writeFileSync(join(c.places.copy, "notes.txt"), "somebody's");
    const h = half(c);
    expect(await h.run()).toBe(UNINSTALL_EXIT.FILES);
    expect(readdirSync(c.places.copy)).toEqual(["notes.txt"]);
    expect(h.said.at(-1)).toContain(c.places.copy);
  });
  test("a record MOSS's setup did not write is not acted on: nothing runs, no protected copy is made and every file stays", async () => {
    for (const at of ["records", "markers", "pool", "own"] as const) {
      const c = computer(`foreign-${at}`, [SID]);
      rmSync(c.places.copies, { recursive: true });
      const theirs = at === "records" ? c.places.records : at === "own" ? c.places.pool : join(c.places.records, at);
      const h = half(c, { sddl: (p) => (p === theirs ? PERSONS : SETUPS) });
      expect(await h.run()).toBe(UNINSTALL_EXIT.GONE);
      expect(h.ran).toEqual([]);
      expect(h.said).toHaveLength(1);
      expect(h.said[0]).toContain(theirs);
      expect(h.said[0]).toContain("no sandbox is set up");
      expect(existsSync(c.places.copy)).toBe(false);
      expect(setupThere(c.places)).toEqual([c.places.marker, c.places.pool, ...c.places.logs]);
    }
    // With a protected copy there, it is said that something is left, and why.
    const c = computer("foreign-copy", [SID]);
    const h = half(c, { sddl: () => PERSONS });
    expect(await h.run()).toBe(UNINSTALL_EXIT.OWNER);
    expect(h.said).toHaveLength(1);
    expect(h.said[0]).toContain(`nothing was removed: ${c.places.records} doesn't belong to Windows' administrators any more`);
    expect(h.ran).toEqual([]);
    expect(readFileSync(join(c.places.copy, "moss-core.exe"), "utf8")).toBe("old engine");
  });
  test("an owner Windows doesn't tell: nothing is removed, and the sentence says just that, not that the folder is somebody else's", async () => {
    for (const copy of [true, false]) {
      const c = computer(`untold-${copy}`, [SID]);
      if (!copy) rmSync(c.places.copies, { recursive: true });
      const h = half(c, { sddl: () => null });
      expect(await h.run()).toBe(UNINSTALL_EXIT.STAYS);
      expect(h.ran).toEqual([]);
      expect(h.said).toEqual([`sandbox uninstall: nothing was removed: Windows didn't say whom ${c.places.records} belongs to, so MOSS doesn't use what is in it; try again in a moment`]);
      expect(existsSync(c.places.marker)).toBe(true);
    }
  });
  test("nothing set up: done, and no protected copy is made", async () => {
    const c = computer("empty", []);
    expect(await half(c).run()).toBe(UNINSTALL_EXIT.GONE);
    expect([readdirSync(c.pf), readdirSync(c.pd)]).toEqual([[], []]);
  });
  test("not elevated: exit 2; no SID: refused; nothing changed either time", async () => {
    const c = computer("refused", [SID]);
    expect(await half(c, { elevated: async () => false }).run()).toBe(2);
    expect(await half(c).run([])).toBe(UNINSTALL_EXIT.STAYS);
    expect(await half(c).run(["--owner", "somebody"])).toBe(UNINSTALL_EXIT.STAYS);
    expect(readFileSync(join(c.places.copy, "moss-core.exe"), "utf8")).toBe("old engine");
  });
  test("an install without the pinned launcher leaves the copy as it is and runs it", async () => {
    const c = computer("older", [SID]);
    writeFileSync(join(c.install, "srt-win.exe"), "another");
    const h = half(c);
    expect(await h.run()).toBe(UNINSTALL_EXIT.GONE);
    expect(h.ran).toEqual(["old engine"]);
  });
});

describe("whose it is", () => {
  test("setup's folders are Administrators' or SYSTEM's; one that isn't there is no matter", () => {
    const { places } = computer("owned", [SID]);
    for (const o of ["O:BAG:SYD:P", "O:SYG:SYD:P", "O:S-1-5-32-544G:SYD:P", "O:S-1-5-18D:P"]) expect(recordsNotSetups(places, { sddl: () => o })).toBeUndefined();
    for (const o of [PERSONS, "O:LAG:SYD:P", "O:BUG:SYD:P"]) expect(recordsNotSetups(places, { sddl: () => o })).toEqual({ path: places.records, why: "another" });
    expect(recordsNotSetups(places, { sddl: () => null })).toEqual({ path: places.records, why: "unread" });
    expect(recordsNotSetups(computer("bare", []).places, { sddl: () => PERSONS })).toBeUndefined();
  });
  test("a profile that is not a sandbox account's is not deleted", async () => {
    const principal = "moss-sb-0a1b2c-1";
    for (const root of ["C:\\Users\\moss-sb-0a1b2c-1", "C:\\Users\\MOSS-SB-0A1B2C-1.DESKTOP", "D:\\Users\\moss-sb-0a1b2c-1.DESKTOP.000"]) expect(isAccountsProfile(root, principal)).toBe(true);
    const others = ["C:\\Users\\mo", "C:\\Users\\TEMP", "C:\\Users\\moss-sb-0a1b2c-12", "C:\\Users\\moss-sb-0a1b2c-2", "C:\\Users\\moss-sb-0a1b2c-1\\Documents"];
    const ran: string[] = [];
    const run = async (argv: readonly string[]) => { ran.push(argv.join(" ")); return { code: 1 }; };
    for (const root of others) expect(await removeAccountProfile({ principal, sid: OTHER, root, live: true, run })).toBe("kept");
    expect(isAccountsProfile("C:\\Users\\mo", "mo")).toBe(false);
    // An entry with no folder, known only by the SID in the record.
    expect(await removeAccountProfile({ principal, sid: OTHER, root: null, live: false, run })).toBe("kept");
    expect(ran).toEqual([]);
    // The account's own: as Windows deletes one, else by hand.
    expect(await removeAccountProfile({ principal, sid: OTHER, root: `C:\\Users\\${principal}`, live: false, run: async () => ({ code: 0 }) })).toBe("deleted");
    expect(await removeAccountProfile({ principal, sid: OTHER, root: `C:\\Users\\${principal}`, live: true, run })).toBe("by hand");
    expect(ran).toHaveLength(4);
  });
  test("a removal that stopped part way: its next run still knows the SID of every account, the ones already gone too", async () => {
    const { places } = computer("stopped", [SID]);
    const members = [1, 2].map((n) => ({ principal: `moss-sb-0a1b2c-${n}`, principalSid: `S-1-5-21-1-2-3-${n}`, sublayer: `g${n}` }));
    writeFileSync(places.marker, JSON.stringify({ version: 2, ownerSid: SID, members }));
    await takeMarker(places.marker, places.pool, await markerToRemove(places.marker, places.pool));
    expect(existsSync(places.marker)).toBe(false);
    const next = await markerToRemove(places.marker, places.pool);
    expect(next.marker?.members).toEqual(members);
    expect(next.earlier).toEqual([]);
    // And once more; with nothing kept there is nothing to know.
    await takeMarker(places.marker, places.pool, next);
    expect((await markerToRemove(places.marker, places.pool)).marker?.ownerSid).toBe(SID);
    rmSync(places.pool, { recursive: true });
    expect(await markerToRemove(places.marker, places.pool)).toEqual({ marker: null, earlier: [], shut: [] });
  });
  test("the launcher's list of shut system folders is kept with it: a removal cut while the list is empty has it at its next run, and after a new setup", async () => {
    const { places } = computer("cut", [SID]);
    const marker = JSON.stringify({ version: 2, ownerSid: SID, members: [{ principal: "moss-sb-0a1b2c-1", principalSid: "S-1-5-21-1-2-3-1", sublayer: "g" }] });
    const shut = ["C:\\ProgramData", "C:\\Windows\\Temp"];
    writeFileSync(places.marker, marker);
    await takeMarker(places.marker, places.pool, { ...(await markerToRemove(places.marker, places.pool)), shut });
    expect((await markerToRemove(places.marker, places.pool)).shut).toEqual(shut);
    writeFileSync(places.marker, marker);
    expect((await markerToRemove(places.marker, places.pool)).shut).toEqual(shut);
  });
  test("the record is replaced whole: while the new one can't be written, the old one and the marker stay as they were", async () => {
    const { places } = computer("whole", [SID]);
    const members = [{ principal: "moss-sb-0a1b2c-1", principalSid: "S-1-5-21-1-2-3-1", sublayer: "g" }];
    const marker = JSON.stringify({ version: 2, ownerSid: SID, members });
    writeFileSync(places.marker, marker);
    await takeMarker(places.marker, places.pool, await markerToRemove(places.marker, places.pool));
    const record = readFileSync(join(places.pool, "removing.json"), "utf8");
    expect(readdirSync(places.pool)).not.toContain("removing.json.new");
    writeFileSync(places.marker, marker);
    mkdirSync(join(places.pool, "removing.json.new"));
    await expect(takeMarker(places.marker, places.pool, { ...(await markerToRemove(places.marker, places.pool)), shut: ["C:\\x"] })).rejects.toThrow();
    expect(readFileSync(join(places.pool, "removing.json"), "utf8")).toBe(record);
    expect(existsSync(places.marker)).toBe(true);
  });
  test("the command that gives the folder back doesn't go through a link in it", () => {
    expect(giveBackCommand("C:\\ProgramData\\MOSS Sandbox")).toBe('takeown /a /r /skipsl /f "C:\\ProgramData\\MOSS Sandbox"');
  });
  test("a removal that stopped part way, then a new setup: its removal takes the first accounts' SIDs too, through another stop as well", async () => {
    const { places } = computer("again", [SID]);
    const setup = (sids: readonly number[]) => ({ version: 2, ownerSid: SID, members: sids.map((n, i) => ({ principal: `moss-sb-0a1b2c-${i + 1}`, principalSid: `S-1-5-21-1-2-3-${n}`, sublayer: `g${i}` })) });
    const sids = (ms: readonly { principalSid: string | null }[] | undefined) => ms?.map((m) => m.principalSid);
    const stopped = async () => takeMarker(places.marker, places.pool, await markerToRemove(places.marker, places.pool));
    writeFileSync(places.marker, JSON.stringify(setup([1, 2])));
    await stopped();
    // The first account was made anew; the second was still there and is the same.
    writeFileSync(places.marker, JSON.stringify(setup([11, 2])));
    let r = await markerToRemove(places.marker, places.pool);
    expect([sids(r.marker?.members), sids(r.earlier)]).toEqual([["S-1-5-21-1-2-3-11", "S-1-5-21-1-2-3-2"], ["S-1-5-21-1-2-3-1"]]);
    await stopped();
    r = await markerToRemove(places.marker, places.pool);
    expect([sids(r.marker?.members), sids(r.earlier)]).toEqual([["S-1-5-21-1-2-3-11", "S-1-5-21-1-2-3-2"], ["S-1-5-21-1-2-3-1"]]);
    writeFileSync(places.marker, JSON.stringify(setup([21, 22])));
    r = await markerToRemove(places.marker, places.pool);
    expect(sids(r.earlier)?.sort()).toEqual(["S-1-5-21-1-2-3-1", "S-1-5-21-1-2-3-11", "S-1-5-21-1-2-3-2"]);
  });
  test("other people's setups are told by their records alone", () => {
    expect(otherOwners([`${SID}.json`, `${OTHER}.json`, "notes.txt", "S-1-x.json"], SID)).toEqual([OTHER]);
    expect(otherOwners([`${SID.toLowerCase()}.json`], SID)).toEqual([]);
  });
  test("the launcher's own key and folder are MOSS's only where setup's record says so", () => {
    expect(parseLauncherRecord(`{"key":true,"folder":false,"stores":["${SID}"]}`)).toEqual({ key: true, folder: false, stores: [SID] });
    for (const t of [null, "", "{}", "[]", '{"key":"yes","stores":"all"}']) expect(parseLauncherRecord(t)).toEqual({ key: false, folder: false, stores: [] });
  });
  test("the key's removal looks for anything kept in it first", () => {
    const script = Buffer.from(launcherKeyRemoveArgs().at(-1)!, "base64").toString("utf16le");
    expect(script.indexOf("exit 5")).toBeLessThan(script.indexOf("Remove-Item"));
    expect(script).toContain("Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\sandbox-runtime");
  });
  test("the launcher's list of shut system folders is read and given back whole", () => {
    const out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\sandbox-runtime\r\n    AmbientDenies    REG_MULTI_SZ    C:\\ProgramData\\0C:\\Users\\Public\\0C:\\Windows\\Temp\r\n\r\n";
    const folders = ["C:\\ProgramData", "C:\\Users\\Public", "C:\\Windows\\Temp"];
    expect(parseShutFolders(out)).toEqual(folders);
    expect(shutFoldersArgs(folders)).toContain("C:\\ProgramData\\0C:\\Users\\Public\\0C:\\Windows\\Temp");
    expect(parseShutFolders("ERROR: The system was unable to find the specified registry key or value.")).toEqual([]);
    expect(parseShutFolders("    AmbientDenies    REG_MULTI_SZ    \r\n")).toEqual([]);
  });
  test("a removal that stopped part way keeps the list for its next run, and another person's accounts keep it too; else it isn't given back", () => {
    const shut = ["C:\\ProgramData"];
    expect(shutFoldersNeeded({ shut, stopped: true, others: 0 })).toBe(true);
    expect(shutFoldersNeeded({ shut, stopped: false, others: 1 })).toBe(true);
    expect(shutFoldersNeeded({ shut, stopped: false, others: 0 })).toBe(false);
    expect(shutFoldersNeeded({ shut: [], stopped: true, others: 1 })).toBe(false);
  });
  test("the launcher's notes go when nothing is noted in them; with a note, or a file that isn't the launcher's, they stay", async () => {
    const store = (name: string, note?: string): string => {
      const d = launcherStore(join(root, name));
      mkdirSync(d, { recursive: true });
      const db = new Database(join(d, "state.db"));
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE brokers (pid INTEGER); CREATE TABLE kept (canonical_path TEXT)");
      if (note !== undefined) db.query("INSERT INTO kept VALUES (?)").run(note);
      db.close();
      writeFileSync(join(d, ".acl-init.lock"), "");
      return d;
    };
    const empty = store("empty"), used = store("used", `\\\\?\\${root}`), more = store("more"), gone = store("gone", `\\\\?\\${join(root, "removed-app")}`);
    writeFileSync(join(more, "other.txt"), "x");
    expect(await removeLauncherStore(empty)).toBeUndefined();
    expect(existsSync(empty)).toBe(false);
    // A note on a folder that was removed since holds nothing.
    expect(await removeLauncherStore(gone)).toBeUndefined();
    expect(existsSync(gone)).toBe(false);
    expect(await removeLauncherStore(used)).toBe("something is noted in it (kept)");
    expect(readdirSync(used)).toContain("state.db");
    expect(await removeLauncherStore(more)).toBe("there are other files in it");
    expect(readdirSync(more)).toEqual(["other.txt"]);
    expect(await removeLauncherStore(join(root, "never"))).toBeUndefined();
  });
  test("entries of accounts that are gone come off by their SIDs alone; anything else is refused", () => {
    const script = Buffer.from(removeEntriesArgs(["C:\\Users\\O'Hara\\Startup"], [SID, OTHER]).at(-1)!, "base64").toString("utf16le");
    expect(script).toContain("'C:\\Users\\O''Hara\\Startup'");
    expect(script).toContain(`@('${SID}','${OTHER}')`);
    // Setup's denies alone: an entry that gives something isn't setup's.
    expect(script).toContain("AccessControlType -eq 'Deny'");
    expect(() => removeEntriesArgs(["C:\\x"], ["Users"])).toThrow("not a SID");
  });
  test("a folder with something in it is never removed", () => {
    const d = join(root, "folders");
    mkdirSync(join(d, "empty"), { recursive: true });
    mkdirSync(join(d, "full"));
    writeFileSync(join(d, "full", "f"), "x");
    expect(removeEmptyFolders([join(d, "empty"), join(d, "full"), join(d, "missing")])).toEqual([join(d, "full")]);
    expect(readdirSync(d)).toEqual(["full"]);
  });
});
