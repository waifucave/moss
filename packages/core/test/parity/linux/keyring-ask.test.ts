// Lead L13's Linux rows for what a USE of a locked keyring does (no real keyring, no display: the keyring's state, the display and the read
// that raises the system's unlock prompt are all injected, and time is a clock the rows move). The engine's start and its re-checks never ask a
// keyring to unlock; the first use that needs a key only the shut keyring holds asks it once, with a time limit, when the session has a display,
// and is not asked again for 10 minutes after the prompt was dismissed or left unanswered. With no display it never asks.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileSecretsBackend } from "../../../src/secrets/file-backend";
import { KEYS_LOCKED, asRecheck, keyringAsker, markBoot, reopenBackoff, sessionHasDisplay } from "../../../src/secrets/keyring-ask";
import { memoryVault, openMossSecretStore, secretStoreWarning } from "../../../src/secrets/moss-secret-store";
import type { SecretServiceState } from "../../../src/secrets/secret-service-state";

const MIN = 60_000;
const SERVICE = "moss-parity-keyring-ask";
const ITEM = { service: SERVICE, name: "row-dummy-key" };
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

/** A home whose secrets file is sealed under a key the (in memory) keyring holds, and a keyring that is now shut. */
async function world(o: { display: boolean; read?: (w: { state: SecretServiceState }) => Promise<unknown> }) {
  const home = mkdtempSync(join(tmpdir(), "moss-ask-row-"));
  homes.push(home);
  const vault = memoryVault();
  const w = { state: "unlocked" as SecretServiceState, reads: 0, t: 1_000_000 };
  const state = async () => w.state;
  const asker = keyringAsker({
    // The prompter nobody answers: the read never returns, so the limit is what ends it.
    read: async () => { w.reads++; await (o.read ? o.read(w) : new Promise(() => undefined)); },
    stateAfter: state, display: async () => o.display, limitMs: 50, now: () => w.t, log: () => undefined,
  });
  const flat = () => fileSecretsBackend({ home, service: SERVICE, os: "linux", vault: () => vault, serviceState: state, keyringAsk: asker, moveFrom: null, log: () => undefined });
  const seeded = flat();
  await seeded.set({ ...ITEM, value: "dummy-value-123" });
  w.state = "locked";
  return { home, vault, w, state, asker, flat };
}

describe("a use of a locked keyring · linux", () => {
  test("on a desktop session the first use asks the keyring once, with a time limit, and not again within 10 minutes after it is dismissed", async () => {
    const x = await world({ display: true });
    const store = x.flat();
    const t0 = Date.now();
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    expect(Date.now() - t0).toBeLessThan(5_000); // the 50 ms limit ended the unanswered prompt
    expect(x.w.reads).toBe(1);
    x.w.t += 9 * MIN;
    const t1 = Date.now();
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED); // told at once, nothing asked
    expect(Date.now() - t1).toBeLessThan(1_000);
    expect(x.w.reads).toBe(1);
    x.w.t += 2 * MIN; // 11 minutes after the timeout
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(1); // the first read is still waiting on its prompt: a later ask awaits it, never stacks a second prompt
  });

  test("a prompt that was dismissed (its read ended) is asked again after 10 minutes, and not before", async () => {
    const x = await world({ display: true, read: async () => undefined });
    const store = x.flat();
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(1);
    x.w.t += 9 * MIN;
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(1);
    x.w.t += 2 * MIN;
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(2);
  });

  test("while the engine starts, a read through either store is a re-check: nothing is asked, the start is not held, and the uses after the start ask", async () => {
    const x = await world({ display: true });
    const done = markBoot();
    const t0 = Date.now();
    await expect(x.flat().get(ITEM)).rejects.toThrow(/locked/);
    const contract = await openMossSecretStore({ home: x.home, service: SERVICE, os: "linux", vault: () => x.vault, serviceState: x.state, keyringAsk: x.asker });
    await expect(contract.get({ owner: { kind: "device" }, name: "device-key" })).rejects.toThrow(/locked/);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(x.w.reads).toBe(0);
    done();
    await expect(x.flat().get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(1);
  });

  test("the saved keys are said to be locked in the words of the spec: the store's status reason and its warning", async () => {
    const x = await world({ display: false });
    const store = await openMossSecretStore({ home: x.home, service: SERVICE, os: "linux", vault: () => x.vault, serviceState: x.state, keyringAsk: x.asker });
    expect(store.status().reason).toBe(KEYS_LOCKED);
    expect(secretStoreWarning(store.status())).toContain(KEYS_LOCKED);
    expect(secretStoreWarning(store.status())).not.toMatch(/saved logins are locked/);
  });

  test("the contract store's re-check backs off, doubling from 10 s up to 60 s, and starts over once the keyring opened", () => {
    const b = reopenBackoff();
    expect([b.next(), b.next(), b.next(), b.next(), b.next()]).toEqual([10_000, 20_000, 40_000, 60_000, 60_000]);
    b.reset();
    expect(b.next()).toBe(10_000);
  });

  test("the same holds for the contract store's first use of a locked key", async () => {
    const x = await world({ display: true, read: async () => undefined });
    const store = await openMossSecretStore({ home: x.home, service: SERVICE, os: "linux", vault: () => x.vault, serviceState: x.state, keyringAsk: x.asker });
    expect(store.status().state).toBe("locked");
    const ref = { owner: { kind: "device" as const }, name: "device-key" };
    await expect(store.get(ref)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(1);
    await expect(store.get(ref)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(1);
    x.w.t += 11 * MIN;
    await expect(store.get(ref)).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(2);
  });

  test("two uses while the prompt is up share it: one ask", async () => {
    let answer!: () => void;
    const x = await world({ display: true, read: (w) => new Promise<void>((r) => { answer = () => { w.state = "unlocked"; r(); }; }) });
    const store = x.flat();
    const a = store.get(ITEM), b = store.get(ITEM);
    await Bun.sleep(10);
    answer();
    expect(await a).toBe("dummy-value-123");
    expect(await b).toBe("dummy-value-123");
    expect(x.w.reads).toBe(1);
  });

  test("a prompt the person answers opens the use: the saved key is read, in the engine that was running", async () => {
    const x = await world({ display: true, read: async (w) => { w.state = "unlocked"; } });
    expect(await x.flat().get(ITEM)).toBe("dummy-value-123");
    const store = await openMossSecretStore({ home: x.home, service: SERVICE, os: "linux", vault: () => x.vault, serviceState: x.state, keyringAsk: x.asker });
    expect(store.status().state).toBe("unlocked");
  });

  test("with no display, a use of a locked key never asks and says the keys are locked", async () => {
    const x = await world({ display: false });
    const store = x.flat();
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    await expect(store.get(ITEM)).rejects.toThrow(KEYS_LOCKED);
    const contract = await openMossSecretStore({ home: x.home, service: SERVICE, os: "linux", vault: () => x.vault, serviceState: x.state, keyringAsk: x.asker });
    await expect(contract.get({ owner: { kind: "device" }, name: "device-key" })).rejects.toThrow(KEYS_LOCKED);
    expect(x.w.reads).toBe(0);
  });

  test("a re-check never asks, even on a desktop session", async () => {
    const x = await world({ display: true });
    await expect(asRecheck(() => x.flat().get(ITEM))).rejects.toThrow(/locked/);
    const contract = await openMossSecretStore({ home: x.home, service: SERVICE, os: "linux", vault: () => x.vault, serviceState: x.state, keyringAsk: x.asker });
    expect(await contract.retryUnlock()).toBe(false);
    expect(x.w.reads).toBe(0);
  });

  test("the session has a display when the engine's environment names one, or the session manager's does", async () => {
    expect(await sessionHasDisplay({ DISPLAY: ":0" }, async () => { throw new Error("not asked"); })).toBe(true);
    expect(await sessionHasDisplay({ WAYLAND_DISPLAY: "wayland-0" }, async () => "")).toBe(true);
    expect(await sessionHasDisplay({}, async () => "PATH=/usr/bin\nWAYLAND_DISPLAY=wayland-0\n")).toBe(true);
    expect(await sessionHasDisplay({}, async () => "PATH=/usr/bin\n")).toBe(false);
    expect(await sessionHasDisplay({}, async () => { throw new Error("no user manager"); })).toBe(false);
  });
});
