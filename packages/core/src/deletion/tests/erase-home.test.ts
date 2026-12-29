// Erase everything (the deletion lane, item 5): the path checks first (links, hard links, `..`, the user's home, `/`,
// another install's home, a project), then what goes and what stays. Every test works in its own temp folders; the
// secrets are a memory store's, never a Keychain.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeychainValues, memoryVault, MossSecretStore } from "../../secrets/moss-secret-store";
import { Secret } from "../../contracts/secret-store";
import { OLD_INSTALL_HOME_DIR } from "../../other-installs";
import { dropMossOsItems, ensureHomeMarker, ERASE_NOT_COUNTED, eraseHome, eraseLeftKinds, eraseResultPath, eraseSignalPath, eraseStartedPath, homeMarkerPath, recogniseMossHome, takeEraseSignalAtStart, writeEraseResult, writeEraseSignal } from "../erase-home";
import { bootstrapMossDir } from "../../moss-dir";
import { osStoreItemNames } from "../../secrets/file-backend";
import { runErase } from "../erase-command";
import { homeEraseMethods } from "../erase-rpc";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  made.push(d);
  return d;
};

/** A MOSS home as the engine lays it out, under a fake user home. */
function world() {
  const user = temp("moss-erase-user-");
  const home = join(user, ".moss");
  for (const d of ["run", "logs", "sessions", "transcripts/alpha", "bots/alpha/memory"]) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, "settings.json"), "{}");
  writeFileSync(join(home, "transcripts", "alpha", "b_alpha.ndjson"), "SENTINEL conversation");
  const outside = temp("moss-erase-outside-");
  writeFileSync(join(outside, "keep.txt"), "the person's file");
  return { user, home, outside };
}

describe("erase: which folder", () => {
  test("a MOSS home is recognised; the user's home, /, a project and a folder that isn't one are refused", () => {
    const w = world();
    expect(recogniseMossHome(w.home, w.user)).toMatchObject({ ok: true });
    expect(recogniseMossHome(w.user, w.user).ok).toBe(false);
    expect(recogniseMossHome("/", w.user).ok).toBe(false);
    expect(recogniseMossHome(w.outside, w.user).ok).toBe(false);
    mkdirSync(join(w.home, ".git"));
    expect(recogniseMossHome(w.home, w.user).ok).toBe(false);
  });

  test("a parent of the user's home is refused even if it holds MOSS's folders", () => {
    const w = world();
    const above = join(w.user, "..");
    expect(recogniseMossHome(above, w.user).ok).toBe(false);
  });

  test("`..` in the path is resolved before the checks", () => {
    const w = world();
    expect(recogniseMossHome(join(w.home, "logs", ".."), w.user)).toMatchObject({ ok: true });
    expect(recogniseMossHome(join(w.home, ".."), w.user).ok).toBe(false);
  });

  test("another install's home is refused", () => {
    const w = world();
    const previous = join(w.user, OLD_INSTALL_HOME_DIR);
    for (const d of ["run", "logs", "sessions"]) mkdirSync(join(previous, d), { recursive: true });
    expect(recogniseMossHome(previous, w.user).ok).toBe(false);
  });

  test("a home given as a link to a folder that isn't a MOSS home is refused", () => {
    const w = world();
    const link = join(w.user, "fake-home");
    symlinkSync(w.outside, link);
    expect(recogniseMossHome(link, w.user).ok).toBe(false);
  });
});

describe("erase: what goes and what stays", () => {
  test("the home and MOSS's secrets go; links inside are removed as links; a hard link only loses this name", async () => {
    const w = world();
    // A link to a file and one to a folder outside the home, planted inside it.
    symlinkSync(join(w.outside, "keep.txt"), join(w.home, "logs", "planted-file"));
    symlinkSync(w.outside, join(w.home, "bots", "alpha", "planted-dir"));
    // A hard link inside the home to a file outside it.
    linkSync(join(w.outside, "keep.txt"), join(w.home, "hard"));
    const store = new MossSecretStore({ home: w.home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    await store.set({ owner: { kind: "device" }, name: "account:session" }, new Secret("PROBE_SECRET=dummy123"), { synced: false });
    await store.set({ owner: { kind: "plugin", pluginId: "acme/thing" }, name: "api-key" }, new Secret("dummy456"), { synced: true });
    const out = await eraseHome({ home: w.home, userHome: w.user, secrets: store });
    expect(out.secrets).toBe(2);
    expect(existsSync(w.home)).toBe(false);
    expect(readFileSync(join(w.outside, "keep.txt"), "utf8")).toBe("the person's file");
    expect(out.keeps.length).toBeGreaterThan(0);
  });

  test("the folder of files phones sent to coding sessions, beside the home, goes too; a link there is unlinked, not followed", async () => {
    const w = world();
    const received = `${w.home}-received`;
    mkdirSync(join(received, "c_abc", "phone-1"), { recursive: true });
    writeFileSync(join(received, "c_abc", "phone-1", "a.pdf"), "pdf");
    symlinkSync(w.outside, join(received, "planted"));
    await eraseHome({ home: w.home, userHome: w.user });
    expect(existsSync(received)).toBe(false);
    expect(readFileSync(join(w.outside, "keep.txt"), "utf8")).toBe("the person's file");
  });

  test("MOSS's items in the OS store the store doesn't list go too: the daemon's tokens, inherited names, the file's key; another service's stay", async () => {
    const w = world();
    const vaults = new Map<string, ReturnType<typeof memoryVault>>();
    const vault = (service: string) => { if (!vaults.has(service)) vaults.set(service, memoryVault()); return vaults.get(service)!; };
    const svc = "com.example.throwaway.erase";
    await vault(svc).set("harness-token", "PROBE_SECRET=dummy123");
    await vault(svc).set("admin-token", "dummy");
    await vault(svc).set(osStoreItemNames()[0]!, "dummy");
    await vault(`${svc}.key`).set("secrets-file-key", "dummy");
    await vault("com.example.other").set("harness-token", "someone else's");
    const store = new MossSecretStore({ home: w.home, values: new KeychainValues(vault(`${svc}.items`)), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    await store.set({ owner: { kind: "device" }, name: "device-key" }, new Secret("dummy"), { synced: false });
    await eraseHome({ home: w.home, userHome: w.user, secrets: store, dropOsItems: dropMossOsItems(svc, vault) });
    for (const s of [svc, `${svc}.items`, `${svc}.key`]) expect([s, vaults.get(s)!.items.size]).toEqual([s, 0]);
    expect(vaults.get("com.example.other")!.items.size).toBe(1);
  });

    test("the erase's signal beside the home is an empty file put in place by rename: a link a runner planted there is replaced, never followed", () => {
    const w = world();
    const target = join(w.outside, "authorized_keys");
    writeFileSync(target, "the person's keys");
    symlinkSync(target, eraseSignalPath(w.home));
    writeEraseSignal(w.home);
    expect(readFileSync(target, "utf8")).toBe("the person's keys");
    expect(lstatSync(eraseSignalPath(w.home)).isSymbolicLink()).toBe(false);
    expect(lstatSync(eraseSignalPath(w.home)).isFile()).toBe(true);
    expect(readFileSync(eraseSignalPath(w.home), "utf8")).toBe("");
    expect(eraseSignalPath(w.home)).toBe(`${w.home}-erased`);
  });

  test("a brand-new home's first start: no signal, so nothing is said and no result is left; the start writes the marker", () => {
    const user = mkdtempSync(join(tmpdir(), "moss-fresh-"));
    const home = join(user, ".moss");
    expect(takeEraseSignalAtStart(home)).toBeUndefined();
    bootstrapMossDir(home);
    ensureHomeMarker(home);
    expect(existsSync(homeMarkerPath(home))).toBe(true);
    expect(existsSync(eraseResultPath(home))).toBe(false);
    // A second start changes nothing.
    expect(takeEraseSignalAtStart(home)).toBeUndefined();
    ensureHomeMarker(home);
    expect(existsSync(eraseResultPath(home))).toBe(false);
  });

  test("the engine's start reads the signal: with the home's marker there (a healthy home) it is removed and nothing is said", () => {
    const w = world();
    mkdirSync(join(w.home, "run"), { recursive: true });
    ensureHomeMarker(w.home);
    writeFileSync(eraseSignalPath(w.home), "");
    expect(takeEraseSignalAtStart(w.home)).toBeUndefined();
    expect(existsSync(eraseSignalPath(w.home))).toBe(false);
  });

  test("after a real erase, whichever app starts the engine first: the result is erased, kept inside the new home once", async () => {
    const w = world();
    ensureHomeMarker(w.home);
    await eraseHome({ home: w.home, userHome: w.user });
    writeEraseSignal(w.home);
    // MOSS Code (or the CLI) starts the engine: its log folder may be made before the engine reads the signal.
    mkdirSync(join(w.home, "logs"), { recursive: true });
    const r = takeEraseSignalAtStart(w.home);
    expect(r).toEqual({ v: 1, result: "erased", left: [] });
    bootstrapMossDir(w.home);
    ensureHomeMarker(w.home);
    writeEraseResult(w.home, r!);
    expect(JSON.parse(readFileSync(eraseResultPath(w.home), "utf8"))).toEqual({ v: 1, result: "erased", left: [] });
    // The next start reads no signal: nothing more is said.
    expect(takeEraseSignalAtStart(w.home)).toBeUndefined();
  });

  test("an erase cut short: its own proof inside the home (run/erase.started) names what is left by kind", () => {
    const w = world();
    // The world's home holds bots, conversations and settings; the erase wrote its proof and stopped.
    writeFileSync(eraseStartedPath(w.home), "erase\n");
    writeEraseSignal(w.home);
    expect(takeEraseSignalAtStart(w.home)).toEqual({ v: 1, result: "partial", left: ["bots", "conversations", "settings"] });
  });

  test("with the erase's proof, any entry left but run/ and logs/ is partial: each unlisted folder is other MOSS data, never erased", () => {
    for (const name of ["archive", "credentials", "memory", "sdk", "agents", "outputs", "diffs", "user-layers", "a-kind-added-later"]) {
      const user = mkdtempSync(join(tmpdir(), "moss-left-"));
      const home = join(user, ".moss");
      mkdirSync(join(home, "run"), { recursive: true });
      mkdirSync(join(home, "logs"), { recursive: true });
      mkdirSync(join(home, name), { recursive: true });
      writeFileSync(eraseStartedPath(home), "erase\n");
      writeEraseSignal(home);
      const r = takeEraseSignalAtStart(home);
      expect([name, r?.result]).toEqual([name, "partial"]);
      expect(r?.left.length).toBe(1);
    }
    // run/ and logs/ alone: erased.
    const user = mkdtempSync(join(tmpdir(), "moss-left-"));
    const home = join(user, ".moss");
    mkdirSync(join(home, "run"), { recursive: true });
    mkdirSync(join(home, "logs"), { recursive: true });
    writeFileSync(eraseStartedPath(home), "erase\n");
    writeEraseSignal(home);
    expect(takeEraseSignalAtStart(home)).toEqual({ v: 1, result: "erased", left: [] });
  });

  test("everything a home's own start makes counts as left but run/ and logs/: a new top-level kind can't make a whole home read as erased", () => {
    const user = mkdtempSync(join(tmpdir(), "moss-layout-"));
    const home = join(user, ".moss");
    bootstrapMossDir(home);
    const names = readdirSync(home);
    for (const n of names) if (!ERASE_NOT_COUNTED.includes(n)) expect([n, eraseLeftKinds([n]).length]).toEqual([n, 1]);
    expect(eraseLeftKinds(names).length).toBeGreaterThan(0);
    // A planted signal beside it, with no erase begun, says nothing.
    writeEraseSignal(home);
    expect(takeEraseSignalAtStart(home)).toBeUndefined();
  });

  test("an erase cut short never leaves the old logs: logs/ goes right after the proof, before any other data", async () => {
    const w = world();
    writeFileSync(join(w.home, "logs", "daemon.log"), "an old run's log");
    // A folder the erase can't remove stops it midway.
    const stuck = join(w.home, "bots");
    writeFileSync(join(stuck, "pinned.md"), "x");
    const { chmodSync } = await import("node:fs");
    chmodSync(stuck, 0o500);
    try {
      await eraseHome({ home: w.home, userHome: w.user }).catch(() => undefined);
    } finally {
      chmodSync(stuck, 0o700);
    }
    expect(existsSync(join(w.home, "logs", "daemon.log"))).toBe(false);
    if (existsSync(join(stuck, "pinned.md"))) {
      writeEraseSignal(w.home);
      expect(takeEraseSignalAtStart(w.home)?.result).toBe("partial");
    }
  });

  test("an upgraded home (an older build wrote no marker, no erase began) with a planted signal: nothing is said, the signal goes, the start writes the marker", () => {
    const w = world();
    expect(existsSync(homeMarkerPath(w.home))).toBe(false);
    writeEraseSignal(w.home);
    expect(takeEraseSignalAtStart(w.home)).toBeUndefined();
    expect(existsSync(eraseSignalPath(w.home))).toBe(false);
    ensureHomeMarker(w.home);
    expect(existsSync(homeMarkerPath(w.home))).toBe(true);
    expect(existsSync(eraseResultPath(w.home))).toBe(false);
  });

  test("a link planted at the signal's name is removed unread at start and counts as none", () => {
    const w = world();
    const target = join(w.outside, "authorized_keys");
    writeFileSync(target, "the person's keys");
    symlinkSync(target, eraseSignalPath(w.home));
    expect(takeEraseSignalAtStart(w.home)).toBeUndefined();
    expect(existsSync(eraseSignalPath(w.home))).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("the person's keys");
  });

  test("the erase writes its proof first and removes run/ last: a removal that fails midway leaves the proof", async () => {
    const w = world();
    ensureHomeMarker(w.home);
    // A folder the erase can't remove (no write on it) stops it midway; run/ is still there with the proof.
    const stuck = join(w.home, "bots");
    writeFileSync(join(stuck, "pinned.md"), "x");
    const { chmodSync } = await import("node:fs");
    chmodSync(stuck, 0o500);
    try {
      await eraseHome({ home: w.home, userHome: w.user }).catch(() => undefined);
    } finally {
      chmodSync(stuck, 0o700);
    }
    if (existsSync(join(stuck, "pinned.md"))) {
      expect(existsSync(eraseStartedPath(w.home))).toBe(true);
      writeEraseSignal(w.home);
      const r = takeEraseSignalAtStart(w.home);
      expect(r?.result).toBe("partial");
      expect(r?.left).toContain("bots");
    }
  });

  test("a home given as a link: the folder it names goes, then the link; nothing beside them", async () => {
    const w = world();
    const link = join(w.user, "moss-link");
    symlinkSync(w.home, link);
    writeFileSync(join(w.user, "beside.txt"), "kept");
    await eraseHome({ home: link, userHome: w.user });
    expect(existsSync(w.home)).toBe(false);
    expect(existsSync(link)).toBe(false);
    expect(readFileSync(join(w.user, "beside.txt"), "utf8")).toBe("kept");
  });

  test("a refused folder loses nothing", async () => {
    const w = world();
    await expect(eraseHome({ home: w.outside, userHome: w.user })).rejects.toThrow(/nothing was removed/);
    expect(readFileSync(join(w.outside, "keep.txt"), "utf8")).toBe("the person's file");
  });
});

describe("moss-core erase: only the person, in their terminal, with MOSS quit", () => {
  const run = (w: ReturnType<typeof world>, o: { running?: boolean; interactive?: boolean; typed?: string | null }) => {
    const lines: string[] = [];
    let loginItem = 0;
    const code = runErase({
      home: w.home, userHome: w.user, engineRunning: async () => o.running ?? false, interactive: o.interactive ?? true,
      readLine: async () => (o.typed === undefined ? "ERASE" : o.typed), out: (l) => lines.push(l), err: (l) => lines.push(l),
      removeLoginItem: async () => void loginItem++,
    });
    return { code, lines, loginItem: () => loginItem };
  };

  test("refused while an engine answers (no bot or agent runs outside one)", async () => {
    const w = world();
    expect(await run(w, { running: true }).code).toBe(1);
    expect(existsSync(w.home)).toBe(true);
  });

  test("refused without a terminal to type in (a pipe from a script)", async () => {
    const w = world();
    expect(await run(w, { interactive: false }).code).toBe(1);
    expect(existsSync(w.home)).toBe(true);
  });

  test("anything but ERASE typed stops it", async () => {
    const w = world();
    expect(await run(w, { typed: "yes" }).code).toBe(1);
    expect(await run(w, { typed: null }).code).toBe(1);
    expect(existsSync(w.home)).toBe(true);
  });

  test("typed: the login item goes first, then the home; what stays is said", async () => {
    const w = world();
    const r = run(w, {});
    expect(await r.code).toBe(0);
    expect(r.loginItem()).toBe(1);
    expect(existsSync(w.home)).toBe(false);
    expect(r.lines.join("\n")).toContain("doesn't remove");
    const warning = r.lines.slice(0, r.lines.findIndex(line => line.startsWith("Type ERASE"))).join("\n");
    expect(warning).toContain("chat folders");
    expect(warning).toContain("files sent to coding sessions");
  });
});

describe("home.erase: only the person's yes on the engine's card", () => {
  const setup = (answer: boolean) => {
    const w = world();
    let armed = 0;
    const cards: { change?: string }[] = [];
    const m = homeEraseMethods({
      home: w.home, userHome: w.user, arm: () => void armed++,
      openCard: async (req) => {
        cards.push(req as { change?: string });
        return { card: "card_erase123", allowed: Promise.resolve(answer) };
      },
    });
    return { w, cards, armed: () => armed, call: (caller: unknown) => m["home.erase"]!({}, { caller } as never) };
  };

  for (const [who, caller] of [
    ["a bot's session", { kind: "session", sessionId: "b_alpha" }],
    ["a plugin", { kind: "plugin", pluginId: "acme/thing" }],
    ["a peer environment", { kind: "peer", device: "x" }],
  ] as const) {
    test(`${who} is refused: no card, nothing armed`, async () => {
      const t = setup(true);
      await expect(t.call(caller)).rejects.toBeDefined();
      expect(t.cards).toHaveLength(0);
      expect(t.armed()).toBe(0);
    });
  }

  test("the person's no arms nothing; their yes arms the erase (the engine erases after it stops)", async () => {
    const no = setup(false);
    expect(await no.call({ kind: "user", client: "app" })).toEqual({ applied: false, card: "card_erase123" });
    await Bun.sleep(10);
    expect(no.armed()).toBe(0);
    expect(no.cards[0]?.change).toBe("home-erase");
    const yes = setup(true);
    await yes.call({ kind: "user", client: "app" });
    await Bun.sleep(10);
    expect(yes.armed()).toBe(1);
    // Arming erases nothing by itself.
    expect(existsSync(yes.w.home)).toBe(true);
  });
});
