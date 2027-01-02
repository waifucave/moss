// What the engine and MOSS Screen say to each other when a locked Mac is opened (screen/unlock.ts). MOSS Screen is a stand-in program, the password made up.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUnlockHelper } from "../../src/screen/binary";
import { spawnProcess } from "../../src/screen/process";
import { forgetUnlockPassword, MossScreenOpener, UnlockNoted } from "../../src/screen/unlock";

const closing: (() => void)[] = [];
afterEach(() => { for (const c of closing.splice(0)) c(); });

/** Answers each line as MOSS Screen does (native/screen/macos, UnlockPart.swift). */
const STAND_IN = `
let kept = false, held = false, buf = "";
const say = (ev, more = {}) => process.stdout.write(JSON.stringify({ ev, kept, ...more }) + "\\n");
process.stdin.on("data", (d) => { buf += d; const lines = buf.split("\\n"); buf = lines.pop(); for (const l of lines) { const m = JSON.parse(l);
  if (m.op === "state") say("kept");
  else if (m.op === "enter") { if (m.password !== "made up") say("wrong"); else { held = true; say("entered"); } }
  else if (m.op === "unlock") { const ok = m.with === "typed" ? held : kept; if (m.with === "typed") held = false; if (ok && m.keep === true) kept = true; say(ok ? "unlocked" : "none"); }
  else if (m.op === "lock") say("locked");
  else if (m.op === "forget") { kept = false; say("kept"); } } });
process.stdin.on("end", () => process.exit(0));
`;
/** Ends by itself once it has opened the screen; the one started after it knows of that only what it is told. */
const DIES_ONCE = STAND_IN.replace('say(ok ? "unlocked" : "none"); }', 'say(ok ? "unlocked" : "none"); setTimeout(() => process.exit(1), 10); }').replace('else if (m.op === "lock") say("locked");', 'else if (m.op === "watch") say("watching"); else if (m.op === "lock") say(m.opened ? "locked" : "theirs");');
const until = async (ok: () => boolean): Promise<void> => { const end = Date.now() + 5_000; while (!ok()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
function opener(script = STAND_IN, stepMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), "moss-unlock-")), file = join(dir, "stand-in.mjs"), log: string[] = [], noted: boolean[] = [];
  writeFileSync(file, script);
  let starts = 0;
  const o = new MossScreenOpener({ start: (io) => { starts++; return spawnProcess([process.execPath, file], io); }, log: (l) => log.push(l), noted: (k) => noted.push(k), againMs: 5, ...(stepMs === undefined ? {} : { stepMs }) });
  closing.push(() => o.close());
  return { o, log, noted, starts: () => starts };
}

describe("the steps", () => {
  test("a wrong password is said, the right one opens the screen and is kept with it, and it is locked again; no line of the log has it", async () => {
    const { o, log, noted, starts } = opener();
    expect(await o.kept()).toBe(false);
    expect(await o.enter("another")).toBe(false);
    expect(await o.enter("made up")).toBe(true);
    expect(await o.kept()).toBe(false);
    expect(await o.unlock("typed-and-keep")).toBe("unlocked");
    expect(await o.kept()).toBe(true);
    await o.lock();
    await o.forget();
    expect(await o.kept()).toBe(false);
    expect([starts(), noted.at(-1), log.join("\n").includes("made up")]).toEqual([1, false, false]);
    expect(log).toEqual(["[unlock] unlocked", "[unlock] locked again"]);
  });

  test("what MOSS Screen starts with is checked before it is started, once while it runs; where that is refused nothing is started and the log says so", async () => {
    const order: string[] = [], log: string[] = [];
    let refuse = true;
    const o = new MossScreenOpener({
      ready: async () => { await Bun.sleep(5); order.push("checked"); if (refuse) throw new Error("no"); },
      start: () => { order.push("started"); return { write: () => {}, kill: () => {} } as never; }, log: (l) => log.push(l), stepMs: 20,
    });
    closing.push(() => o.close());
    expect(await o.kept()).toBe(undefined);
    expect([order, log]).toEqual([["checked"], ["[unlock] MOSS Screen couldn't be started"]]);
    refuse = false;
    await o.kept();
    expect(order).toEqual(["checked", "checked", "started"]);
  });

  test("one typed for this once opens it once and isn't kept; the kept one is used only when it is asked for", async () => {
    const { o } = opener();
    await o.enter("made up");
    expect([await o.unlock("typed"), await o.kept(), await o.unlock("typed"), await o.unlock("kept")]).toEqual(["unlocked", false, "none", "none"]);
    await o.enter("made up");
    await o.unlock("typed-and-keep");
    expect([await o.unlock("typed"), await o.unlock("kept")]).toEqual(["none", "unlocked"]);
  });

  test("a program that ends or says nothing opens nothing, and the next step starts it again", async () => {
    const ends = opener("process.exit(0)");
    expect([await ends.o.unlock("typed"), await ends.o.kept()]).toEqual(["unexpected", undefined]);
    await expect(ends.o.enter("made up")).rejects.toThrow("didn't take the password");
    const silent = opener("process.stdin.resume()", 80);
    expect(await silent.o.unlock("typed")).toBe("unexpected");
  });

  test("MOSS Screen ends while the screen is open: another one goes on watching, and locks it when the agent is done", async () => {
    const { o, log, starts } = opener(DIES_ONCE);
    expect(await o.enter("made up")).toBe(true);
    expect(await o.unlock("typed")).toBe("unlocked");
    await until(() => starts() === 2);
    await o.lock();
    expect(log).toEqual(["[unlock] unlocked", "[unlock] MOSS Screen ended while the screen was open: started again", "[unlock] locked again"]);
  });

  test("once the person uses the Mac nothing is locked under their hands; a lock that didn't take is tried again", async () => {
    const theirs = opener(STAND_IN.replace('say(ok ? "unlocked" : "none");', 'say(ok ? "unlocked" : "none"); say("used");'));
    await theirs.o.enter("made up");
    await theirs.o.unlock("typed");
    await Bun.sleep(20);
    await theirs.o.lock();
    expect(theirs.log).toEqual(["[unlock] unlocked"]);
    const slow = opener(STAND_IN.replace('else if (m.op === "lock") say("locked");', 'else if (m.op === "lock") say((globalThis.n = (globalThis.n ?? 0) + 1) < 3 ? "open" : "locked");'));
    await slow.o.enter("made up");
    await slow.o.unlock("typed");
    await slow.o.lock();
    expect(slow.log).toEqual(["[unlock] unlocked", "[unlock] locked again"]);
  });

  test("only a Mac with MOSS Screen has it", () => {
    const io = { data: () => {}, exit: () => {} };
    expect([startUnlockHelper(io, { platform: "win32" }), startUnlockHelper(io, { platform: "linux" }), startUnlockHelper(io, { platform: "darwin", execPath: "/nowhere/moss-core", realpath: (p) => p, exists: () => false })]).toEqual([undefined, undefined, undefined]);
  });
});

test("an erase deletes a kept password, and starts nothing where none is kept", async () => {
  const home = mkdtempSync(join(tmpdir(), "moss-unlock-home-")), noted = new UnlockNoted(home), dir = mkdtempSync(join(tmpdir(), "moss-unlock-"));
  writeFileSync(join(dir, "s.mjs"), STAND_IN);
  let starts = 0;
  const start = (io: Parameters<typeof spawnProcess>[1]) => { starts++; return spawnProcess([process.execPath, join(dir, "s.mjs")], io); };
  await forgetUnlockPassword(home, start);
  expect(starts).toBe(0);
  noted.set(true);
  await forgetUnlockPassword(home, start);
  expect([starts, new UnlockNoted(home).kept]).toEqual([1, false]);
});
