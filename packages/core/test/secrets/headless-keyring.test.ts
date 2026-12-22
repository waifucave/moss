import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenAuthority } from "../../src/auth/tokens";
import { KeychainSecretStore } from "../../src/auth/secret-store";
import { ContractError } from "../../src/contracts/common";
import { secretKeySourceFor, type KeyStoreProbe } from "../../src/contracts/secret-store";
import { ensureTokensOrWait, TOKENS_WAITING_SENTENCE } from "../../src/secrets/boot-tokens";
import { KEYS_LOCKED } from "../../src/secrets/keyring-ask";
import { fileSecretsBackend, itemKey, type SecretsBackend } from "../../src/secrets/file-backend";
import { chooseFileStore, homeIsFresh, memoryVault, openMossSecretStore, recordedChoice, type Vault } from "../../src/secrets/moss-secret-store";
import { SECRETS_BACKUP_SEGMENTS, SECRETS_FILE_NAME, SECRETS_KEY_FILE_NAME } from "../../src/secrets/secret-files";

// A computer reached without a desktop login (ssh, a server with gnome-keyring installed, a container, a CI runner): the Secret Service
// is there but locked, nothing in the session can unlock it (no DISPLAY), systemd is older than 256 (no `systemd-creds --user`). The engine
// must still start (it crash-looped at boot: "the secrets file is locked: the keyring is locked, and there's no systemd-creds to seal the
// key with instead"). Fakes only: a vault that says "locked", an in-memory one that answers, a throwaway home.

const SVC = "svc";
const home = () => mkdtempSync(join(tmpdir(), "moss-hk-"));
const lockedMsg = "Cannot create an item in a locked collection";
/** The Secret Service as a runner has it: present on the bus, its collection locked; `unlock()` is the person signing in at the desktop. */
function keyring() {
  const inner = memoryVault();
  let locked = true;
  const vault: Vault = {
    get: async (n) => { if (locked) throw new Error(lockedMsg); return inner.get(n); },
    set: async (n, v) => { if (locked) throw new Error(lockedMsg); await inner.set(n, v); },
    delete: async (n) => { if (locked) throw new Error(lockedMsg); return inner.delete(n); },
  };
  return { vault, items: inner.items, unlock: () => { locked = false; }, lock: () => { locked = true; } };
}
/** No Secret Service on the bus at all. */
const noKeyring: Vault = {
  get: async () => { throw new Error("The name org.freedesktop.secrets was not provided by any .service files"); },
  set: async () => { throw new Error("The name org.freedesktop.secrets was not provided by any .service files"); },
  delete: async () => { throw new Error("The name org.freedesktop.secrets was not provided by any .service files"); },
};
/** What an older MOSS left in the OS store (its own item names), behind the same lock. */
function oldStore(items: Record<string, string>, k: ReturnType<typeof keyring>) {
  const m = new Map(Object.entries(items));
  const b: SecretsBackend = {
    get: (async ({ name }: { name: string }) => { await k.vault.get("probe"); return m.get(name) ?? null; }) as SecretsBackend["get"],
    set: (async ({ name, value }: { name: string; value: string }) => { m.set(name, value); }) as SecretsBackend["set"],
    delete: (async ({ name }: { name: string }) => m.delete(name)) as SecretsBackend["delete"],
  };
  return { m, b };
}
const backend = (h: string, vault: Vault, extra: Partial<Parameters<typeof fileSecretsBackend>[0]> = {}) =>
  fileSecretsBackend({ home: h, service: SVC, os: "linux", vault: () => vault, interactive: false, systemdCreds: null, moveFrom: null, log: () => {}, ...extra });
const choose = (h: string, vault: Vault, extra: Partial<Parameters<typeof chooseFileStore>[0]> = {}) =>
  chooseFileStore({ home: h, service: SVC, os: "linux", vault: () => vault, interactive: false, systemdCreds: null, ...extra });
const tokensOf = (b: ReturnType<typeof fileSecretsBackend>) => new TokenAuthority(new KeychainSecretStore(b, SVC));
const raw = (h: string) => readFileSync(join(h, SECRETS_FILE_NAME));
const posix = process.platform !== "win32";
const mkDevices = (h: string) => { mkdirSync(join(h, "devices"), { recursive: true }); writeFileSync(join(h, "devices", "registry.json"), "{}"); };

describe("a headless environment with a locked keyring and no systemd-creds (systemd 255)", () => {
  test("a FRESH home: a key file is chosen at once and recorded in the header; tokens are made, a secret is saved and read back after a restart", async () => {
    const h = home(), k = keyring();
    const c = await choose(h, k.vault);
    expect(c).toMatchObject({ source: "key-file", headless: "fresh", osStore: "locked" });
    expect(c.locked).toBeUndefined();
    const old = oldStore({}, k);
    const b = backend(h, k.vault, { moveFrom: old.b, names: () => ["harness-token", "admin-token", "remote-token"] });
    const minted = await tokensOf(b).ensureTokens();
    expect(minted.harness).toHaveLength(64);
    await b.set({ service: SVC, name: "anthropic:default", value: "sk-dummy-1" });
    // The header records the choice (the second byte: 6 = a key file chosen over a locked keyring, the home fresh), and the key file is the user's alone.
    expect(raw(h)[1]).toBe(6);
    expect(recordedChoice(join(h, SECRETS_FILE_NAME))).toEqual({ source: "key-file", headless: "fresh" });
    if (posix) expect(statSync(join(h, SECRETS_KEY_FILE_NAME)).mode & 0o777).toBe(0o600);
    // A restart (a new process: a new backend), the keyring still locked: the same tokens, the secret.
    const again = backend(h, k.vault, { moveFrom: old.b, names: () => ["harness-token", "admin-token", "remote-token"] });
    expect(await tokensOf(again).ensureTokens()).toEqual(minted);
    expect(await again.get({ service: SVC, name: "anthropic:default" })).toBe("sk-dummy-1");
    expect(raw(h)[1]).toBe(6);
    // The contract store opens on it too (it takes the choice from the header, never re-decides).
    const contract = await openMossSecretStore({ home: h, service: SVC, os: "linux", vault: () => k.vault, interactive: false, systemdCreds: null });
    expect(contract.status()).toMatchObject({ backend: "encrypted-file", keySource: "key-file", plaintext: true, state: "unlocked" });
  });

  test("nothing of the key, the values or the key's path is in a thrown message", async () => {
    const h = home(), k = keyring();
    const b = backend(h, k.vault);
    await b.set({ service: SVC, name: "x", value: "sk-dummy-visible?" });
    const key = readFileSync(join(h, SECRETS_KEY_FILE_NAME));
    const tamper = Buffer.from(raw(h)); tamper[40] = (tamper[40] ?? 0) ^ 1; writeFileSync(join(h, SECRETS_FILE_NAME), tamper); writeFileSync(join(h, ...SECRETS_BACKUP_SEGMENTS), tamper);
    const e = await backend(h, k.vault).get({ service: SVC, name: "x" }).then(() => undefined, (err: unknown) => err);
    const text = String((e as Error).message);
    expect(text).not.toContain("sk-dummy-visible");
    expect(text).not.toContain(key.toString("base64"));
    expect(text).not.toContain(key.toString("hex"));
    expect(text).not.toContain(SECRETS_KEY_FILE_NAME);
  });

  test("an OLDER home (a paired device is on record) with no secrets file: a key file is chosen (kept), the names an old version may have left in the keyring are never made anew, anything else works, and they arrive when the keyring answers", async () => {
    const h = home(), k = keyring();
    mkDevices(h);
    expect(homeIsFresh(h)).toBe(false);
    const old = oldStore({ "harness-token": "old-harness", "remote-token": "old-remote", "admin-token": "old-admin" }, k);
    const names = () => ["harness-token", "admin-token", "remote-token"];
    const b = backend(h, k.vault, { moveFrom: old.b, names });
    expect((await choose(h, k.vault)).headless).toBe("kept");
    // The tokens are refused (locked), not made: nothing is in the file.
    const e = await tokensOf(b).ensureTokens().then(() => undefined, (err: unknown) => err);
    expect((e as ContractError).code).toBe("locked");
    // What needs no pending name works meanwhile, and survives a restart.
    await b.set({ service: SVC, name: "anthropic:default", value: "sk-dummy-2" });
    expect(await backend(h, k.vault, { moveFrom: old.b, names }).get({ service: SVC, name: "anthropic:default" })).toBe("sk-dummy-2");
    expect(raw(h)[1]).toBe(5);
    // Nothing made in their place:
    const values = await backend(h, k.vault, { moveFrom: null }).get({ service: SVC, name: "harness-token" });
    expect(values).toBeNull(); // (a backend with no move has nothing waiting: it is the file that holds no harness token)
    // The person signs in at the desktop: the keyring answers; the next ask moves the OLD tokens in and returns them, not new ones.
    k.unlock();
    const later = backend(h, k.vault, { moveFrom: old.b, names });
    expect(await tokensOf(later).ensureTokens()).toEqual({ harness: "old-harness", admin: "old-admin", remote: "old-remote" });
  });

  test("an EXISTING file sealed under the keyring's key while the keyring is locked: never re-keyed, replaced or deleted; locked with the reason; readable after the unlock WITHOUT a restart", async () => {
    const h = home(), k = keyring();
    k.unlock();
    const first = backend(h, k.vault);
    const minted = await tokensOf(first).ensureTokens();
    await first.set({ service: SVC, name: "anthropic:default", value: "sk-dummy-3" });
    expect(raw(h)[1]).toBe(2); // secret-service
    const before = Buffer.from(raw(h));
    const keyBefore = k.items.get("secrets-file-key");
    k.lock();
    const waiting = backend(h, k.vault);
    for (const call of [() => waiting.get({ service: SVC, name: "anthropic:default" }), () => waiting.set({ service: SVC, name: "y", value: "z" }), () => tokensOf(waiting).ensureTokens()]) {
      const e = await call().then(() => undefined, (err: unknown) => err);
      expect((e as ContractError).code).toBe("locked");
    }
    expect(raw(h).equals(before)).toBe(true);
    expect(existsSync(join(h, SECRETS_KEY_FILE_NAME))).toBe(false);
    expect(k.items.get("secrets-file-key")).toBe(keyBefore);
    expect((await choose(h, k.vault)).locked).toContain(KEYS_LOCKED);
    k.unlock();
    expect(await waiting.get({ service: SVC, name: "anthropic:default" })).toBe("sk-dummy-3"); // the same backend, no restart
    expect(await tokensOf(waiting).ensureTokens()).toEqual(minted);
  });

  test("the boot: a locked store is waited for, not fatal; the tokens arrive when it answers; the asks back off and stop once it did", async () => {
    const h = home(), k = keyring();
    k.unlock();
    const f = backend(h, k.vault);
    const minted = await tokensOf(f).ensureTokens();
    k.lock();
    const waiting = backend(h, k.vault);
    const logs: string[] = [];
    const t0 = Date.now();
    const w = await ensureTokensOrWait(tokensOf(waiting), { log: (l) => logs.push(l), firstMs: 10, maxMs: 40 });
    expect(w.waiting()).toBe(true);
    expect(w.tokens).toEqual({ harness: "", admin: "", remote: "" });
    expect(logs.join("\n")).toContain("starts without its tokens");
    expect(logs.join("\n")).toContain(TOKENS_WAITING_SENTENCE);
    const said: string[] = []; let ended = 0;
    w.attach({ say: (t) => said.push(t), ended: () => { ended++; } });
    expect(said).toEqual([TOKENS_WAITING_SENTENCE]);
    await Bun.sleep(150);
    expect(w.waiting()).toBe(true);
    k.unlock();
    for (let i = 0; i < 100 && w.waiting(); i++) await Bun.sleep(20);
    expect(w.waiting()).toBe(false);
    expect(w.tokens).toEqual(minted);
    expect(ended).toBe(1);
    // Stopped asking: a second look later finds no more calls.
    k.lock(); await Bun.sleep(120);
    expect(ended).toBe(1);
    w.stop();
    expect(Date.now() - t0).toBeLessThan(5_000);
    // A failure that is not `locked` still ends the boot.
    const broken = { ensureTokensReporting: async () => { throw new ContractError("invalid", "the secrets file can't be opened with this key"); } } as unknown as TokenAuthority;
    await expect(ensureTokensOrWait(broken, { log: () => {} })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("the planted-file defence (#205's S3) is unchanged where it protects", () => {
  /** A file as the engine writes it, made with a key file and the header code `code` (4 = key-file, 5/6 = chosen over a locked keyring). */
  async function fileWith(h: string, code: 4 | 5 | 6): Promise<void> {
    await backend(h, noKeyring).set({ service: SVC, name: "a", value: "v" }); // header 4, the key file made
    if (code !== 4) { // a file as the headless choice would have written it: remake it with that header (authenticated, so re-encrypt)
      const { createCipheriv, createDecipheriv, randomBytes } = await import("node:crypto");
      const blob = readFileSync(join(h, SECRETS_FILE_NAME)); const key = readFileSync(join(h, SECRETS_KEY_FILE_NAME));
      const d = createDecipheriv("aes-256-gcm", key, blob.subarray(2, 14)); d.setAAD(blob.subarray(0, 2)); d.setAuthTag(blob.subarray(14, 30));
      const plain = Buffer.concat([d.update(blob.subarray(30)), d.final()]);
      const iv = randomBytes(12), head = Buffer.from([2, code]); const c = createCipheriv("aes-256-gcm", key, iv); c.setAAD(head);
      const body = Buffer.concat([c.update(plain), c.final()]);
      const next = Buffer.concat([head, iv, c.getAuthTag(), body]);
      writeFileSync(join(h, SECRETS_FILE_NAME), next); writeFileSync(join(h, ...SECRETS_BACKUP_SEGMENTS), next);
    }
  }
  const cases: { what: string; code: 4 | 5 | 6; interactive: boolean; opens: boolean }[] = [
    { what: "a file claiming a plain key file, the keyring merely locked, NO display", code: 4, interactive: false, opens: false },
    { what: "a file claiming a plain key file, the keyring merely locked, a display", code: 4, interactive: true, opens: false },
    { what: "a file claiming the headless choice (fresh), the keyring locked, a display (the person can unlock)", code: 6, interactive: true, opens: false },
    { what: "a file claiming the headless choice (kept), the keyring locked, a display", code: 5, interactive: true, opens: false },
    { what: "a file the engine made itself over the locked keyring (fresh), still headless", code: 6, interactive: false, opens: true },
    { what: "a file the engine made itself over the locked keyring (kept), still headless", code: 5, interactive: false, opens: true },
  ];
  for (const c of cases) {
    test(`${c.what}: ${c.opens ? "opens" : "stays LOCKED"}`, async () => {
      const h = home(), k = keyring();
      await fileWith(h, c.code);
      const before = Buffer.from(raw(h));
      const ch = await choose(h, k.vault, { interactive: c.interactive });
      if (c.opens) { expect(ch.locked).toBeUndefined(); expect(ch.headless).toBe(c.code === 6 ? "fresh" : "kept"); }
      else expect(ch.locked).toContain(KEYS_LOCKED);
      const b = backend(h, k.vault, { interactive: c.interactive });
      const r = await b.get({ service: SVC, name: "a" }).then((v) => v, (e: unknown) => e);
      if (c.opens) expect(r).toBe("v"); else expect((r as ContractError).code).toBe("locked");
      expect(raw(h).equals(before)).toBe(true); // never rewritten
    });
  }
  test("once the keyring ANSWERS and holds the key, a planted file claiming a weaker key (4, 5 or 6) is refused as replaced, headless or not", async () => {
    for (const code of [4, 5, 6] as const) {
      const h = home(), k = keyring();
      await fileWith(h, code);
      k.unlock(); k.items.set("secrets-file-key", Buffer.alloc(32, 7).toString("base64"));
      const ch = await choose(h, k.vault);
      expect(ch.locked).toContain("may have been replaced");
    }
  });
  test("a planter without the key file's bytes gains nothing: a file claiming the headless choice under a key the engine does not hold can't be opened", async () => {
    const h = home(), k = keyring();
    await fileWith(h, 6);
    writeFileSync(join(h, SECRETS_KEY_FILE_NAME), Buffer.alloc(32, 1)); // someone swapped the key
    await expect(backend(h, k.vault).get({ service: SVC, name: "a" })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("one decision: the real chooser agrees with the contract's pure function on every combination", () => {
  const sources = ["unlocked", "locked", "absent"] as const;
  for (const service of sources) for (const interactive of [false, true]) for (const creds of [null, "user", "tpm"] as const) for (const fresh of [true, false]) {
    test(`keyring ${service}, ${interactive ? "a display" : "no display"}, systemd-creds ${creds ?? "none"}, ${fresh ? "fresh" : "older"} home`, async () => {
      const h = home(), k = keyring();
      if (service === "unlocked") k.unlock();
      if (!fresh) mkDevices(h);
      const probe: KeyStoreProbe = { os: "linux", secretService: service, interactive, systemdCreds: creds !== null, tpm: creds === "tpm", fresh };
      const want = secretKeySourceFor(probe);
      const c = await choose(h, service === "absent" ? noKeyring : k.vault, { interactive, systemdCreds: creds === null ? null : { args: ["--user"], tpm: creds === "tpm" } });
      if ("locked" in want) { expect(c.locked).toBeDefined(); return; }
      expect(c.locked).toBeUndefined();
      expect(c.source).toBe(want.source);
      expect(c.headless).toBe(want.headless);
      if (service === "locked" && want.source === "key-file") expect(c.headless).toBe(fresh ? "fresh" : "kept");
    });
  }
});

describe("what makes a home fresh", () => {
  test("each record an old token could be paired with makes it not fresh; folders with nothing in them do not", () => {
    expect(homeIsFresh(home())).toBe(true);
    const e = home(); mkdirSync(join(e, "devices")); mkdirSync(join(e, "credentials")); expect(homeIsFresh(e)).toBe(true);
    for (const rel of [[SECRETS_FILE_NAME], [...SECRETS_BACKUP_SEGMENTS], ["credentials", "secrets-file.made"], ["credentials", "index.json"], ["devices", "registry.json"], ["devices", "program-keys.json"], ["devices", "terminal-changes.json"]]) {
      const h = home(); mkdirSync(join(h, "devices")); mkdirSync(join(h, "credentials"));
      writeFileSync(join(h, ...rel), "x");
      expect(homeIsFresh(h), rel.join("/")).toBe(false);
    }
  });
  test("a fresh home on an environment with a display and a locked keyring still waits for the person to unlock (the headless choice is only for a session nothing can unlock)", async () => {
    const h = home(), k = keyring();
    const c = await choose(h, k.vault, { interactive: true });
    expect(c.locked).toBe(KEYS_LOCKED);
    expect(itemKey("a", "b")).toBe("kc/a/b");
  });
});
