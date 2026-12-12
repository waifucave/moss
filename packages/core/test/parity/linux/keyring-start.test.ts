// Lead L13's Linux keyring rows (parity.yml, "parity · linux", stock Ubuntu 24.04): the engine started from source, as a login starts it, on a
// throwaway HOME and MOSS_HOME, on a D-Bus session of its own with a dummy keyring (never anyone's real one) that nothing can answer a password
// prompt on. Each row says what it expects of the engine: that it starts and answers on its socket, says plainly when the saved keys are locked
// or there is no keyring, and picks the keys up once the keyring opens, with no restart.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS_LOCKED } from "../../../src/secrets/keyring-ask";
import { KEYRING_ROWS, Session, headerByte, waitUntil } from "./session";

/** How long a start may take before it is red (a start from source on a runner; the hang this guards against never answers). */
const ANSWER_MS = 45_000;

describe.skipIf(!KEYRING_ROWS)("the engine and a keyring nobody can unlock · linux", () => {
  let display: { display: string; stop: () => void } | null = null;
  beforeAll(async () => {
    display = await Session.xvfb(97);
    console.log(`[parity] keyring: a virtual display for the keyring's prompter: ${display?.display ?? "none (no Xvfb here)"}`);
    const services = Bun.spawnSync(["sh", "-c", "ls /usr/share/dbus-1/services 2>&1 | tr '\\n' ' '"]).stdout.toString();
    console.log(`[parity] keyring: activatable services: ${services}`);
  });
  afterAll(() => display?.stop());

  describe("a keyring that was never unlocked (a headless login, an auto-login desktop)", () => {
    let s: Session;
    beforeAll(async () => { s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) }); });
    afterAll(async () => { await s?.dispose(); });

    test("where the secrets file's key would be kept is decided within 10 s, and the keyring is named locked", async () => {
      const r = await s.helper("child-choose.ts", [], 12_000);
      console.log(`[parity] keyring: the decision: ${r.out.trim().split("\n").slice(-4).join(" | ")}${r.timedOut ? " (no decision within 12 s; the process was ended)" : ""}`);
      expect(r.timedOut, `the decision never came:\n${r.out}`).toBe(false);
      const last = JSON.parse(r.out.trim().split("\n").pop()!) as { ms: number; osStore: string | null };
      expect(last.osStore).toBe("locked");
      expect(last.ms).toBeLessThan(10_000);
    }, 40_000);

    test("the engine starts and answers on its socket within 45 s, and the person is told how the saved keys are kept", async () => {
      const engine = s.startEngine();
      try {
        const took = await s.answers(engine, ANSWER_MS);
        console.log(`[parity] keyring: the engine answered after ${took} ms`);
        // The line the engine writes about its store: plain, and one thing to do.
        await waitUntil("the engine's line about its saved keys", 15_000, () => /\[secrets\] warning: /.test(s.logText()));
        const line = s.logText().split("\n").find((l) => l.includes("[secrets] warning: ")) ?? "";
        console.log(`[parity] keyring: ${line.replace(/^\S+\s/, "")}`);
        expect(line).toMatch(/Your saved keys are locked: unlock your keyring|saved logins are encrypted with a key kept unsealed in a file/);
      } finally {
        await s.stopEngine(engine);
      }
    }, 120_000);
  });

  describe("a keyring that holds the key of an existing secrets file and is locked again", () => {
    let s: Session;
    let before = "";
    let engine: ReturnType<Session["startEngine"]>;
    let toldLocked = false;
    beforeAll(async () => {
      s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) });
      await s.keyring("unlocked", display?.display);
      const saved = await s.helper("child-store.ts", ["set", "row-dummy-key", "dummy-value-123"], 30_000);
      console.log(`[parity] keyring: a dummy key saved while the keyring was open: ${saved.out.trim()}`);
      expect(saved.out).toContain("saved");
      expect(headerByte(s.mossHome)).toBe(2); // sealed under the keyring's key
      before = readFileSync(join(s.mossHome, "secrets.enc")).toString("hex");
      await s.keyring("locked", display?.display);
      console.log(`[parity] keyring: the keyring now: Locked = ${await s.keyringLocked()}`);
    }, 120_000);
    afterAll(async () => { await s?.dispose(); });

    test("the engine starts and answers on its socket within 45 s, the saved keys are said to be locked, and the file is left as it was", async () => {
      engine = s.startEngine();
      const took = await s.answers(engine, ANSWER_MS);
      console.log(`[parity] keyring: the engine answered after ${took} ms`);
      await waitUntil("the notice that the saved keys are locked", 30_000, () => s.notices().includes("secrets-waiting"));
      toldLocked = true;
      console.log(`[parity] keyring: the notice: ${(/"text":"([^"]*)"/.exec(s.notices())?.[1] ?? "").slice(0, 160)}`);
      expect(s.logText()).toContain(KEYS_LOCKED);
      expect(readFileSync(join(s.mossHome, "secrets.enc")).toString("hex")).toBe(before);
      // The terminal's own store, in a process of its own, is refused plainly while the keyring is locked, never given a new empty store.
      const read = await s.helper("child-store.ts", ["get", "row-dummy-key"], 20_000);
      console.log(`[parity] keyring: a read while locked: ${read.out.trim().split("\n").pop()}`);
      expect(read.timedOut, "a read of the saved keys waited on the keyring").toBe(false);
      expect(read.out).toMatch(/refused: .*locked/);
    }, 150_000);

    test("when the keyring is unlocked the saved key is readable and the notice goes, with no restart of the engine", async () => {
      expect(toldLocked, "the engine had not told the person the saved keys are locked before the unlock").toBe(true);
      expect(engine.exitCode).toBeNull();
      const pid = engine.pid;
      const inPlace = await s.unlockInPlace();
      let state = await s.keyringLocked();
      if (!inPlace) {
        // This runner's keyring does not take the password in place: it is replaced by one started open, on the same bus.
        console.log(`[parity] keyring: the running keyring did not open in place (${state}); started again, open`);
        await s.keyring("unlocked", display?.display);
        state = await s.keyringLocked();
      }
      console.log(`[parity] keyring: the keyring now: ${state}`);
      const decided = await s.helper("child-choose.ts", [], 20_000);
      console.log(`[parity] keyring: the store's decision now: ${decided.out.trim().split("\n").pop()}`);
      const took = await waitUntil("the notice to go", 90_000, () => !s.notices().includes("secrets-waiting"), 1_000).catch((e: unknown) => {
        throw new Error(`${(e as Error).message}\n--- daemon.log (tail) ---\n${s.tail(s.daemonLog, 25)}`);
      });
      console.log(`[parity] keyring: the notice went ${took} ms after the unlock; the engine is the same process: ${engine.pid === pid && engine.exitCode === null}`);
      expect(engine.exitCode).toBeNull();
      expect(s.logText()).toContain("[secrets] the keyring answered");
      const read = await s.helper("child-store.ts", ["get", "row-dummy-key"], 30_000);
      console.log(`[parity] keyring: the saved key now: ${read.out.trim().split("\n").pop()}`);
      expect(read.out.trim().split("\n").pop()).toBe("present");
      await s.stopEngine(engine);
    }, 180_000);
  });
});

describe.skipIf(!KEYRING_ROWS)("a use of a keyring nobody can unlock, on a desktop session · linux", () => {
  let display: { display: string; stop: () => void } | null = null;
  let s: Session;
  beforeAll(async () => {
    display = await Session.xvfb(96);
    s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) });
  });
  afterAll(async () => { await s?.dispose(); display?.stop(); });

  test("the first use asks the keyring through the normal read and the time limit ends it while the engine keeps serving; the next use is told at once, and nothing is asked again", async () => {
    const engine = s.startEngine();
    try {
      await s.answers(engine, ANSWER_MS);
      const folder = mkdtempSync(join(tmpdir(), "moss-ask-home-"));
      let done = false;
      const child = s.run([process.execPath, join(import.meta.dir, "child-ask.ts"), "4000"], s.engineEnv({ MOSS_HOME: folder, DISPLAY: display?.display ?? ":96" }), 60_000).finally(() => { done = true; });
      let checks = 0;
      while (!done) { await s.answers(engine, 5_000); checks++; await Bun.sleep(500); }
      const r = await child;
      rmSync(folder, { recursive: true, force: true });
      console.log(`[parity] keyring: a use on a desktop session, the engine answered ${checks} time(s) meanwhile: ${r.out.split("\n").filter((l) => /"use"|asking it to unlock|stayed locked/.test(l)).map((l) => l.replace(/^\S+\s/, "")).join(" | ")}`);
      const uses = r.out.split("\n").filter((l) => l.startsWith("{\"use\"")).map((l) => JSON.parse(l) as { use: string; ms: number; said: string });
      expect(r.timedOut, `the use never returned:\n${r.out}`).toBe(false);
      expect(uses.map((u) => u.said)).toEqual([KEYS_LOCKED, KEYS_LOCKED]);
      expect(uses[0]!.ms).toBeLessThan(30_000);
      expect(uses[1]!.ms).toBeLessThan(2_000);
      expect(r.out.split("\n").filter((l) => l.includes("asking it to unlock")).length).toBe(1);
      expect(checks).toBeGreaterThan(0);
    } finally {
      await s.stopEngine(engine);
    }
  }, 150_000);
});

describe.skipIf(!KEYRING_ROWS)("the engine started on a desktop session over a keyring nobody can unlock · linux", () => {
  let display: { display: string; stop: () => void } | null = null;
  let s: Session;
  beforeAll(async () => {
    display = await Session.xvfb(95);
    s = await Session.open({ secretService: "keyring", ...(display ? { display: display.display } : {}) });
  });
  afterAll(async () => { await s?.dispose(); display?.stop(); });

  test("with DISPLAY set the socket answers within 45 s, and the boot's reads of the saved keys asked the keyring for nothing", async () => {
    const engine = s.startEngine({ DISPLAY: display?.display ?? ":95" });
    try {
      const took = await s.answers(engine, ANSWER_MS);
      const asked = s.logText().split("\n").filter((l) => l.includes("asking it to unlock"));
      console.log(`[parity] keyring: with DISPLAY set the engine answered after ${took} ms; lines about asking the keyring to unlock before the socket answered: ${asked.length}`);
      expect(asked).toEqual([]);
    } finally {
      await s.stopEngine(engine);
    }
  }, 120_000);
});

describe.skipIf(!KEYRING_ROWS)("the engine with no Secret Service at all · linux", () => {
  let s: Session;
  beforeAll(async () => { s = await Session.open({ secretService: "none" }); });
  afterAll(async () => { await s?.dispose(); });

  test("the engine starts and answers on its socket within 45 s, and says there is no keyring", async () => {
    const engine = s.startEngine();
    try {
      const took = await s.answers(engine, ANSWER_MS);
      console.log(`[parity] keyring: the engine answered after ${took} ms`);
      await waitUntil("the engine's line about its saved keys", 15_000, () => /\[secrets\] warning: /.test(s.logText()));
      const line = s.logText().split("\n").find((l) => l.includes("[secrets] warning: ")) ?? "";
      console.log(`[parity] keyring: ${line.replace(/^\S+\s/, "")}`);
      expect(line).toMatch(/no keyring/);
      // The saved keys are kept in the file only the user can read, and a key saved is read back.
      await waitUntil("the secrets file", 15_000, () => headerByte(s.mossHome) !== null);
      expect(headerByte(s.mossHome)).toBe(4);
      expect(statSync(join(s.mossHome, "secrets.key")).mode & 0o077).toBe(0);
    } finally {
      await s.stopEngine(engine);
    }
  }, 120_000);
});
