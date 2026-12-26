// The Photo library: its words, the backup kept in the plugin's data folder (pieces whole and in order, one write after a quiet time, a
// restore at open before the first photo, a failure said and the kept file untouched), the two stand-ins for a restore (armed once),
// and the bot's tools (honest answers with no editor, a refused export over a file that exists, a restore that asks first).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StandIns } from "../client/light";
import { flagOf, GUARD_KEY } from "../client/library";
import { BackupStore } from "../host/library";
import { TOOLS } from "../host/tools";
import { BACKUP_FILE, BACKUP_META, BACKUP_PIECE, exportExists, exportFormat, isAddable, LIBRARY, LIBRARY_NOTICE, looksLikeExport, lostText, magicOf, WAITING_FILE } from "../shared/library";
import { cleanTmp, FakeLight, fakeZip, libraryWorld, live, padZip, sleep, tmpDir } from "./library-world";

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
  cleanTmp();
});

const enc = new TextEncoder();
const zipBytes = (n = 50): Uint8Array => padZip(n);

describe("its words and formats", () => {
  test("the once-only sentence, word for word", () => {
    expect(LIBRARY_NOTICE).toBe("Adding a photo copies it into Photo library's own storage inside MOSS; the files on your disk are never changed, and Export writes a new file.");
    expect(LIBRARY.title).toBe("Photo library");
  });

  test("an export is .jpg, .png, .tif or .webp only; the editor's other formats are refused plainly", () => {
    expect(exportFormat("a/b.JPG")).toEqual({ ext: "jpg" });
    expect(exportFormat("b.jpeg")).toEqual({ ext: "jpg" });
    expect(exportFormat("b.tiff")).toEqual({ ext: "tif" });
    expect(exportFormat("b.webp")).toEqual({ ext: "webp" });
    for (const bad of ["b.avif", "b.jxl", "b.dng", "b"]) expect(exportFormat(bad)).toHaveProperty("refused");
    expect((exportFormat("x/b.avif") as { refused: string }).refused).toBe("Photo library exports .jpg, .png, .tif or .webp files; b.avif isn't one");
    expect(exportExists("Cat.jpg")).toBe("Export writes a new file, never over an existing one (the photo the library took in included): Cat.jpg already exists. Choose another name.");
  });

  test("the files are told by their first bytes", () => {
    expect(magicOf(Uint8Array.from([0xff, 0xd8, 0xff, 1]))).toBe("jpg");
    expect(magicOf(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe("png");
    expect(magicOf(enc.encode("PK\x03\x04"))).toBe("zip");
    expect(looksLikeExport("png", Uint8Array.from([0xff, 0xd8, 0xff]))).toBe(false);
    expect(isAddable("a.PNG")).toEqual({ ok: true, raw: false });
    expect(isAddable("a.dng")).toEqual({ ok: true, raw: true });
    expect(isAddable("a.txt")).toEqual({ ok: false });
  });
});

describe("the backup store keeps one whole file", () => {
  test("pieces arrive whole and in order, then the file is in place with its record", async () => {
    const dir = tmpDir();
    const store = new BackupStore(dir, () => 1234);
    const whole = padZip(25);
    await store.begin(25, 1);
    await store.piece(0, whole.subarray(0, 10));
    await store.piece(10, whole.subarray(10));
    expect(existsSync(join(dir, BACKUP_FILE))).toBe(false);
    expect(await store.end()).toEqual({ bytes: 25, at: 1234, photos: 1 });
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(Array.from(whole));
    expect(await store.info()).toEqual({ exists: true, held: false, bytes: 25, at: 1234, photos: 1 });
    expect(await store.read(10, 5)).toEqual(whole.subarray(10, 15));
    expect(existsSync(join(dir, `${BACKUP_FILE}.part`))).toBe(false);
  });

  test("a piece out of order, a short write, a non-zip first piece: refused, and the kept file is as it was", async () => {
    const dir = tmpDir();
    const store = new BackupStore(dir);
    const old = zipBytes(30);
    await store.begin(30);
    await store.piece(0, old);
    await store.end();
    // Out of order.
    await store.begin(40);
    await store.piece(0, zipBytes(20));
    await expect(store.piece(5, zipBytes(20))).rejects.toThrow("a piece came at 5 when 20 bytes were written");
    // Short.
    await store.begin(40);
    await store.piece(0, zipBytes(20));
    await expect(store.end()).rejects.toThrow("the backup ended after 20 of 40 bytes");
    // Not a zip (an empty or sample-only library never replaces a kept backup with something that isn't one).
    await store.begin(10);
    await expect(store.piece(0, enc.encode("not a zip"))).rejects.toThrow("the backup isn't a zip file");
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(Array.from(old));
    expect(existsSync(join(dir, `${BACKUP_FILE}.part`))).toBe(false);
  });

  test("with no data folder it says so, and the sentence is marked once", async () => {
    await expect(new BackupStore(undefined).begin(10)).rejects.toThrow("no data folder");
    expect(await new BackupStore(undefined).info()).toEqual({ exists: false, held: false });
    const store = new BackupStore(tmpDir());
    expect(await store.noticeSeen()).toBe(false);
    await store.markNotice();
    expect(await store.noticeSeen()).toBe(true);
  });
});

describe("the two stand-ins for a restore are armed for exactly one restore", () => {
  function target() {
    const asked: string[] = [];
    const clicked: string[] = [];
    const fed: { name: string; bytes: number }[] = [];
    const win = { confirm: (m?: string) => (asked.push(String(m)), false) };
    const proto = { click(this: { type: string }) { clicked.push(this.type); } };
    const s = new StandIns(win, proto as never, { feed: (_i, bytes, name) => void fed.push({ name, bytes: bytes.length }) });
    const input = (type: string) => Object.assign(Object.create(proto), { type }) as HTMLInputElement;
    return { s, win, proto, asked, clicked, fed, input };
  }

  test("disarmed, both go to the originals", () => {
    const t = target();
    expect(t.win.confirm("delete?")).toBe(false);
    t.proto.click.call(t.input("file"));
    expect(t.asked).toEqual(["delete?"]);
    expect(t.clicked).toEqual(["file"]);
    expect(t.fed).toEqual([]);
  });

  test("at open: the confirm is answered yes once, the next file input gets the backup, then both are disarmed", () => {
    const t = target();
    t.s.arm(enc.encode("PK..."), { answerConfirm: true });
    expect(t.win.confirm("Restore a LightCraft library backup?")).toBe(true);
    expect(t.asked).toEqual([]);
    // A click that isn't a file input is nobody's.
    t.proto.click.call(t.input("button"));
    expect(t.clicked).toEqual(["button"]);
    t.proto.click.call(t.input("file"));
    expect(t.fed).toEqual([{ name: "library-backup.zip", bytes: 5 }]);
    expect(t.s.armed).toBe(false);
    // Used: a second confirm and a second input click go to the originals.
    expect(t.win.confirm("again?")).toBe(false);
    t.proto.click.call(t.input("file"));
    expect(t.asked).toEqual(["again?"]);
    expect(t.clicked).toEqual(["button", "file"]);
    expect(t.s.used).toMatchObject({ confirm: 1, pick: 1 });
  });

  test("a file input before the restore's own confirm is not the restore's picker", () => {
    const t = target();
    t.s.arm(enc.encode("PK"), { answerConfirm: true });
    t.proto.click.call(t.input("file"));
    expect(t.fed).toEqual([]);
    expect(t.clicked).toEqual(["file"]);
    expect(t.s.armed).toBe(true);
    t.s.disarm();
  });

  test("the person's own press: the confirm stays the editor's real one; only the picker is fed; a no ends the restore", () => {
    const t = target();
    t.s.arm(enc.encode("PK"), { answerConfirm: false });
    // The real confirm (here: yes) is asked of the person.
    t.win.confirm = (m?: string) => (t.asked.push(String(m)), true);
    const s2 = target();
    s2.s.arm(enc.encode("PK"), { answerConfirm: false });
    expect(s2.win.confirm("Restore?")).toBe(false);
    expect(s2.asked).toEqual(["Restore?"]);
    expect(s2.s.armed).toBe(false);
    s2.proto.click.call(s2.input("file"));
    expect(s2.fed).toEqual([]);
    t.s.disarm();
    const yes = target();
    (yes.win as { confirm: (m?: string) => boolean }).confirm = (m?: string) => (yes.asked.push(String(m)), true);
    const s3 = new StandIns(yes.win, yes.proto as never, { feed: (_i, b, n) => void yes.fed.push({ name: n, bytes: b.length }) });
    s3.arm(enc.encode("PK"), { answerConfirm: false });
    expect(yes.win.confirm("Restore?")).toBe(true);
    expect(yes.asked).toEqual(["Restore?"]);
    expect(s3.used.confirm).toBe(0);
    yes.proto.click.call(yes.input("file"));
    expect(yes.fed).toHaveLength(1);
    expect(s3.armed).toBe(false);
  });

  test("a second restore cannot be armed over one that waits; an armed one lets itself go after its time", async () => {
    const t = target();
    const s = new StandIns(t.win, t.proto as never, { armedMs: 20 });
    s.arm(enc.encode("PK"), { answerConfirm: true });
    expect(() => s.arm(enc.encode("PK"), { answerConfirm: true })).toThrow("already armed");
    await sleep(40);
    expect(s.armed).toBe(false);
  });
});

/** Waits for what a test is about to look at, however slow the machine; a minute is far past any of it. */
const until = async (what: string, ok: () => boolean | Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 60_000; !(await ok()); await sleep(10)) if (Date.now() > end) throw new Error(`${what}: not within a minute`);
};
/** The backup is at rest: none is being written, and none began for longer than the tests' quiet time. */
const atRest = async (w: Awaited<ReturnType<typeof libraryWorld>>): Promise<void> => {
  for (let n = -1; n !== w.light.backups || w.ctl.view.library.backup === "writing"; await sleep(150)) n = w.light.backups;
};

/** The person changes the library, and that change is backed up. */
const changedAndSaved = async (w: Awaited<ReturnType<typeof libraryWorld>>, light: FakeLight): Promise<void> => {
  const before = light.backups;
  light.changed();
  await until("the change is backed up", () => light.backups > before && w.ctl.view.library.backup === "saved");
};

describe("the library's backup in the plugin's data folder", () => {
  test("several changes make one write after the quiet time, in pieces whole and in order", async () => {
    const light = new FakeLight({ created: false });
    light.backupSize = BACKUP_PIECE * 2 + 1000;
    const w = await libraryWorld({ light, debounceMs: 60 });
    // The startup's own dirty reports before anything was backed up are changes too: settle them first.
    await atRest(w);
    const before = light.backups;
    light.changed();
    await sleep(15);
    light.changed();
    await sleep(15);
    light.changed();
    await until("the write after the changes", () => light.backups > before);
    await atRest(w);
    expect(light.backups - before).toBe(1);
    expect(w.ctl.view.library.backup).toBe("saved");
    expect(w.ctl.view.library.backupBytes).toBe(BACKUP_PIECE * 2 + 1000);
    const kept = Uint8Array.from(readFileSync(join(w.dir, BACKUP_FILE)));
    expect(kept.length).toBe(BACKUP_PIECE * 2 + 1000);
    expect(kept.subarray(0, 4)).toEqual(enc.encode("PK\x03\x04"));
    expect(JSON.parse(readFileSync(join(w.dir, BACKUP_META), "utf8")).bytes).toBe(kept.length);
    expect(existsSync(join(w.dir, `${BACKUP_FILE}.part`))).toBe(false);
  }, 120_000);

  test("LibraryStatus says it is backed up, its size and when; and the library comes back after a restart", async () => {
    const w = await libraryWorld({ light: new FakeLight({ created: false }), debounceMs: 20 });
    await atRest(w);
    const before = w.light.backups;
    w.light.changed();
    await until("the write after the change", () => w.light.backups > before);
    await atRest(w);
    // The panel tells the host half of its state; the tool answers from there.
    let s = "";
    await until("the tool no longer saying that it is being written", async () => !(s = (await w.tool("LibraryStatus", {})).text).includes("being written"));
    expect(s).toMatch(/backed up: yes, \d+ bytes, \d+ photos, at \d{4}-\d\d-\d\dT/);
    expect(s).toContain("comes back after a restart");
    expect(s).toContain("24 photos");
  }, 120_000);

  test("a failed write is said plainly in the panel and the status tool, never silent, and the kept file stays", async () => {
    const dir = tmpDir();
    mkdirSync(dir, { recursive: true });
    const old = zipBytes(40);
    writeFileSync(join(dir, BACKUP_FILE), old);
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ dir, light, debounceMs: 20 });
    await atRest(w);
    light.failBackup = "the editor was still writing its storage";
    light.changed();
    await until("the failed write", () => w.ctl.view.library.backup === "failed");
    await until("the tool saying so", async () => (await w.tool("LibraryStatus", {})).text.includes("NOT written"));
    expect(w.ctl.view.library.backup).toBe("failed");
    expect(w.ctl.view.note).toEqual({ text: "The library's backup could not be written: the editor was still writing its storage", error: true });
    expect((await w.tool("LibraryStatus", {})).text).toContain("backup: NOT written: The library's backup could not be written: the editor was still writing its storage");
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(Array.from(old));
  }, 120_000);
});

describe("a restore at open", () => {
  const kept = (dir: string, photos = [{ id: 1, fileName: "kept.jpg" }, { id: 2, fileName: "kept2.png" }]) => {
    mkdirSync(dir, { recursive: true });
    const bytes = fakeZip(photos, 80);
    writeFileSync(join(dir, BACKUP_FILE), bytes);
    writeFileSync(join(dir, BACKUP_META), JSON.stringify({ bytes: bytes.length, at: 5, photos: photos.length }));
    return bytes;
  };

  test("with a backup kept and a library the editor just made, the restore runs before the first photo is shown, answered by the plugin", async () => {
    const dir = tmpDir();
    const bytes = kept(dir);
    const light = new FakeLight({ created: true });
    const w = await libraryWorld({ dir, light });
    expect(light.restores).toHaveLength(1);
    expect(light.restores[0]!.answerConfirm).toBe(true);
    expect(Array.from(light.restores[0]!.bytes)).toEqual(Array.from(bytes));
    // Before the first photo is shown: no photos were listed before the restore ran.
    expect(light.log.slice(0, light.log.indexOf("restore") + 1)).not.toContain("photos");
    // The document is not reloaded in this test, so the wait for the editor's reload runs out and it is said; the flag is let go with it.
    expect(w.ctl.view.library.restore).toBe("failed");
    expect(w.ctl.view.library.restoreError).toContain("the editor did not reload after the restore");
    // The reload that comes late is still the restored library: the flag stays for it.
    expect(w.guard.get(GUARD_KEY)).toMatch(/^late:\d+$/);
  });

  test("after the editor's reload the library is the person's: the guard is cleared, nothing is restored again, and writes are allowed", async () => {
    const dir = tmpDir();
    kept(dir);
    const t = Date.now();
    const guard = new Map([[GUARD_KEY, flagOf("1", t)]]);
    const light = new FakeLight({ photos: [{ id: 1, fileName: "kept.jpg" }], created: false });
    light.library = `library-restored-${t + 5}`;
    const w = await libraryWorld({ dir, light, guard, debounceMs: 20 });
    expect(light.restores).toHaveLength(0);
    expect(guard.has(GUARD_KEY)).toBe(false);
    expect(w.ctl.view.library.restore).toBe("none");
    expect(w.ctl.view.shown).toBe(true);
    await changedAndSaved(w, light);
  });

  test("with no backup kept it does nothing, and the first changes are backed up", async () => {
    const light = new FakeLight({ created: true });
    const w = await libraryWorld({ light, debounceMs: 20 });
    expect(light.restores).toHaveLength(0);
    expect(w.ctl.view.library.restore).toBe("none");
    await changedAndSaved(w, light);
    expect(existsSync(join(w.dir, BACKUP_FILE))).toBe(true);
  });

  test("a backup kept and a library that is not new (the person's) is left alone", async () => {
    const dir = tmpDir();
    kept(dir);
    const light = new FakeLight({ created: false });
    await libraryWorld({ dir, light });
    expect(light.restores).toHaveLength(0);
  });

  test("a restore that fails says so plainly, keeps the old backup's bytes and blocks every automatic write after it", async () => {
    const dir = tmpDir();
    const bytes = kept(dir);
    const light = new FakeLight({ created: true });
    light.failRestore = "that isn't a LightCraft backup";
    const w = await libraryWorld({ dir, light, debounceMs: 20 });
    const lib = w.ctl.view.library;
    expect(lib.restore).toBe("failed");
    expect(lib.restoreError).toBe("The library could not be brought back from its backup: that isn't a LightCraft backup. The backup file is kept as it was.");
    expect(lib.backup).toBe("held");
    expect(w.ctl.view.note?.error).toBe(true);
    // An empty (sample-only) library's changes never replace the kept file.
    const before = light.backups;
    light.changed();
    await sleep(250);
    expect(light.backups).toBe(before);
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(Array.from(bytes));
    const s = (await w.tool("LibraryStatus", {})).text;
    expect(s).toContain("restore: FAILED: The library could not be brought back from its backup");
    expect(s).toContain("kept as it was; no new one is written until the library is restored again");
    // The person can still press Restore… again: the editor's own question stays theirs.
    light.failRestore = undefined;
    w.picks.open = { grants: [{ token: "t", name: "mine.zip", kind: "file", access: "read" }] };
    const real = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () => new Response(fakeZip([{ id: 1, fileName: "x.jpg" }], 20) as unknown as BodyInit);
    try {
      await w.ctl.restorePicked();
    } finally {
      globalThis.fetch = real;
    }
    expect(light.restores.at(-1)!.answerConfirm).toBe(false);
  });

  test("a kept backup that is not a zip is refused plainly and is not touched", async () => {
    const dir = tmpDir();
    mkdirSync(dir, { recursive: true });
    const junk = enc.encode("this is not a zip file at all, just text");
    writeFileSync(join(dir, BACKUP_FILE), junk);
    const light = new FakeLight({ created: true });
    const w = await libraryWorld({ dir, light, debounceMs: 20 });
    expect(light.restores).toHaveLength(0);
    expect(w.ctl.view.library.restoreError).toBe("The library could not be brought back from its backup: the kept backup isn't a zip file. The backup file is kept as it was.");
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(Array.from(junk));
  });
});

describe("a failed restore holds the kept backup, durably", () => {
  const keep = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    const bytes = fakeZip([{ id: 1, fileName: "kept.jpg" }], 80);
    writeFileSync(join(dir, BACKUP_FILE), bytes);
    return bytes;
  };

  test("the store refuses a write while it is held and writes again when the hold ends", async () => {
    const dir = tmpDir();
    const store = new BackupStore(dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, BACKUP_FILE), padZip(30));
    await store.hold(true);
    await expect(store.begin(20)).rejects.toThrow("held until the library is restored again");
    expect((await store.info()).held).toBe(true);
    await store.hold(false);
    await store.begin(20);
    await store.piece(0, padZip(20));
    expect((await store.end()).bytes).toBe(20);
  });

  test("after a failed restore the panel closed and opened again (the editor's library now exists) writes nothing over the kept file", async () => {
    const dir = tmpDir();
    const bytes = keep(dir);
    const first = new FakeLight({ created: true });
    first.failRestore = "that isn't a LightCraft backup";
    const w1 = await libraryWorld({ dir, light: first, debounceMs: 20 });
    expect(w1.ctl.view.library.restore).toBe("failed");
    expect(await w1.store.held()).toBe(true);
    w1.ctl.dispose();
    // The same app run, the panel opened again: the editor's library exists (it is the sample-only one), so no restore is tried.
    const second = new FakeLight({ created: false });
    const w2 = await libraryWorld({ dir, light: second, debounceMs: 20 });
    expect(second.restores).toHaveLength(0);
    expect(w2.ctl.view.library.restore).toBe("failed");
    expect(w2.ctl.view.library.backup).toBe("held");
    second.changed();
    await sleep(250);
    expect(second.backups).toBe(0);
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(Array.from(bytes));
    expect((await w2.tool("LibraryStatus", {})).text).toContain("restore: FAILED");
    // The host half refuses the write too, whatever a panel asks.
    await expect(w2.store.begin(10)).rejects.toThrow("held");
  });

  test("a library that is new again (the app was restarted) tries the restore again, and the document after a restore that took ends the hold", async () => {
    const dir = tmpDir();
    keep(dir);
    const bad = new FakeLight({ created: true });
    bad.failRestore = "no";
    const w1 = await libraryWorld({ dir, light: bad });
    w1.ctl.dispose();
    const retry = new FakeLight({ created: true });
    const w2 = await libraryWorld({ dir, light: retry });
    expect(retry.restores).toHaveLength(1);
    w2.ctl.dispose();
    // The document the reload made: not new, the flag set by the restore at open.
    const after = new FakeLight({ photos: [{ id: 1, fileName: "kept.jpg" }], created: false });
    const t = Date.now();
    after.library = `library-restored-${t + 5}`;
    const w3 = await libraryWorld({ dir, light: after, guard: new Map([[GUARD_KEY, flagOf("1", t)]]), debounceMs: 20 });
    expect(await w3.store.held()).toBe(false);
    expect(w3.ctl.view.library.restore).toBe("none");
    await changedAndSaved(w3, after);
  });

  test("the person's Restore… answered no starts nothing and lifts no hold; the real confirm() is the person's", async () => {
    const dir = tmpDir();
    keep(dir);
    const light = new FakeLight({ created: true });
    light.failRestore = "no";
    const w = await libraryWorld({ dir, light, debounceMs: 20 });
    expect(await w.store.held()).toBe(true);
    light.failRestore = undefined;
    light.noAnswer = true;
    w.picks.open = { grants: [{ token: "t", name: "mine.zip", kind: "file", access: "read" }] };
    const real = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () => new Response(fakeZip([{ id: 1, fileName: "x.jpg" }], 20) as unknown as BodyInit);
    try {
      await w.ctl.restorePicked();
    } finally {
      globalThis.fetch = real;
    }
    expect(light.restores.at(-1)!.answerConfirm).toBe(false);
    expect(w.ctl.view.note).toEqual({ text: "Not restored: you answered no, so nothing was changed." });
    expect(await w.store.held()).toBe(true);
    expect(w.guard.has(GUARD_KEY)).toBe(false);
    light.changed();
    await sleep(250);
    expect(light.backups).toBe(0);
  });
});

describe("holds, late reloads, a no, and two writers", () => {
  const keepIn = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, BACKUP_FILE), fakeZip([{ id: 1, fileName: "kept.jpg" }], 80));
  };

  test("a reload that comes after the wait ran out ends with the library confirmed, the hold lifted and writes allowed", async () => {
    const dir = tmpDir();
    keepIn(dir);
    const guard = new Map<string, string>();
    const w1 = await libraryWorld({ dir, light: new FakeLight({ created: true }), guard });
    expect(w1.ctl.view.library.restore).toBe("failed");
    expect(await w1.store.held()).toBe(true);
    expect(guard.get(GUARD_KEY)).toMatch(/^late:\d+$/);
    w1.ctl.dispose();
    // The reload arrives late: the editor's library is the restored one, made after the restore began, and the flag the restore left.
    const began = Number(guard.get(GUARD_KEY)!.split(":")[1]);
    const after = new FakeLight({ photos: [{ id: 1, fileName: "kept.jpg" }], created: false });
    after.library = `library-restored-${began + 50}`;
    const w2 = await libraryWorld({ dir, light: after, guard, debounceMs: 20 });
    expect(await w2.store.held()).toBe(false);
    expect(w2.ctl.view.library.restore).toBe("none");
    await changedAndSaved(w2, after);
    expect(guard.has(GUARD_KEY)).toBe(false);
  });

  test("a late flag and a reopen in the same run with a library that is NOT the restored one: the hold stays, nothing is written, the kept backup is untouched", async () => {
    const dir = tmpDir();
    keepIn(dir);
    const kept = Array.from(readFileSync(join(dir, BACKUP_FILE)));
    const guard = new Map<string, string>();
    const w1 = await libraryWorld({ dir, light: new FakeLight({ created: true }), guard });
    expect(guard.get(GUARD_KEY)).toMatch(/^late:\d+$/);
    w1.ctl.dispose();
    // The restore never applied: the panel is opened again in the same run, and the editor's library is its own (the samples and what the person added).
    const same = new FakeLight({ created: false });
    const w2 = await libraryWorld({ dir, light: same, guard, debounceMs: 20 });
    expect(await w2.store.held()).toBe(true);
    expect(w2.ctl.view.library.restore).toBe("failed");
    expect(w2.ctl.view.library.restoreError).toContain("the restore did not take");
    same.changed();
    await sleep(250);
    expect(same.backups).toBe(0);
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(kept);
    expect(guard.has(GUARD_KEY)).toBe(false);
  });

  test("one failed read of the editor's active library after a restore that took does not hold the backup: it is read again", async () => {
    const dir = tmpDir();
    keepIn(dir);
    await new BackupStore(dir).hold(true);
    const t = Date.now();
    const after = new FakeLight({ photos: [{ id: 1, fileName: "kept.jpg" }], created: false });
    after.library = `library-restored-${t + 5}`;
    after.failReads = 1;
    const w = await libraryWorld({ dir, light: after, guard: new Map([[GUARD_KEY, flagOf("1", t)]]), debounceMs: 20 });
    expect(await w.store.held()).toBe(false);
    expect(w.ctl.view.library.restore).toBe("none");
    await changedAndSaved(w, after);
  });

  test("a flag left by an older open, with no restore behind it, lifts nothing; a restored library from before the restore began proves nothing", async () => {
    const dir = tmpDir();
    keepIn(dir);
    const kept = Array.from(readFileSync(join(dir, BACKUP_FILE)));
    await new BackupStore(dir).hold(true);
    const t = Date.now();
    for (const library of ["library", `library-restored-${t - 5_000}`]) {
      const light = new FakeLight({ created: false });
      light.library = library;
      const w = await libraryWorld({ dir, light, guard: new Map([[GUARD_KEY, flagOf("late", t)]]), debounceMs: 20 });
      expect(await w.store.held()).toBe(true);
      light.changed();
      await sleep(150);
      expect(light.backups).toBe(0);
      w.ctl.dispose();
    }
    expect(Array.from(readFileSync(join(dir, BACKUP_FILE)))).toEqual(kept);
  });

  test("a failed restore holds only a backup that is kept; a hold with no backup behind it holds nothing and ends", async () => {
    const dir = tmpDir();
    const store = new BackupStore(dir);
    await store.hold(true);
    expect(await store.held()).toBe(false);
    // A restore that fails with no backup file (the kept one was removed) leaves no hold, and the library is backed up again.
    const light = new FakeLight({ created: true });
    light.failRestore = "x";
    const w = await libraryWorld({ dir, light, debounceMs: 20 });
    expect(light.restores).toHaveLength(0);
    expect(await w.store.held()).toBe(false);
    expect(w.ctl.view.library.restore).toBe("none");
    await changedAndSaved(w, light);
    // A stale hold mark with no backup is let go by the store.
    const dir2 = tmpDir();
    mkdirSync(dir2, { recursive: true });
    writeFileSync(join(dir2, "library-held.json"), "{}");
    const s2 = new BackupStore(dir2);
    await s2.begin(20);
    await s2.piece(0, padZip(20));
    expect((await s2.end()).bytes).toBe(20);
  });

  test("the editor's question answered no is no failure: no problem text, the status says none, and a hold stays as it was", async () => {
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ light });
    light.noAnswer = true;
    w.picks.open = { grants: [{ token: "t", name: "mine.zip", kind: "file", access: "read" }] };
    const real = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () => new Response(fakeZip([{ id: 1, fileName: "x.jpg" }], 20) as unknown as BodyInit);
    try {
      await w.ctl.restorePicked();
    } finally {
      globalThis.fetch = real;
    }
    expect(w.ctl.view.library.restore).toBe("none");
    expect(w.ctl.view.library.restoreError).toBeUndefined();
    expect(w.ctl.view.note).toEqual({ text: "Not restored: you answered no, so nothing was changed." });
    expect((await w.tool("LibraryStatus", {})).text).not.toContain("FAILED");
  });

  test("the panel's Export… and Back up… never write over a file that exists", async () => {
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ light, existing: new Set(["grant-old"]) });
    w.picks.save = { grants: [{ token: "grant-old", name: "Cat-export.jpg", kind: "file", access: "write" }] };
    await w.ctl.exportShown();
    expect(w.ctl.view.note).toEqual({ text: "Export writes a new file, never over an existing one (the photo the library took in included): Cat-export.jpg already exists. Choose another name.", error: true });
    expect(w.fs.store.size).toBe(0);
    w.picks.save = { grants: [{ token: "grant-old", name: "all.zip", kind: "file", access: "write" }] };
    await w.ctl.backupTo();
    expect(w.ctl.view.note).toEqual({ text: "all.zip already exists: a backup is written to a new file. Choose another name.", error: true });
    expect(light.backups).toBe(0);
  });

  /** Longer than the files the editor hands out are gathered. */
  const gathered = () => new Promise((r) => setTimeout(r, 600));

  test("what the editor's own window made waits for the person's press: one saved as a file, several into a folder, never over what is there", async () => {
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ light, existing: new Set(["grant-dir/Cat.jpg"]) });
    w.picks.save = { grants: [{ token: "grant-one", name: "Sheet.pdf", kind: "file", access: "write" }] };
    light.handOut("Sheet.pdf", new Uint8Array([1, 2, 3]));
    await gathered();
    // Made, and nothing asked of the picker: the panel asks first.
    expect([w.ctl.view.made, w.ctl.view.note, w.picks.asked]).toEqual([{ text: "Sheet.pdf is ready.", many: false }, undefined, undefined]);
    await w.ctl.saveMade();
    expect([w.ctl.view.made, w.ctl.view.note, [...w.fs.store.keys()]]).toEqual([undefined, { text: "Saved Sheet.pdf." }, ["grant-one"]]);
    w.picks.folder = { grants: [{ token: "grant-dir", name: "Trip", kind: "folder", access: "readwrite" }] };
    for (const name of ["Cat.jpg", "Dog.jpg", "Dog.jpg"]) light.handOut(name, new Uint8Array([4]));
    await gathered();
    expect(w.ctl.view.made).toEqual({ text: "3 photos are ready.", many: true });
    await w.ctl.saveMade();
    expect([w.ctl.view.made, w.ctl.view.note]).toEqual([undefined, { text: "Saved 3 files." }]);
    expect([...w.fs.store.keys()]).toEqual(["grant-one", "grant-dir/Cat 2.jpg", "grant-dir/Dog.jpg", "grant-dir/Dog 2.jpg"]);
  });

  test("made files are kept until they are saved or the person says no: a picker closed, a write that fails half way, more files meanwhile, a restore", async () => {
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ light });
    for (const name of ["One.jpg", "Two.jpg"]) light.handOut(name, new Uint8Array([5]));
    await gathered();
    await w.ctl.saveMade();
    expect(w.ctl.view.made?.text).toBe("2 photos are ready.");
    // The second file's write fails: the first is saved, the second waits on.
    w.picks.folder = { grants: [{ token: "grant-dir", name: "Trip", kind: "folder", access: "readwrite" }] };
    const begin = w.fs.writeBegin;
    let n = 0;
    w.fs.writeBegin = ((...a: Parameters<typeof begin>) => { if (++n === 2) throw new Error("the disk is full"); return begin(...a); }) as typeof begin;
    await w.ctl.saveMade();
    w.fs.writeBegin = begin;
    expect([w.ctl.view.made?.text, w.ctl.view.note]).toEqual(["Two.jpg is ready.", { text: "1 of 2 files saved, the rest not: the disk is full", error: true }]);
    light.handOut("Sheet.pdf", new Uint8Array([6]));
    await gathered();
    expect(w.ctl.view.made).toEqual({ text: "2 files are ready.", many: true });
    await w.ctl.restorePicked();
    expect(w.ctl.view.note?.text).toBe("2 files are ready. Save them or press Don't save first.");
    w.ctl.dropMade();
    expect(w.ctl.view.made).toBeUndefined();
    expect([...w.fs.store.keys()]).toEqual(["grant-dir/One.jpg"]);
  });

  test("MOSS ended while exported files waited: the library says which weren't saved when it opens again, until the person has read it", async () => {
    const dir = tmpDir(), kept = join(dir, WAITING_FILE);
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ dir, light });
    for (const name of ["One.jpg", "Two.jpg"]) light.handOut(name, new Uint8Array([5]));
    await gathered();
    expect(Object.values(JSON.parse(readFileSync(kept, "utf8")))).toEqual([["One.jpg", "Two.jpg"]]);
    // Not lost while the panel they wait in is there, whoever asks.
    expect([await w.store.lost(), w.ctl.view.lost]).toEqual([[], undefined]);
    // The app and its engine end, and nobody was asked.
    const said = "2 photos you exported weren't saved last time. Export them again if you want them.";
    for (const read of [false, true]) {
      const again = await libraryWorld({ dir, light: new FakeLight({ created: false }) });
      await gathered();
      expect(again.ctl.view.lost).toBe(said);
      if (read) again.ctl.lostRead();
    }
    await gathered();
    expect(existsSync(kept)).toBe(false);
    const after = await libraryWorld({ dir, light: new FakeLight({ created: false }) });
    await gathered();
    expect(after.ctl.view.lost).toBeUndefined();
  });

  test("files that were saved, or that the person said no to, are not said to be lost", async () => {
    const dir = tmpDir(), kept = join(dir, WAITING_FILE);
    const light = new FakeLight({ created: false });
    const w = await libraryWorld({ dir, light });
    w.picks.save = { grants: [{ token: "grant-one", name: "Sheet.pdf", kind: "file", access: "write" }] };
    for (const end of [() => w.ctl.saveMade(), () => w.ctl.dropMade()]) {
      light.handOut("Sheet.pdf", new Uint8Array([1]));
      await gathered();
      expect(existsSync(kept)).toBe(true);
      await end();
      await gathered();
      expect(existsSync(kept)).toBe(false);
    }
    expect(lostText(["Sheet.pdf"])).toBe("Sheet.pdf wasn't saved last time. Export it again if you want it.");
    expect(lostText(["Sheet.pdf", "One.jpg"])).toBe("2 files you exported weren't saved last time. Export them again if you want them.");
  });

  test("a second panel writing the backup is told one is being written, which is no failure", async () => {
    const dir = tmpDir();
    const store = new BackupStore(dir);
    await store.begin(20);
    await store.piece(0, padZip(10));
    await expect(store.begin(20)).rejects.toThrow("a backup is already being written");
    const w = await libraryWorld({ dir, light: new FakeLight({ created: false }), debounceMs: 20 });
    // The store of the world is its own; a panel meeting that refusal is not failed.
    await w.store.begin(20);
    await w.store.piece(0, padZip(10));
    await w.ctl.writeBackup();
    expect(w.ctl.view.library.backup).not.toBe("failed");
    expect(w.ctl.view.note?.error).not.toBe(true);
  });
});

describe("the bot's tools", () => {
  test("the read-only ones answer honestly with no panel or no editor, and start nothing", async () => {
    const none = await libraryWorld({ downloaded: false, waitReady: false });
    const status = await none.tool("LibraryStatus", {});
    expect(status.text).toContain("editor bundled with MOSS");
    expect(status.text).toContain("backed up: not yet");
    expect(status.error).toBe(false);
    const list = await none.tool("LibraryList", {});
    expect(list.error).toBe(true);
    expect(list.text).toMatch(/isn't downloaded yet|isn't open|still starting/);
    expect((await none.tool("LibraryInspect", { id: 1 })).error).toBe(true);
    // Nothing was fetched: the world's `fetch` of the download was never called (the status never asks).
  });

  test("LibraryAdd copies a photo in and says the file is unchanged; LibraryList and LibraryInspect answer short", async () => {
    const files = { "home/me/Cat.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3]) };
    const w = await libraryWorld({ light: new FakeLight({ created: false }), files });
    const added = await w.tool("LibraryAdd", { path: "home/me/Cat.jpg" });
    expect(added.error).toBe(false);
    expect(added.text).toBe("Added Cat.jpg to the library as photo 100; the library holds 25 photos. The file on disk is unchanged.");
    expect(w.fs.store.get("home/me/Cat.jpg")).toEqual(files["home/me/Cat.jpg"]!);
    const list = await w.tool("LibraryList", { search: "cat" });
    expect(list.text).toBe("1 of 25 photos matching \"cat\":\n100 Cat.jpg 640x480");
    expect((await w.tool("LibraryList", {})).text.length).toBeLessThan(2000);
    const edit = await w.tool("LibraryExecute", { command: "develop.set", params: { values: { "light.exposure": 0.8 }, ids: [100] } });
    expect(edit.error).toBe(false);
    expect((await w.tool("LibraryInspect", { id: 100 })).text).toBe("photo 100: Cat.jpg 640x480\nexposure 0.8\nedits: Exposure\ndeleted: false");
    expect((await w.tool("LibraryList", { search: "cat" })).text).toContain("100 Cat.jpg 640x480 edited");
    expect((await w.tool("LibraryAdd", { path: "home/me/notes.txt" })).text).toContain("takes .jpg, .png, .webp, .tif and RAW photos");
    expect((await w.tool("LibraryAdd", { path: "home/me/shot.dng" })).text).not.toContain("RAW files have not been tried"); // refused earlier: the file doesn't exist
  });

  test("LibraryExport writes a NEW file and is refused over an existing one, the photo the library took in included, which stays byte-identical", async () => {
    const photo = Uint8Array.from([0xff, 0xd8, 0xff, 9, 9, 9]);
    const w = await libraryWorld({ light: new FakeLight({ created: false }), files: { "home/me/Cat.jpg": photo } });
    await w.tool("LibraryAdd", { path: "home/me/Cat.jpg" });
    for (const [ext, magic] of [["jpg", "jpg"], ["png", "png"], ["tif", "tif"], ["webp", "webp"]] as const) {
      const r = await w.tool("LibraryExport", { id: 100, path: `home/me/out.${ext}` });
      expect(r.error).toBe(false);
      expect(magicOf(w.fs.store.get(`home/me/out.${ext}`)!)).toBe(magic);
    }
    const over = await w.tool("LibraryExport", { id: 100, path: "home/me/Cat.jpg" });
    expect(over.error).toBe(true);
    expect(over.text).toBe("Export writes a new file, never over an existing one (the photo the library took in included): Cat.jpg already exists. Choose another name.");
    expect(w.fs.store.get("home/me/Cat.jpg")).toEqual(photo);
    expect((await w.tool("LibraryExport", { id: 100, path: "home/me/out.avif" })).text).toContain("exports .jpg, .png, .tif or .webp files");
    expect((await w.tool("LibraryExport", { id: 100, path: "home/me/out.jxl" })).error).toBe(true);
  });

  test("LibraryBackup writes a zip through MOSS's files to a new path only; LibraryRestore asks the person first, and a no restores nothing", async () => {
    const w = await libraryWorld({ light: new FakeLight({ created: false }) });
    const b = await w.tool("LibraryBackup", { path: "home/me/lib.zip" });
    expect(b.error).toBe(false);
    expect(magicOf(w.fs.store.get("home/me/lib.zip")!)).toBe("zip");
    expect((await w.tool("LibraryBackup", { path: "home/me/lib.zip" })).text).toContain("already exists");
    expect((await w.tool("LibraryBackup", { path: "home/me/lib.txt" })).text).toContain("ending .zip");
    w.answer.confirm = false;
    const no = await w.tool("LibraryRestore", { path: "home/me/lib.zip" });
    expect(no.error).toBe(true);
    expect(no.text).toBe("Not restored: the person said no.");
    expect(w.confirms).toHaveLength(1);
    expect(w.light.restores).toHaveLength(0);
    w.answer.confirm = true;
    const yes = await w.tool("LibraryRestore", { path: "home/me/lib.zip" });
    expect(yes.error).toBe(false);
    expect(w.confirms).toHaveLength(2);
    // After the card, both stand-ins are for this restore.
    expect(w.light.restores).toHaveLength(1);
    expect(w.light.restores[0]!.answerConfirm).toBe(true);
    w.fs.store.set("home/me/junk.zip", enc.encode("not a zip"));
    expect((await w.tool("LibraryRestore", { path: "home/me/junk.zip" })).text).toContain("isn't a backup zip");
    expect(w.confirms).toHaveLength(2);
  });

  test("LibraryExecute hands a long answer over whole", async () => {
    const light = new FakeLight({ created: false });
    const controls = Array.from({ length: 300 }, (_, i) => ({ id: `light.control${i}`, min: -100, max: 100 }));
    const real = light.command.bind(light);
    light.command = async (id: string, params?: unknown) => (id === "develop.controls" ? { controls } : real(id, params));
    const w = await libraryWorld({ light });
    const r = await w.tool("LibraryExecute", { command: "develop.controls" });
    expect(r.text.length).toBeGreaterThan(10_000);
    expect((JSON.parse(r.text) as { controls: unknown[] }).controls).toEqual(controls);
  });

  test("LibraryCommands gives the editor's commands a line each, those with a tool of their own left out, and finds one", async () => {
    const light = new FakeLight({ created: false });
    const real = light.command.bind(light);
    light.command = async (id: string, params?: unknown) => id === "engine.commands" ? [
      { id: "photo.rate", label: "Rate", menu: ["Photo"], shortcut: null, params: "{rating: 0..5}", enabled: true },
      { id: "edit.undo", label: "Undo", menu: ["Edit"], shortcut: "Mod+Z", params: "", enabled: false, disabled_reason: "nothing to undo" },
      { id: "file.backupLibrary", label: "Back Up Library", menu: ["File"], shortcut: null, params: "", enabled: true },
      { id: "view.grid", label: "Grid", menu: ["View"], shortcut: "G", enabled: true, ui: true },
    ] : real(id, params);
    const w = await libraryWorld({ light });
    expect((await w.tool("LibraryCommands", {})).text).toBe("3 of 3 commands:\nphoto.rate  Rate  {rating: 0..5}\nedit.undo  Undo  (not now: nothing to undo)\nview.grid  Grid");
    expect((await w.tool("LibraryCommands", { search: " RATING" })).text).toBe('1 of 3 commands matching "rating":\nphoto.rate  Rate  {rating: 0..5}');
  });

  test("LibraryCommands says so when the build of the editor has no list", async () => {
    const light = new FakeLight({ created: false });
    light.command = async (id: string) => { throw new Error(`unknown command \`${id}\``); };
    const w = await libraryWorld({ light });
    const r = await w.tool("LibraryCommands", {});
    expect(r.error).toBe(true);
    expect(r.text).toContain("this build of the editor can't list its commands");
  });

  test("LibraryList goes on after the photo named, to the last one", async () => {
    const w = await libraryWorld({ light: new FakeLight({ created: false }) });
    const first = (await w.tool("LibraryList", {})).text;
    expect(first).toStartWith("24 of 24 photos (1 to 20):\n1 sample-1.jpg");
    expect(first).toEndWith("\n4 more: pass after: 20");
    const rest = (await w.tool("LibraryList", { after: 20 })).text;
    expect(rest).toBe("24 of 24 photos (21 to 24):\n21 sample-21.jpg\n22 sample-22.jpg\n23 sample-23.jpg\n24 sample-24.jpg");
    expect((await w.tool("LibraryList", { after: 999 })).text).toContain("photo 999 isn't in this list");
  });

  test("no tool says that a new library holds sample photos: it is empty", () => {
    for (const t of TOOLS) expect(t.description).not.toMatch(/sample photos/i);
    expect(TOOLS.find((t) => t.name === "LibraryList")!.description).toContain("a new library is empty");
  });

  test("an error the editor raises reaches the tool as plain text, not a timeout", async () => {
    const w = await libraryWorld({ light: new FakeLight({ created: false }) });
    const r = await w.tool("LibraryInspect", { id: 999 });
    expect(r.error).toBe(true);
    expect(r.text).toContain("no such photo 999");
  });

  test("the editor's own backup and restore commands are not run by LibraryExecute", async () => {
    const w = await libraryWorld({ light: new FakeLight({ created: false }) });
    expect((await w.tool("LibraryExecute", { command: "file.restoreLibrary" })).text).toContain("use LibraryRestore (it asks the person first)");
    expect((await w.tool("LibraryExecute", { command: "file.backupLibrary" })).text).toContain("use LibraryBackup");
  });
});
