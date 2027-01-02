// A save over a picked file (`grant:`, what Save as gives an editor) that is open elsewhere on Windows: held for a moment it is waited for,
// held for long it is said so, one that may not be written is refused at once, and the next save tries again. The first rows give the system's
// answers by a stand-in, so they run everywhere; the last ones are Windows' own, with a second process that has the file open (the
// `tree · windows-latest` job runs this folder).
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesApiRoutes } from "../../src/computers/api";
import { grantFiles, PluginGrants } from "../../src/fence/plugin-grants";
import { inUseSaid, InUse, whileHeld, type HeldIo } from "../../src/files-pieced/held";
import { PiecedWrites } from "../../src/files-pieced/pieced";
import { isTransientRenameError, renameRetryDelays } from "../../src/platform/rename-retry";
import { LocalHolder } from "../../src/tree/holder";
import type { CoreTree } from "../../src/tree/tree";
import { holdOpen } from "./held-open";

const winTest = process.platform === "win32" ? test : test.skip;
const SAVE = "grant:22222222-2222-4222-8222-222222222222";
const who = { pluginId: "office", caller: { kind: "plugin" as const, pluginId: "office" } };
const user = { as: { kind: "user", client: "app" } } as const;
const TODAY = "Key-list.xlsx can't be written on Studio: the system doesn't allow it there. Save it under another name or in another folder.";
const WAITS = renameRetryDelays("win32");
const fault = (code: string) => Object.assign(new Error(code), { code });

const roots: string[] = [], procs: { kill(): void }[] = [];
afterEach(async () => {
  for (const p of procs.splice(0)) { try { p.kill(); } catch { /* gone */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A picked Key-list.xlsx that holds OLD, and the plugin's own way to it. */
function picked(io?: Partial<HeldIo>) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "picked-in-use-")));
  roots.push(home);
  const dir = join(home, "Documents"), file = join(dir, "Key-list.xlsx");
  for (const d of [dir, join(home, ".moss", "plugins-state")]) mkdirSync(d, { recursive: true });
  writeFileSync(file, "OLD");
  const grants = new PluginGrants({ mossHome: join(home, ".moss"), userHome: home, installed: () => true, name: () => "Studio" });
  grants.add({ pluginId: "office", token: SAVE, path: file, kind: "file", access: "write" });
  const files = filesApiRoutes({} as CoreTree, () => grantFiles(grants, io), new PiecedWrites({ timer: false }));
  /** One save as the editors make it; what it was refused with, or undefined. */
  const save = async (text: string): Promise<{ code?: string; message?: string; detail?: { reason?: string } } | undefined> => {
    try {
      const { handle } = (await files["files.writeBegin"]!([SAVE], who)) as { handle: string };
      await files["files.writePiece"]!([handle, text, 0], who);
      await files["files.writeEnd"]!([handle, { commit: true }], who);
    } catch (e) { return e as { code?: string; message?: string }; }
    return undefined;
  };
  return { home, file, files, save, kept: () => grants.kept(), holds: () => readFileSync(file, "utf8"), temps: () => readdirSync(dir).filter((n) => n.includes(".moss-write-")) };
}

/** The system by a stand-in: the rename is refused with `code` while `held()`, and `look` is what an opening for writing answers then. */
function system(code: string, held: () => boolean, o: { look?: string; holders?: HeldIo["holders"]; during?: () => void } = {}) {
  const waited: number[] = [], lines: string[] = [];
  const io: Partial<HeldIo> = {
    platform: "win32",
    rename: async (from, to) => { if (held()) throw fault(code); await rename(from, to); },
    look: async () => { if (o.look !== undefined && held()) throw fault(o.look); },
    holders: o.holders ?? (() => null),
    pause: async (ms) => { waited.push(ms); o.during?.(); },
    log: (line) => { lines.push(line); },
  };
  return { io, waited, lines };
}

describe("a save over a picked file that is open elsewhere (the system's answers by a stand-in)", () => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) {
    test(`${code} for a moment: the save waits and lands, with one line in the engine log`, async () => {
      let refusals = 4;
      const s = system(code, () => refusals-- > 0, { holders: () => [{ pid: 4242, text: "SearchIndexer.exe (pid 4242)", name: "Windows Search" }] });
      const p = picked(s.io);
      expect(await p.save("NEW")).toBeUndefined();
      expect([p.holds(), p.temps()]).toEqual(["NEW", []]);
      expect(s.waited.length).toBeGreaterThan(0);
      expect(s.lines).toHaveLength(1);
      expect(s.lines[0]).toContain(`was refused (${code}) at the first try`);
      expect(s.lines[0]).toContain("held by SearchIndexer.exe (pid 4242)");
    });
  }

  test("a file that may not be written is refused at once in the words it always had, and a later save tries again", async () => {
    let shut = true;
    const s = system("EPERM", () => shut, { look: "EPERM" });
    const p = picked(s.io);
    const no = await p.save("NEW");
    expect([no?.code, no?.message, no?.detail?.reason]).toEqual(["refused", TODAY, "unwritable"]);
    expect([s.waited, p.holds(), p.temps()]).toEqual([[], "OLD", []]);
    expect(s.lines).toEqual([expect.stringContaining("was refused (EPERM): it may not be written there")]);
    shut = false;
    expect(await p.save("NEW")).toBeUndefined();
    expect(p.holds()).toBe("NEW");
  });

  test("open for long in a program Windows names: said so after the whole wait, the old file whole, and the next save lands once it is closed", async () => {
    let open = true;
    const s = system("EPERM", () => open, { look: "EBUSY", holders: () => [{ pid: 4242, text: "EXCEL.EXE \"Microsoft Excel\" (pid 4242)", name: "Microsoft Excel" }] });
    const p = picked(s.io);
    for (const _ of [1, 2]) {
      const no = await p.save("NEW");
      expect(no?.message).toBe("Key-list.xlsx is open in another program on Studio (Microsoft Excel), so it wasn't saved. Close it there and save again.");
      expect([no?.code, no?.detail?.reason]).toEqual(["refused", "in-use"]);
      expect([p.holds(), p.temps()]).toEqual(["OLD", []]);
    }
    expect(s.waited).toEqual([...WAITS, ...WAITS]);
    open = false;
    expect(await p.save("NEW")).toBeUndefined();
    expect(p.holds()).toBe("NEW");
  });

  test("open for long where Windows names nobody, or only MOSS: each in its own words; where nothing says it is open, today's words", async () => {
    const said = async (o: Parameters<typeof system>[2]) => (await picked(system("EPERM", () => true, o).io).save("NEW"))?.message;
    expect(await said({ look: "EBUSY" })).toBe("Key-list.xlsx is open in another program on Studio, so it wasn't saved. Close it there and save again.");
    expect(await said({ holders: () => [{ pid: process.pid, text: `moss-core.exe (pid ${process.pid})` }] })).toBe("Key-list.xlsx is still being read by MOSS on Studio, so it wasn't saved. Save again in a moment.");
    expect(await said({})).toBe(TODAY);
  });

  test("a file another program wrote while the save waited isn't written over", async () => {
    const s = system("EPERM", () => s.waited.length < 3, { look: "EBUSY", during: () => { if (s.waited.length === 2) writeFileSync(p.file, "THEIRS, LONGER"); } });
    const p = picked(s.io);
    expect((await p.save("NEW"))?.code).toBe("conflict");
    expect([p.holds(), p.temps()]).toEqual(["THEIRS, LONGER", []]);
  });

  test("a plain write waits as it opens the file, and a new file where none may be made is refused at once", async () => {
    const waits: number[] = [];
    let tries = 0;
    const io: Partial<HeldIo> = { platform: "win32", look: async () => {}, holders: () => null, pause: async (ms) => { waits.push(ms); }, log: () => {} };
    expect(await whileHeld("/x/a.txt", async () => { if (++tries < 3) throw fault("EBUSY"); return "opened"; }, { doing: "writing", io })).toBe("opened");
    expect(waits).toEqual(WAITS.slice(0, 2));
    const gone = { ...io, look: async () => { throw fault("ENOENT"); } };
    await expect(whileHeld("/x/new.txt", async () => { throw fault("EPERM"); }, { doing: "writing", io: gone })).rejects.toThrow("EPERM");
    expect(waits).toHaveLength(2);
    expect((inUseSaid(new InUse("EBUSY", [], false, undefined), "a.txt", "Studio") as Error).message).toContain("a.txt is open in another program on Studio");
  });

  test("the system's error ends with the wait: what is said of a file in use is no error that a caller waits for again", async () => {
    const io: Partial<HeldIo> = { platform: "win32", waits: [1], look: async () => {}, holders: () => [{ pid: 4242, text: "EXCEL.EXE (pid 4242)" }], pause: async () => {}, log: () => {} };
    const e = await whileHeld("/x/a.txt", async () => { throw fault("EPERM"); }, { doing: "writing", io }).catch((r: unknown) => r);
    expect(e).toBeInstanceOf(InUse);
    expect([isTransientRenameError(e), (e as InUse).errno]).toEqual([false, "EPERM"]);
  });

  test("elsewhere than on Windows these codes are about rights: refused at once, nobody asked", async () => {
    const s = system("EPERM", () => true, { look: "EBUSY" });
    const p = picked({ ...s.io, platform: "linux" });
    expect((await p.save("NEW"))?.message).toBe(TODAY);
    expect([s.waited, s.lines, p.holds()]).toEqual([[], [], "OLD"]);
  });
});

describe("a save over a file a second process has open (Windows' own answers)", () => {
  const hold = async (file: string) => { const h = await holdOpen(file); procs.push(h); return h; };

  winTest("open for a second, then closed: a picked file and one of the tree are both saved", async () => {
    const p = picked();
    for (const [what, write] of [
      ["pieced", () => p.save("NEW-pieced")],
      ["plain", async () => { await p.files["files.write"]!([SAVE, "NEW-plain"], who); }],
      ["tree", async () => { await new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home: p.home }).write("home/Studio/Documents/Key-list.xlsx", { encoding: "utf8", text: "NEW-tree" }, user); }],
    ] as const) {
      const held = await hold(p.file);
      const started = Date.now();
      setTimeout(() => held.letGo(), 1_000);
      expect(await write()).toBeUndefined();
      console.log(`${what}: open elsewhere for a second, saved after ${Date.now() - started} ms`);
      expect([p.holds(), p.temps()]).toEqual([`NEW-${what}`, []]);
      await held.exited;
    }
  }, 60_000);

  winTest("open for long: said so, with the program's name, and the next save lands once it is closed", async () => {
    const p = picked();
    const held = await hold(p.file);
    const no = await p.save("NEW");
    console.log(`open for long: ${JSON.stringify(no?.message)}`);
    expect(no?.message).toMatch(/^Key-list\.xlsx is open in another program on Studio \(.*powershell.*\), so it wasn't saved\. Close it there and save again\.$/i);
    expect([p.holds(), p.temps()]).toEqual(["OLD", []]);
    held.letGo();
    await held.exited;
    expect(await p.save("NEW")).toBeUndefined();
    expect(p.holds()).toBe("NEW");
  }, 60_000);

  winTest("marked read-only, or not this account's to write: refused at once in the words they always had, and the next save lands once it may", async () => {
    const p = picked();
    chmodSync(p.file, 0o444);
    expect((await p.save("NEW"))?.message).toBe("Key-list.xlsx is read-only on Studio, so it wasn't written over. Save it under another name.");
    chmodSync(p.file, 0o666);
    // The file's own list, and what its folder allows on the files in it: with either one Windows lets the file be replaced.
    const sys = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
    const dir = join(p.home, "Documents"), me = `*${spawnSync(sys("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }).stdout.trim().split(",").at(-1)!.replaceAll('"', "")}`;
    const acl = (...a: string[]) => { const r = spawnSync(sys("icacls.exe"), a, { encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stdout + r.stderr); };
    const saved = async () => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "save-as-a-person.ts"), p.home], { stdout: "pipe", stderr: "inherit" });
      const said = JSON.parse((await new Response(child.stdout).text()).trim()) as { message?: string; ms: number };
      console.log(`by a person's own rights: ${JSON.stringify(said)}`);
      return said;
    };
    await p.kept();
    acl(p.file, "/deny", `${me}:(WD,AD,DE)`);
    acl(dir, "/deny", `${me}:(DC)`);
    let no: { message?: string; ms: number };
    try { no = await saved(); } finally {
      acl(dir, "/remove:d", me);
      acl(p.file, "/remove:d", me);
    }
    expect(no.message).toBe(TODAY);
    expect(no.ms).toBeLessThan(2_000);
    expect([p.holds(), p.temps()]).toEqual(["OLD", []]);
    expect((await saved()).message).toBeUndefined();
    expect(p.holds()).toBe("NEW");
  }, 60_000);
});
