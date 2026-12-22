// How MOSS starts: no debugging door (debug-guard.ts), and where its answer key is kept (answer-key.ts `vaultChoice`,
// `fileVault`): the dev app's key stays across starts in its own user data, a packaged app's is in the OS's store, a test
// or headless run's in memory (or the acceptance's kept file).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileVault, ProgramAnswerKey, safeStorageVault, vaultChoice, type SafeStorageLike } from "../src/main/answer-key";
import { RpcCallError } from "../src/main/client";
import { refusedLaunchSwitches } from "../src/main/debug-guard";

const dir = mkdtempSync(join(tmpdir(), "moss-launch-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("no debugging door", () => {
  const none = () => false;
  test("a packaged app refuses the DevTools port, the inspector and the net log", () => {
    expect(refusedLaunchSwitches({ argv: ["MOSS", "--remote-debugging-port=9222", "--inspect", "--log-net-log=/tmp/x"], hasSwitch: none, packaged: true, env: {} })).toEqual(["inspect", "log-net-log", "remote-debugging-port"]);
    // Chromium's own command line counts as well as the arguments.
    expect(refusedLaunchSwitches({ argv: ["MOSS"], hasSwitch: (n) => n === "remote-debugging-pipe", packaged: true, env: {} })).toEqual(["remote-debugging-pipe"]);
    // The dev opt-in is never read by a packaged app.
    expect(refusedLaunchSwitches({ argv: ["MOSS", "--inspect"], hasSwitch: none, packaged: true, env: { MOSS_DEV_DEBUG: "1" } })).toEqual(["inspect"]);
  });

  test("the dev app debugs only on its opt-in; a test build's DevTools port alone, never the pipe or the address", () => {
    expect(refusedLaunchSwitches({ argv: ["e", "--inspect"], hasSwitch: none, packaged: false, env: {} })).toEqual(["inspect"]);
    expect(refusedLaunchSwitches({ argv: ["e", "--inspect"], hasSwitch: none, packaged: false, env: { MOSS_DEV_DEBUG: "1" } })).toEqual([]);
    expect(refusedLaunchSwitches({ argv: ["e", "--remote-debugging-port=0"], hasSwitch: none, packaged: false, env: {}, testDebug: true })).toEqual([]);
    expect(refusedLaunchSwitches({ argv: ["e", "--remote-debugging-port=0", "--remote-debugging-address=0.0.0.0", "--remote-debugging-pipe"], hasSwitch: none, packaged: false, env: {}, testDebug: true })).toEqual(["remote-debugging-address", "remote-debugging-pipe"]);
  });
});

describe("where the answer key is kept", () => {
  const base = { packaged: false, headless: false, testBuild: false, profile: "dist" as const, platform: "darwin" as const };
  test("the dev app as MOSS Code's: memory from the checkout (a new key each start), the OS's store when packaged", () => {
    expect(vaultChoice({ ...base, profile: "dev" })).toEqual({ kind: "memory" });
    // The dev copy keeps its key in the OS's store, so its restarts ask nothing; never a file, never headless or test-marked.
    const dev = { ...base, profile: "dev" as const, devCopy: true };
    expect(vaultChoice(dev)).toEqual({ kind: "safe-storage" });
    expect(vaultChoice({ ...dev, headless: true })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...dev, testBuild: true })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...dev, profile: "dist" })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...base, profile: "dev", packaged: true })).toEqual({ kind: "safe-storage" });
  });

  test("no real build writes the key to a file: only a test-marked headless run given the acceptance's absolute path does", () => {
    for (const packaged of [false, true]) for (const headless of [false, true]) for (const profile of ["dist", "dev"] as const) {
      for (const platform of ["darwin", "linux", "win32"] as const) for (const linuxPlainText of [false, true]) for (const testKeyFile of [undefined, "/tmp/key"]) {
        const o = { packaged, headless, profile, platform, linuxPlainText, ...(testKeyFile !== undefined ? { testKeyFile } : {}) };
        expect(vaultChoice({ ...o, testBuild: false }).kind).not.toBe("file");
        if (!headless) expect(vaultChoice({ ...o, testBuild: true }).kind).not.toBe("file");
      }
    }
    // And main makes a file vault from that choice alone, its path read only inside the test-build label.
    const main = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
    expect(main.match(/fileVault\(/g)?.length).toBe(1);
    expect(main).toContain('if (choice.kind === "file") return fileVault(choice.file);');
    expect(main).toContain('const testKeyFile = typeof __MOSS_TEST_BUILD__ === "string" ? process.env.MOSS_TEST_ANSWER_KEY : undefined;');
    expect(main).not.toContain("answer-key.dev");
  });

  test("a packaged dist app: the OS's store; Linux's plain-text store: memory", () => {
    expect(vaultChoice({ ...base, packaged: true })).toEqual({ kind: "safe-storage" });
    expect(vaultChoice({ ...base, packaged: true, platform: "linux", linuxPlainText: true })).toEqual({ kind: "memory" });
  });

  test("headless or test-marked runs: memory, or the acceptance's kept file (an absolute path, a test-marked headless run only)", () => {
    expect(vaultChoice({ ...base, headless: true, profile: "dev" })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...base, testBuild: true })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...base, testBuild: true, headless: true, testKeyFile: "/tmp/key" })).toEqual({ kind: "file", file: "/tmp/key" });
    expect(vaultChoice({ ...base, testBuild: true, headless: true, testKeyFile: "relative/key" })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...base, headless: true, testKeyFile: "/tmp/key" })).toEqual({ kind: "memory" });
    expect(vaultChoice({ ...base })).toEqual({ kind: "memory" });
  });

  test("the acceptance's kept key is the same key after a restart, in a file only its owner reads", () => {
    const file = join(dir, "run", "moss-answer-key");
    const first = new ProgramAnswerKey(fileVault(file));
    const key = first.publicKey();
    // Owner-only where the OS keeps POSIX modes (Windows has none: its file is in the user's own profile folder).
    if (process.platform !== "win32") expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    expect(new ProgramAnswerKey(fileVault(file)).publicKey()).toBe(key);
    expect(fileVault(file).held).toBe("none");
  });
});

/** The OS's store as safeStorage gives it: a reversible stand-in (no real store is touched), which can be locked. */
function fakeStore(): SafeStorageLike & { locked: boolean } {
  const store = {
    locked: false,
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`sealed:${Buffer.from(plain).toString("hex")}`),
    decryptString: (b: Buffer) => {
      if (store.locked) throw new Error("the store refused");
      const t = b.toString();
      if (!t.startsWith("sealed:")) throw new Error("not sealed");
      return Buffer.from(t.slice(7), "hex").toString();
    },
  };
  return store;
}

describe("a packaged MOSS's key across restarts", () => {
  test("an ordinary restart reads the same key from the OS's store, so the engine is asked nothing", () => {
    const file = join(dir, "packaged", "answer-key");
    const store = fakeStore();
    const key = new ProgramAnswerKey(safeStorageVault(file, store, "darwin")).publicKey();
    expect(new ProgramAnswerKey(safeStorageVault(file, store, "darwin")).publicKey()).toBe(key);
    expect(readFileSync(file, "utf8").startsWith("sealed:")).toBe(true);
  });

  test("a start that can't read the kept key never writes over it: the next start that can read it has the same key", () => {
    const file = join(dir, "locked", "answer-key");
    const store = fakeStore();
    const key = new ProgramAnswerKey(safeStorageVault(file, store, "darwin")).publicKey();
    const kept = readFileSync(file);
    store.locked = true;
    const lines: string[] = [];
    const stand = new ProgramAnswerKey(safeStorageVault(file, store, "darwin", (l) => lines.push(l))).publicKey();
    expect(stand).not.toBe(key);
    expect(readFileSync(file).equals(kept)).toBe(true);
    expect(lines.some((l) => l.includes("kept as it is"))).toBe(true);
    store.locked = false;
    expect(new ProgramAnswerKey(safeStorageVault(file, store, "darwin")).publicKey()).toBe(key);
    // No store at all: nothing is written, the key is never a plain file.
    const none = join(dir, "none", "answer-key");
    expect(() => new ProgramAnswerKey(safeStorageVault(none, { ...fakeStore(), isEncryptionAvailable: () => false }, "linux")).publicKey()).toThrow();
    expect(existsSync(none)).toBe(false);
  });

  test("an engine that holds another key for MOSS (no hand-over can replace it) is said once, not asked again forever", async () => {
    let calls = 0;
    const client = { request: async () => { calls++; throw new RpcCallError(-32600, "this program already has an answer key: replacing it takes the current key's hand-over"); } };
    const key = new ProgramAnswerKey(fileVault(join(dir, "held", "key")));
    const state = await key.register(client, "studio0000000000000", () => true, [1]);
    expect(state.kind).toBe("refused");
    expect(state.kind === "refused" && state.why).toContain("holds another answer key for MOSS");
    expect(calls).toBe(1);
    // Any other invalid request (a connection closing, say) is tried again.
    let other = 0;
    const closing = { request: async <T,>(): Promise<T> => { other++; if (other === 1) throw new RpcCallError(-32600, "already authenticated — open a new connection to change role"); return { applied: true } as T; } };
    expect((await new ProgramAnswerKey(fileVault(join(dir, "held", "key2"))).register(closing, "studio0000000000000", () => true, [1])).kind).toBe("registered");
    expect(other).toBe(2);
  });

  test("its earlier key lost: the engine's card waits, MOSS says so in plain words and asks again, and is registered once the yes lands (lane XC, xc-6b)", async () => {
    const { KEY_LOST_WORDS } = await import("../src/main/answer-key");
    let calls = 0;
    const seen: string[] = [];
    const key = new ProgramAnswerKey(fileVault(join(dir, "lost", "key")));
    const client = {
      request: async <T,>(): Promise<T> => {
        calls++;
        if (calls === 1) return { applied: false, card: "card_lost" } as T;
        const now = key.state;
        if (now.kind === "waiting") seen.push(now.why);
        return { applied: true } as T;
      },
    };
    expect((await key.register(client, "studio0000000000000", () => true, [1])).kind).toBe("registered");
    expect(calls).toBe(2);
    expect(seen).toEqual([KEY_LOST_WORDS]);
    expect(KEY_LOST_WORDS).toContain("moss device key reset moss");
  });

  test("the card about MOSS's own new key: named by the engine's answer while it waits, and known by what it asks before that", async () => {
    const { isOwnKeyCard, OWN_KEY_CARD_WORDS } = await import("../src/main/answer-key");
    let named: unknown;
    const key = new ProgramAnswerKey(fileVault(join(dir, "lost2", "key")));
    let calls = 0;
    const client = { request: async <T,>(): Promise<T> => { calls++; if (calls === 1) return { applied: false, card: "card_lost" } as T; named = key.state; return { applied: true } as T; } };
    await key.register(client, "studio0000000000000", () => true, [1]);
    expect(named).toMatchObject({ kind: "waiting", card: "card_lost" });
    const ask = { id: "card_lost", kind: "change", change: "answer-key-lost", options: [{ kind: "approve" }, { kind: "deny" }] };
    const waiting = { kind: "waiting" as const, why: "lost", card: "card_lost" };
    // While it waits: exactly the card the engine named, never another program's card of the same kind.
    expect(isOwnKeyCard(ask, waiting)).toBe(true);
    expect(isOwnKeyCard({ ...ask, id: "card_other" }, waiting)).toBe(false);
    // Drawn before the engine's answer came: a lost key's card that asks (a No to give) is MOSS's while its key isn't registered.
    expect(isOwnKeyCard(ask, { kind: "unregistered" })).toBe(true);
    expect(isOwnKeyCard(ask, { kind: "waiting", why: "not served yet" })).toBe(true);
    // The OK-only notice after a terminal reset, any other card, and any card once the key is registered or refused: MOSS's usual card.
    expect(isOwnKeyCard({ ...ask, options: [{ kind: "approve" }] }, { kind: "unregistered" })).toBe(false);
    expect(isOwnKeyCard({ id: "card_x", kind: "tool", options: [{ kind: "approve" }, { kind: "deny" }] }, { kind: "unregistered" })).toBe(false);
    expect(isOwnKeyCard(ask, { kind: "registered" })).toBe(false);
    expect(isOwnKeyCard(ask, { kind: "refused", why: "held" })).toBe(false);
    // The line says where it is answered: MOSS Code here, another device, or the terminal.
    for (const w of ["MOSS Code on this environment", "another of your devices", "moss device key reset moss"]) expect(OWN_KEY_CARD_WORDS).toContain(w);
  });
});

describe("the render's size", () => {
  test("--moss-render-scale=2 asks for twice the pixels of a render only; the default and any other value leave it unset", async () => {
    const { parseLaunchArgs } = await import("../src/main/identity");
    expect(parseLaunchArgs(["x", "--moss-render=/tmp/o"]).renderScale).toBeUndefined();
    expect(parseLaunchArgs(["x", "--moss-render=/tmp/o", "--moss-render-scale=2"]).renderScale).toBe(2);
    expect(parseLaunchArgs(["x", "--moss-render=/tmp/o", "--moss-render-scale=3"]).renderScale).toBeUndefined();
    expect(parseLaunchArgs(["x", "--moss-render-scale=2"]).renderScale).toBeUndefined();
  });
});

describe("--quit", () => {
  test("it asks MOSS to quit, alone or beside Chromium's own flags; without it nothing quits", async () => {
    const { parseLaunchArgs } = await import("../src/main/identity");
    expect(parseLaunchArgs(["moss-app", "--quit"]).quit).toBe(true);
    expect(parseLaunchArgs(["moss-app", "--no-sandbox", "--quit", "--enable-features=UseOzonePlatform", "--ozone-platform=wayland"]).quit).toBe(true);
    expect(parseLaunchArgs(["moss-app"]).quit).toBe(false);
    expect(parseLaunchArgs(["moss-app", "--no-sandbox", "--moss-headless"])).toMatchObject({ quit: false, headless: true });
    // A flag that only contains the word is not it.
    expect(parseLaunchArgs(["moss-app", "--quiet", "--quit-now"]).quit).toBe(false);
  });
});

describe("a first launch that carries --quit", () => {
  test("exits at the start, after the single-instance lock (so a running MOSS still hears it) and before anything opens", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(import.meta.dir, "../src/main/index.ts"), "utf8");
    const lock = src.indexOf("if (!app.requestSingleInstanceLock())");
    const first = src.indexOf("} else if (args.quit) {", lock);
    const start = src.indexOf("gpuGuard.ownStart();", lock);
    expect(lock).toBeGreaterThan(0);
    expect(first).toBeGreaterThan(lock);
    expect(start).toBeGreaterThan(first);
    expect(src.slice(first, start)).toContain("app.exit(0)");
    expect(src).toContain("if (parseLaunchArgs(argv).quit) app.quit();");
  });
});
