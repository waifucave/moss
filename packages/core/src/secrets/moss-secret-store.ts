// The real SecretStore (B's contract `contracts/secret-store.ts`, owner lane C; spec §8.5, §9.1 "The secret store").
//   - What the store knows about each item (its owner, name, generation, time and whether it syncs) sits in an index,
//     `<home>/credentials/index.json` with a second copy, inside the fenced set and owner-only. It never holds a value,
//     so `list` and `watch` work while the values are locked. The values, not the index, say whether an item is there
//     (`MossSecretStore`).
//   - The values:
//       macOS            one Keychain item per secret (`KeychainValues`), whose ACL trusts the daemon's binary
//       Windows, Linux   one encrypted file, `<home>/secrets.enc` (AES-256-GCM, a fresh nonce per write), whose key
//                        is in the OS store (Credential Manager, the Secret Service) or, on a headless computer with
//                        neither, a key file only the user can read, labelled `plaintext` (`secretKeySourceFor`)
//   - The OS stores are injected (`Vault`), so tests never touch the real Keychain, Credential Manager or keyring.
// A value leaves only through `get`, wrapped in a `Secret`; nothing written to the index, a log or an error holds one.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SecretKeySource } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import { ContractError, Listeners } from "../contracts/common";
import { osSecretsBackend } from "../auth/secret-store";
import { privateBus, underTest } from "../auth/test-isolation";
import { secretServiceState, type SecretServiceState } from "./secret-service-state";
import { KEYS_LOCKED, keyringAsker, sharedKeyringAsker, type KeyringAsk, type KeyringAsker } from "./keyring-ask";
import { flushFile, present, readFileRetrying, renameDurably, withSecretsLock, writePrivateFile, type PrivateFileDeps } from "./private-file";
import {
  SECRETS_BACKUP_SEGMENTS, SECRETS_FILE_NAME, SECRETS_INDEX_COPY_SEGMENTS, SECRETS_INDEX_LOCK_SEGMENTS, SECRETS_INDEX_MADE_SEGMENTS,
  SECRETS_INDEX_SEGMENTS, SECRETS_KEY_FILE_NAME, SECRETS_LOCK_SEGMENTS, SECRETS_MADE_SEGMENTS, SECRETS_SEALED_KEY_FILE_NAME,
  SECRETS_TMP_DIR_SEGMENTS,
} from "./secret-files";
import {
  SECRET_NAME_RE, Secret, secretKeySourceFor, secretOwnerKey, secretRefKey,
  type HeadlessKeyFile, type SecretChange, type SecretMeta, type SecretOwner, type SecretRef, type SecretStore, type SecretStoreStatus, type SecretValue,
} from "../contracts/secret-store";

/** An OS store of named strings (`Bun.secrets` with one service): the Keychain, Credential Manager, the Secret Service. */
export interface Vault {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
}

/** The OS store under one service, through the one raw OS backend (`osSecretsBackend`): on macOS the login keychain by
 *  path, elsewhere `Bun.secrets`; under a test, only an isolated store (the test keychain file, the private Secret
 *  Service, a throwaway service, or this process's memory: auth/test-isolation.ts). Never `Bun.secrets` directly, which
 *  on macOS searches the user's keychain list and creates in the login keychain. On Windows and Linux this is where the
 *  secrets file's KEY lives, so it must stay the raw OS store: `defaultSecretsBackend` there is the file itself. */
export function bunVault(service: string): Vault {
  const backend = () => osSecretsBackend();
  return {
    get: async (name) => (await backend().get({ service, name })) ?? null,
    set: async (name, value) => { await backend().set({ service, name, value }); },
    delete: async (name) => backend().delete({ service, name }),
  };
}

/** A vault in memory (tests). */
export function memoryVault(): Vault & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    get: async (n) => items.get(n) ?? null,
    set: async (n, v) => { items.set(n, v); },
    delete: async (n) => items.delete(n),
  };
}

/** Where the values are kept. */
export interface ValueBackend {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Values that can be changed several at a time in ONE step: the file is read, `change` edits the copy it is handed
 *  (true when it changed something) and the file is written whole, all under one hold of the lock. */
export interface BatchValues extends ValueBackend {
  mutate(change: (all: Record<string, string>) => boolean): Promise<void>;
}

/** The previous whole secrets file, the note that a secrets file was made here, and the folder half-made copies live in. */
const backupPath = (file: string) => join(dirname(file), ...SECRETS_BACKUP_SEGMENTS);
const madePath = (file: string) => join(dirname(file), ...SECRETS_MADE_SEGMENTS);
/** What every write of a secret file passes: its half-made copy goes in the run folder, which every fence hides. */
export const secretDisk = (file: string): PrivateFileDeps => ({ tmpDir: join(dirname(file), ...SECRETS_TMP_DIR_SEGMENTS) });
/** A secrets file was made here: it is there, its previous copy is, or the note that one was is. A key missing now is then
 *  lost, never to be made over (#205's S3). */
export function secretsFileMade(file: string): boolean { return present(file) || present(backupPath(file)) || present(madePath(file)); }

/** macOS: one vault item per secret. */
export class KeychainValues implements ValueBackend {
  constructor(private readonly vault: Vault) {}
  get(key: string) { return this.vault.get(key); }
  async set(key: string, value: string) { await this.vault.set(key, value); }
  async delete(key: string) { await this.vault.delete(key); }
}

const SOURCE_CODES: Record<SecretKeySource, number> = { "credential-manager": 1, "secret-service": 2, "systemd-creds": 3, "key-file": 4 };
/** A key file chosen because the keyring was there but locked and nothing in the session could unlock it (`HeadlessKeyFile`): its
 *  own header codes, both meaning the key source `key-file`. The choice is authenticated with the body like the source. */
const HEADLESS_CODES: Record<HeadlessKeyFile, number> = { kept: 5, fresh: 6 };
/** The header's second byte for a key source (and, for a key file, why it was chosen). */
const headerCode = (source: SecretKeySource, headless?: HeadlessKeyFile): number => (source === "key-file" && headless !== undefined ? HEADLESS_CODES[headless] : SOURCE_CODES[source]);
const KNOWN_CODES: readonly number[] = [...Object.values(SOURCE_CODES), ...Object.values(HEADLESS_CODES)];

/** What a secrets file records in its header: the key source and, for a key file chosen over a locked keyring, why. Null when
 *  there's no file; `unreadable` when it isn't one this store wrote. */
export function recordedChoice(path: string): { source: SecretKeySource; headless?: HeadlessKeyFile } | null | "unreadable" {
  if (!present(path)) return null;
  let head: Buffer;
  try { head = readFileSync(path).subarray(0, 2); } catch { return "unreadable"; }
  if (head[0] !== 2) return "unreadable";
  const code = head[1];
  const headless = (Object.entries(HEADLESS_CODES) as [HeadlessKeyFile, number][]).find(([, c]) => c === code);
  if (headless) return { source: "key-file", headless: headless[0] };
  const found = (Object.entries(SOURCE_CODES) as [SecretKeySource, number][]).find(([, c]) => c === code);
  return found ? { source: found[0] } : "unreadable";
}

/** The key source a secrets file records in its header (#205's S3): the store always uses it, never another. Null when
 *  there's no file; `unreadable` when it isn't one this store wrote. */
export function recordedKeySource(path: string): SecretKeySource | null | "unreadable" {
  const r = recordedChoice(path);
  return r === null || r === "unreadable" ? r : r.source;
}

/** Windows and Linux: every value in one AES-256-GCM file, its 32-byte key from `key()`. The header is the format
 *  (2), the key's source, then the nonce and the tag; the key's source is authenticated with the body. A write reads the
 *  file whole, changes it and writes it whole, under the lock (`withSecretsLock`: one writer at a time across this
 *  user's processes), so no write loses another's; a read needs no lock: the file is replaced atomically or, on Linux, written into (`#write`),
 *  where a read that meets a write half done looks again (`#whole`). */
export class EncryptedFileValues implements BatchValues {
  readonly #lockPath: string;
  readonly #disk: PrivateFileDeps;
  readonly #log: (line: string) => void;
  readonly #code: number;
  #toldRecovery = false;
  constructor(
    private readonly path: string, private readonly key: () => Promise<Buffer>, private readonly source: SecretKeySource, lockPath?: string,
    /** `step` is a test seam (`PrivateFileDeps.step`); `log` says when the previous file was used; `headless` is why a key file was chosen
     *  over a locked keyring (the header records it). */
    seams: { step?: PrivateFileDeps["step"]; log?: (line: string) => void; headless?: HeadlessKeyFile } = {},
  ) {
    this.#code = headerCode(source, seams.headless);
    this.#lockPath = lockPath ?? join(dirname(path), ...SECRETS_LOCK_SEGMENTS);
    this.#disk = { ...secretDisk(path), ...(seams.step ? { step: seams.step } : {}) };
    this.#log = seams.log ?? ((line) => console.error(line));
  }

  /** What `blob` holds, or `invalid` when it isn't a whole file this store wrote under this key. */
  async #decrypt(blob: Buffer): Promise<Record<string, string>> {
    if (blob.length < 2 + 12 + 16 || blob[0] !== 2) throw new ContractError("invalid", "the secrets file is not one this store wrote");
    // A code that names no key source is damage (the previous copy may be whole); a known one that is not this store's is the
    // downgrade rule (#205's S3): locked, whatever else is beside it.
    if (!KNOWN_CODES.includes(blob[1]!)) throw new ContractError("invalid", "the secrets file's header is damaged");
    if (blob[1] !== this.#code) throw new ContractError("locked", "the secrets file's key is kept elsewhere than this store looks");
    const iv = blob.subarray(2, 14), tag = blob.subarray(14, 30), body = blob.subarray(30);
    const d = createDecipheriv("aes-256-gcm", await this.key(), iv);
    d.setAAD(blob.subarray(0, 2));
    d.setAuthTag(tag);
    try { return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8")) as Record<string, string>; }
    catch { throw new ContractError("invalid", "the secrets file can't be opened with this key"); }
  }

  /** The file read and opened. Linux: one that isn't whole is read again, since another write may be half done (`#write`): at once when no
   *  write is under way any more, else a moment later, a few times. What is damaged stays damaged. `held`: this call holds the lock, so no
   *  other write is under way. */
  async #whole(held: boolean): Promise<{ all: Record<string, string>; blob: Buffer }> {
    for (let left = process.platform === "linux" && !held ? 3 : 0; ; left--) {
      const blob = await readFileRetrying(this.path);
      try { return { all: await this.#decrypt(blob), blob }; }
      catch (e) { if (left <= 0 || !(e instanceof ContractError) || e.code !== "invalid") throw e; }
      if (present(this.#lockPath)) await new Promise((r) => setTimeout(r, 20));
      else left = 1;
    }
  }

  /** The values, and the bytes they came from. A file that is damaged (short, empty, a changed byte) or gone is not the end
   *  of the road while the previous whole file is there (`credentials/secrets.enc.bak`, kept until each write is
   *  durable): it is read from that, and said so. A file gone with no previous one, though a file was made here before,
   *  is `locked` and never a quiet new empty store: the person restores it, or deletes the note
   *  `credentials/secrets-file.made` to start empty. */
  async #load(held = false): Promise<{ all: Record<string, string>; blob: Buffer | null; recovered: boolean }> {
    const bak = backupPath(this.path);
    let damage: unknown;
    if (present(this.path)) {
      try { return { ...await this.#whole(held), recovered: false }; }
      catch (e) { if (!(e instanceof ContractError) || e.code !== "invalid") throw e; damage = e; }
    } else if (!present(bak)) {
      if (present(madePath(this.path))) {
        throw new ContractError("locked", "the secrets file (secrets.enc) is missing though one was made here: saved logins stay locked until it is restored (or the note credentials/secrets-file.made is deleted to start empty)");
      }
      return { all: {}, blob: null, recovered: false };
    }
    if (present(bak)) {
      try {
        const blob = await readFileRetrying(bak);
        const all = await this.#decrypt(blob);
        if (!this.#toldRecovery) { this.#toldRecovery = true; this.#log(`[secrets] secrets.enc was ${damage === undefined ? "missing" : "damaged"}: read from the previous whole file (credentials/secrets.enc.bak); the next write puts it back`); }
        return { all, blob, recovered: true };
      } catch { /* no better: the first failure stands */ }
    }
    throw damage ?? new ContractError("locked", "the secrets file (secrets.enc) is missing and its previous copy can't be read");
  }

  /** Writes `all`. Its second whole copy (`credentials/secrets.enc.bak`) is made the NEW file first, then the file itself
   *  is replaced (each flushed, renamed, the rename flushed: `writePrivateFile`), then once the note that a file was made.
   *
   *  So no copy ever holds what a write replaced (lane SE review: a removed item, and a REPLACED value such as a rotated
   *  webhook key or a refreshed token, never reads again from the copy when the file is later damaged or restored; and
   *  an item just added is not lost to damage of the file, which would make a device key be minted again). Every write,
   *  not only removals and rotations: an addition kept out of the copy is exactly the device key lost.
   *  A crash between the two leaves the OLD file (the write never returned, so it never happened) beside a copy that is
   *  already the new one; damage of the file then reads that copy, a value its writer was told failed, never an older
   *  one. A crash before the copy's rename leaves both as they were.
   *
   *  Linux: the file itself is written into, not replaced (`keepsFile`), so that the cover a command's sandbox puts over it stays on it. A
   *  write cut short there leaves a damaged file beside the copy that is already the new one: the case above, read the same way. */
  async #write(all: Record<string, string>, _from: { all: Record<string, string>; blob: Buffer | null; recovered: boolean }): Promise<void> {
    const iv = randomBytes(12);
    const head = Buffer.from([2, this.#code]);
    const c = createCipheriv("aes-256-gcm", await this.key(), iv);
    c.setAAD(head);
    const body = Buffer.concat([c.update(JSON.stringify(all), "utf8"), c.final()]);
    const next = Buffer.concat([head, iv, c.getAuthTag(), body]);
    await writePrivateFile(backupPath(this.path), next, this.#disk);
    await writePrivateFile(this.path, next, { ...this.#disk, keepsFile: true });
    if (!present(madePath(this.path))) await writePrivateFile(madePath(this.path), "a secrets file was made here\n", this.#disk);
  }

  async get(key: string) { return (await this.#load()).all[key] ?? null; }
  mutate(change: (all: Record<string, string>) => boolean): Promise<void> {
    return withSecretsLock(this.#lockPath, async () => {
      const from = await this.#load(true);
      const all = { ...from.all };
      if (change(all)) await this.#write(all, from);
    });
  }
  set(key: string, value: string) { return this.mutate((all) => { all[key] = value; return true; }); }
  delete(key: string) { return this.mutate((all) => { if (!(key in all)) return false; delete all[key]; return true; }); }
}

/** A key may be made only while there's no secrets file: one that exists was sealed with a key that must be found,
 *  never replaced (#205's S3). */
const missingKey = (where: string) => new ContractError("locked", `the secrets file's key is missing from ${where}: saved logins stay locked until it's back`);

/** The secrets file's key, kept in `vault` under `name`, made on first use (only while `secretsFile` doesn't exist). */
export function vaultKey(vault: Vault, secretsFile: string, name = "secrets-file-key", where = "the OS keyring"): () => Promise<Buffer> {
  let cached: Buffer | undefined;
  return async () => {
    if (cached) return cached;
    let text: string | null;
    try { text = await vault.get(name); } catch { throw new ContractError("locked", `${where} didn't answer`); }
    if (text === null) {
      if (secretsFileMade(secretsFile)) throw missingKey(where);
      text = randomBytes(32).toString("base64");
      await vault.set(name, text);
    }
    const k = Buffer.from(text, "base64");
    if (k.length !== 32) throw new ContractError("invalid", "the secrets file's key is damaged");
    return (cached = k);
  };
}

/** How `systemd-creds` seals the key here: `--user` (systemd 256 or later, the user's own credential key, with the TPM
 *  where there is one), or `--with-key=tpm2` on systemd 250 to 255 when the user can reach the TPM; null for neither. */
export interface SystemdCreds { readonly args: readonly string[]; readonly tpm: boolean }

export type CredsRunner = (argv: readonly string[], stdin?: string) => Promise<{ ok: boolean; out: string }>;

const bunCredsRunner: CredsRunner = async (argv, stdin) => {
  try {
    const p = Bun.spawn([...argv], { stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "ignore" });
    if (stdin !== undefined && p.stdin) { p.stdin.write(stdin); await p.stdin.end(); }
    const out = await new Response(p.stdout).text();
    return { ok: (await p.exited) === 0, out };
  } catch { return { ok: false, out: "" }; }
};

/** What `systemd-creds` offers on this Linux computer. */
export async function probeSystemdCreds(run: CredsRunner = bunCredsRunner): Promise<SystemdCreds | null> {
  const v = await run(["systemd-creds", "--version"]);
  const version = Number(/systemd\s+(\d+)/.exec(v.out)?.[1] ?? 0);
  if (!v.ok || version < 250) return null;
  const tpm = (await run(["systemd-creds", "has-tpm2", "--quiet"])).ok;
  if (version >= 256) return { args: ["--user"], tpm };
  return tpm ? { args: ["--with-key=tpm2"], tpm } : null;
}

/** The secrets file's key sealed by `systemd-creds` in `path` (`secrets.key.cred`), made on first use. */
export function systemdCredsKey(path: string, creds: SystemdCreds, secretsFile: string, run: CredsRunner = bunCredsRunner): () => Promise<Buffer> {
  let cached: Buffer | undefined;
  const name = "--name=moss-secrets-key";
  return async () => {
    if (cached) return cached;
    if (!present(path)) {
      if (secretsFileMade(secretsFile)) throw missingKey("its sealed credential (secrets.key.cred)");
      const fresh = randomBytes(32).toString("base64");
      // The half-made credential goes in the run folder, which every fence hides, and is flushed before it is renamed in.
      const tmp = join(dirname(path), ...SECRETS_TMP_DIR_SEGMENTS, `${basename(path)}.${process.pid}.tmp`);
      mkdirSync(dirname(tmp), { recursive: true, mode: 0o700 });
      const r = await run(["systemd-creds", ...creds.args, "encrypt", name, "-", tmp], fresh);
      if (!r.ok) { rmSync(tmp, { force: true }); throw new ContractError("locked", "systemd-creds could not seal the secrets file's key"); }
      chmodSync(tmp, 0o600);
      await flushFile(tmp);
      await renameDurably(tmp, path);
    }
    const r = await run(["systemd-creds", ...creds.args, "decrypt", name, path, "-"]);
    const k = Buffer.from(r.out.trim(), "base64");
    if (!r.ok || k.length !== 32) throw new ContractError("locked", "systemd-creds could not open the secrets file's key");
    return (cached = k);
  };
}

/** What `moss doctor` and the daemon's log say about a store's status: a warning when the key sits unsealed, so a
 *  plaintext key is never a silent default (the controller's condition); null when there's nothing to warn of. */
export function secretStoreWarning(status: SecretStoreStatus): string | null {
  if (status.state === "locked") return status.reason === KEYS_LOCKED ? KEYS_LOCKED : `saved logins are locked: ${status.reason ?? "unlock the keyring"}`;
  if (status.plaintext) return "saved logins are encrypted with a key kept unsealed in a file (no keyring, no systemd-creds here): anyone who can read your files can read them";
  return null;
}

/** A headless computer's last resort: the key in a file only the user can read (status `plaintext`). */
export function keyFileKey(path: string, secretsFile: string): () => Promise<Buffer> {
  return async () => {
    if (!present(path)) {
      if (secretsFileMade(secretsFile)) throw missingKey("its key file (secrets.key)");
      await writePrivateFile(path, randomBytes(32), secretDisk(secretsFile));
    }
    const k = readFileSync(path);
    if (k.length !== 32) throw new ContractError("invalid", "the key file is damaged");
    return k;
  };
}

export interface MossSecretStoreOptions {
  /** The MOSS home: the index is `credentials/index.json` there. */
  home: string;
  values: ValueBackend;
  status: SecretStoreStatus;
  clock?: Pick<Clock, "now">;
  /** Starts locked with this reason (a keyring still locked at the login screen). */
  locked?: string;
  /** Linux: asks again whether the key can be reached now; the values and status of a store that can be used, or undefined while it can't. */
  reopen?: () => Promise<{ values: ValueBackend; status: SecretStoreStatus } | undefined>;
  /** Linux: what a USE of a locked store does first (`keyring-ask.ts`): "not-needed" when the keyring is not the thing that is shut. */
  askKeyring?: () => Promise<KeyringAsk | "not-needed">;
  /** Says when the index was read from its second copy (the daemon's log by default). */
  log?: (line: string) => void;
  /** A test seam: called before each flush of the index's files (`PrivateFileDeps.beforeFlush`), to make a slow disk. */
  beforeFlush?: PrivateFileDeps["beforeFlush"];
}

interface Index { version: 1; items: Record<string, SecretMeta> }

/** An index as this store writes it, or null: the version, and each entry an item's meta under its own key. */
function parseIndex(bytes: Buffer): Index | null {
  let i: unknown;
  try { i = JSON.parse(bytes.toString("utf8")); } catch { return null; }
  if (typeof i !== "object" || i === null || (i as Index).version !== 1) return null;
  const items = (i as Index).items;
  if (typeof items !== "object" || items === null || Array.isArray(items)) return null;
  for (const [key, m] of Object.entries(items)) {
    if (typeof m !== "object" || m === null || typeof m.generation !== "number" || typeof m.ref?.name !== "string" || typeof m.ref.owner?.kind !== "string") return null;
    if (secretRefKey(m.ref) !== key) return null;
  }
  return i as Index;
}

const INDEX_DAMAGED = "the secret store's index (credentials/index.json) is damaged and its second copy (index.json.bak) can't be read: saved items still read, but none can be added, changed, removed or listed until one of them is restored (or both are deleted with credentials/index.made, to start the list afresh)";
const INDEX_MISSING = "the secret store's index (credentials/index.json) and its second copy are missing though one was made here: saved items still read, but none can be added, changed, removed or listed until one is restored (or credentials/index.made is deleted, to start the list afresh)";

/** The store's items over a value backend, with an index of what is there (every OS).
 *
 *  The VALUES are the authority: `get` answers what the value backend holds, so an index that is damaged, short, missing,
 *  or behind (a crash after the value was written and before the index) never makes a stored value read as "nothing
 *  there", and nothing that makes an item when it finds none (the device key) makes one over the old. An item the index
 *  doesn't know reads with generation 0.
 *
 *  The index is written as the secrets file is (`writePrivateFile`: owner-only from its first byte, the Windows ACL,
 *  flushed, renamed, the rename flushed), then its second whole copy, then once the note that one was made. A damaged or
 *  missing index is read from the second copy, and said once. With neither readable a write, a removal and a listing
 *  are refused with a plain reason (`invalid` when the index is there but damaged, `locked` when both are gone though
 *  the note says one was made), and nothing is written over them. A write of an item and its index holds the index's
 *  lock across this user's processes (`run/secrets-index.lock`, taken before the file's own), so the daemon and the CLI
 *  writing at once lose no entry. */
export class MossSecretStore implements SecretStore {
  readonly #o: MossSecretStoreOptions;
  readonly #listeners = new Listeners<SecretChange>();
  readonly #indexPath: string;
  readonly #copyPath: string;
  readonly #madePath: string;
  readonly #lockPath: string;
  readonly #disk: PrivateFileDeps;
  #unlockedStatus: SecretStoreStatus;
  #status: SecretStoreStatus;
  #values: ValueBackend;
  #retrying: Promise<boolean> | undefined;
  #toldCopy = false;
  #notedMade = false;

  constructor(o: MossSecretStoreOptions) {
    this.#o = o;
    this.#values = o.values;
    this.#indexPath = join(o.home, ...SECRETS_INDEX_SEGMENTS);
    this.#copyPath = join(o.home, ...SECRETS_INDEX_COPY_SEGMENTS);
    this.#madePath = join(o.home, ...SECRETS_INDEX_MADE_SEGMENTS);
    this.#lockPath = join(o.home, ...SECRETS_INDEX_LOCK_SEGMENTS);
    this.#disk = { tmpDir: join(o.home, ...SECRETS_TMP_DIR_SEGMENTS), ...(o.beforeFlush ? { beforeFlush: o.beforeFlush } : {}) };
    this.#unlockedStatus = { ...o.status };
    this.#status = o.locked === undefined ? { ...o.status } : { ...o.status, state: "locked", reason: o.locked };
  }

  status(): SecretStoreStatus { return { ...this.#status }; }

  /** The store's key became unreachable (the keyring locked). */
  lock(reason = "the keyring is locked"): void {
    this.#status = { ...this.#unlockedStatus, state: "locked", reason };
    this.#listeners.emit({ status: this.status() });
  }

  unlock(): void {
    this.#status = { ...this.#unlockedStatus };
    this.#listeners.emit({ status: this.status() });
  }

  /** Whether this store can ask again for a key it could not reach (it was opened with a way to: Linux's keyring). */
  canRetryUnlock(): boolean { return this.#o.reopen !== undefined; }

  /** A store that opened locked asks again: when its key can now be reached, it takes the key's values and says it unlocked (its status event),
   *  and the answer is true; while the keyring still can't be reached, false. Never raises a prompt (`reopen` reads the keyring's state first). */
  retryUnlock(): Promise<boolean> {
    if (this.#status.state !== "locked" || this.#o.reopen === undefined) return Promise.resolve(this.#status.state !== "locked");
    return this.#retrying ??= (async () => {
      try {
        const again = await this.#o.reopen!();
        if (again === undefined || this.#status.state !== "locked") return this.#status.state !== "locked";
        this.#values = again.values;
        this.#unlockedStatus = { ...again.status };
        this.unlock();
        return true;
      } catch { return false; }
    })().finally(() => { this.#retrying = undefined; });
  }

  /** The index: the file, else its second copy (said once), else empty on a home where none was ever made. Throws
   *  `invalid` when the index is there but neither copy reads, `locked` when both are gone though one was made. */
  async #index(): Promise<Index> {
    let damaged = false;
    for (const [path, isCopy] of [[this.#indexPath, false], [this.#copyPath, true]] as const) {
      if (!present(path)) continue;
      let bytes: Buffer;
      try { bytes = await readFileRetrying(path); } catch { damaged ||= !isCopy; continue; }
      const i = parseIndex(bytes);
      if (i === null) { damaged ||= !isCopy; continue; }
      if (!isCopy) this.#noteMade();
      if (isCopy && !this.#toldCopy) {
        this.#toldCopy = true;
        (this.#o.log ?? ((l: string) => console.error(l)))(`[secrets] the store's index (credentials/index.json) was ${damaged ? "damaged" : "missing"}: read from its second copy (index.json.bak); the next write puts it back`);
      }
      return i;
    }
    if (damaged) throw new ContractError("invalid", INDEX_DAMAGED);
    if (present(this.#madePath)) throw new ContractError("locked", INDEX_MISSING);
    return { version: 1, items: {} };
  }

  /** A home whose index was made before the note existed (before lane SE) gets the note the first time its index
   *  reads whole, so losing both copies later is `locked` there too, never a quiet empty list. Best effort. */
  #noteMade(): void {
    if (this.#notedMade) return;
    this.#notedMade = true;
    try { if (present(this.#madePath)) return; } catch { return; }
    // In the store's own order (after the write that read the index, if one did), never beside another write of it; not
    // waited for. A stop waits for it like any other write (`drainPrivateWrites`).
    void this.#serial(async () => { if (!present(this.#madePath)) await writePrivateFile(this.#madePath, "an index of saved items was made here\n", this.#disk); })
      .catch(() => { this.#notedMade = false; });
  }

  /** Writes the index, then its second copy, then (once) the note that one was made: each whole and durable. */
  async #save(i: Index): Promise<void> {
    const bytes = JSON.stringify(i);
    await writePrivateFile(this.#indexPath, bytes, this.#disk);
    await writePrivateFile(this.#copyPath, bytes, this.#disk);
    if (!present(this.#madePath)) await writePrivateFile(this.#madePath, "an index of saved items was made here\n", this.#disk);
  }

  /** A use of a store that is locked on a keyring: asks the keyring once (it may show the system's unlock prompt on a desktop), with a time limit,
   *  and takes the key when it opened. Never from a re-check (`retryUnlock`), and never with no display: the use is then told the keys are locked. */
  async #usable(): Promise<void> {
    if (this.#status.state !== "locked" || this.#o.reopen === undefined || this.#o.askKeyring === undefined) return;
    const r = await this.#o.askKeyring();
    if (r === "not-needed") return;
    if (r === "answered") await this.retryUnlock();
    if (this.#status.state === "locked" && r !== "recheck") throw new ContractError("locked", KEYS_LOCKED);
  }

  #unlocked(): void {
    if (this.#status.state === "locked") throw new ContractError("locked", `the secret store is locked${this.#status.reason ? `: ${this.#status.reason}` : ""}`);
  }

  /** One write at a time, in this process and across this user's processes: an item and its index entry together. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    return withSecretsLock(this.#lockPath, fn);
  }

  async get(ref: SecretRef): Promise<SecretValue | null> {
    await this.#usable();
    this.#unlocked();
    const key = secretRefKey(ref);
    // The value is the authority; the index only gives its generation (0 when it can't).
    const value = await this.#values.get(key);
    if (value === null) return null;
    let generation = 0;
    try { generation = (await this.#index()).items[key]?.generation ?? 0; } catch { /* the index can't be read: the value still can */ }
    return { value: new Secret(value), generation };
  }

  async set(ref: SecretRef, value: string | Secret, opts: { synced?: boolean } = {}): Promise<SecretMeta> {
    await this.#usable();
    return this.#serial(() => this.#setHeld(ref, value, opts));
  }

  /** The item, or the one `make` gives written first: the read and the write in ONE hold of the index's lock, across
   *  this user's processes, so two processes starting on a fresh home never each make one and the second overwrite the
   *  first (review should-fix 4). What everything that makes an item when it finds none uses (the device key, the box
   *  key, a routine's webhook key, the registry's key). */
  async getOrCreate(ref: SecretRef, make: () => string | Secret, opts: { synced?: boolean } = {}): Promise<SecretValue> {
    await this.#usable();
    return this.#serial(async () => {
      const found = await this.get(ref);
      if (found !== null) return found;
      const made = make();
      const meta = await this.#setHeld(ref, made, opts);
      return { value: made instanceof Secret ? made : new Secret(made), generation: meta.generation };
    });
  }

  /** `set`'s work, with the index's lock already held. */
  async #setHeld(ref: SecretRef, value: string | Secret, opts: { synced?: boolean }): Promise<SecretMeta> {
    this.#unlocked();
    if (!SECRET_NAME_RE.test(ref.name)) throw new ContractError("invalid", "a secret's name is 1–128 of A-Z a-z 0-9 . _ : -");
    const key = secretRefKey(ref);
    const index = await this.#index(); // read before the value is written: a damaged index refuses the write whole
    const meta: SecretMeta = {
      ref: { owner: { ...ref.owner }, name: ref.name },
      generation: (index.items[key]?.generation ?? 0) + 1,
      updatedAt: this.#o.clock?.now() ?? Date.now(),
      synced: ref.owner.kind === "device" ? false : (opts.synced ?? true),
    };
    await this.#values.set(key, value instanceof Secret ? value.reveal() : value);
    index.items[key] = meta;
    await this.#save(index);
    this.#listeners.emit({ meta: { ...meta }, deleted: false });
    return { ...meta };
  }

  async delete(ref: SecretRef): Promise<boolean> {
    await this.#usable();
    return this.#serial(async () => {
      this.#unlocked();
      const key = secretRefKey(ref);
      const index = await this.#index();
      // An item the index doesn't know (a crash after its value was written) is still removed: the values are the authority.
      const meta = index.items[key] ?? ((await this.#values.get(key)) === null ? undefined
        : { ref: { owner: { ...ref.owner }, name: ref.name }, generation: 0, updatedAt: this.#o.clock?.now() ?? Date.now(), synced: false });
      if (!meta) return false;
      await this.#values.delete(key);
      delete index.items[key];
      await this.#save(index);
      this.#listeners.emit({ meta: { ...meta }, deleted: true });
      return true;
    });
  }

  async list(owner?: SecretOwner): Promise<SecretMeta[]> {
    const want = owner ? secretOwnerKey(owner) : undefined;
    return Object.values((await this.#index()).items)
      .filter((m) => want === undefined || secretOwnerKey(m.ref.owner) === want)
      .map((m) => ({ ...m, ref: { owner: { ...m.ref.owner }, name: m.ref.name } }))
      .sort((a, b) => secretRefKey(a.ref).localeCompare(secretRefKey(b.ref)));
  }

  watch(fn: (change: SecretChange) => void): () => void { return this.#listeners.add(fn); }

  /** Removes the index, its second copy and the note (tests' and an uninstaller's clean-up; the values go with their backend). */
  dropIndex(): void { for (const p of [this.#indexPath, this.#copyPath, this.#madePath]) rmSync(p, { force: true }); }
}

/** What `chooseFileStore` settled on for the secrets file on this computer. */
export interface FileStoreChoice {
  /** Where the file's key is kept (and what the file's header records). */
  readonly source: SecretKeySource;
  /** Reads the key (making it on first use, only while there is no secrets file). */
  readonly key: () => Promise<Buffer>;
  /** `systemd-creds` sealed it with the TPM's help. */
  readonly tpm?: boolean;
  /** What the OS store that holds MOSS's older items said when asked (Linux: the Secret Service; Windows: always there). */
  readonly osStore?: "absent" | "locked" | "unlocked";
  /** A key file chosen over a keyring that is there but locked and that nothing in this session can unlock (the file's header
   *  records it, so a later start does not decide again from the environment alone). */
  readonly headless?: HeadlessKeyFile;
  /** Set when the key can't be reached now (a locked keyring, a keyring that isn't running, a file that may have been
   *  replaced): the store answers `locked` with this reason, and never opens or writes the file. */
  readonly locked?: string;
}

/** How long the fallback probe of a keyring whose state could not be read may take before the keyring counts as locked. */
const PROBE_LIMIT_MS = 8_000;

/** The Linux keyring's state when the caller names none: read off the session bus without prompting (`secretServiceState`) when the OS store is
 *  the real one; a vault a caller injected, or a process under a test that is not on the private bus (its store is in memory), says `unknown`,
 *  which takes the vault's own probe as before. */
export function defaultServiceState(o: { vault?: unknown }): () => Promise<SecretServiceState> {
  if (o.vault !== undefined || (underTest() && !privateBus())) return async () => "unknown";
  return () => secretServiceState();
}

/** The asker a use of a locked keyring goes through (`keyring-ask.ts`): the normal read of the file's key, and for a keyring that holds none yet
 *  (a fresh home) the write that makes it, either of which raises the system's unlock prompt on a shut keyring. One per keyring service in the
 *  process, so the contract store and the flat-name store share one prompt and one back-off; a caller that injects a vault gets its own. */
export function defaultKeyringAsker(o: { service: string; vault?: (service: string) => Vault; serviceState: () => Promise<SecretServiceState>; limitMs?: number }): KeyringAsker {
  const make = () => {
    const keys = (o.vault ?? bunVault)(`${o.service}.key`);
    return keyringAsker({
      read: async () => { if ((await keys.get("secrets-file-key")) === null) { await keys.set("probe", "1"); await keys.delete("probe"); } },
      stateAfter: o.serviceState,
      ...(o.limitMs !== undefined ? { limitMs: o.limitMs } : {}),
    });
  };
  return o.vault === undefined && o.limitMs === undefined ? sharedKeyringAsker(o.service, make) : make();
}

export interface FileStoreOptions {
  /** Linux: the keyring's state, read without asking it for anything that prompts (tests; `secretServiceState` by default). */
  serviceState?: () => Promise<SecretServiceState>;
  /** The MOSS home: the file is `secrets.enc` there. */
  home: string;
  /** The daemon's Keychain service (`keychainService(profile, home)`): the file's key is `<service>.key`. */
  service: string;
  os: "windows" | "linux";
  vault?: (service: string) => Vault;
  interactive?: boolean;
  /** Linux: what `systemd-creds` offers (`probeSystemdCreds`); probed when not given. */
  systemdCreds?: SystemdCreds | null;
  credsRunner?: CredsRunner;
}

/** Where the key of this computer's secrets file is kept, decided as spec §8.5 says: a file already made keeps its
 *  key's source and waits while that source can't be reached (#205's S3); a new one takes Credential Manager on
 *  Windows, an unlocked Secret Service on Linux, a locked one that someone can unlock (waited for), `systemd-creds`
 *  where the computer has it, and last a key file only the user can read (labelled `plaintext`). The one decision both
 *  the contract store (`openMossSecretStore`) and the flat-name store's backend (`fileSecretsBackend`) take their file
 *  from, so the two can never disagree about where the key is. */
export async function chooseFileStore(o: FileStoreOptions): Promise<FileStoreChoice> {
  const seen: { osStore?: "absent" | "locked" | "unlocked" } = {};
  let c: FileStoreChoice;
  try { c = await chooseFileStoreInner(o, seen); }
  catch (e) {
    // A file that can't be looked at now (`present`): locked, never a new store, and the daemon still starts.
    if (!(e instanceof ContractError) || e.code !== "locked") throw e;
    return { source: o.os === "windows" ? "credential-manager" : "key-file", key: async () => { throw e; }, locked: e.message };
  }
  return seen.osStore === undefined ? c : { ...c, osStore: seen.osStore };
}

async function chooseFileStoreInner(o: FileStoreOptions, seen: { osStore?: "absent" | "locked" | "unlocked" }): Promise<FileStoreChoice> {
  const { os } = o;
  const vault = o.vault ?? bunVault;
  const file = join(o.home, SECRETS_FILE_NAME);
  const keyFile = join(o.home, SECRETS_KEY_FILE_NAME);
  const sealedFile = join(o.home, SECRETS_SEALED_KEY_FILE_NAME);
  const keys = vault(`${o.service}.key`);
  // The previous whole file speaks for a file that is damaged or gone (`EncryptedFileValues` reads from it).
  let rec = recordedChoice(file);
  if (rec === null || rec === "unreadable") {
    const previous = recordedChoice(join(o.home, ...SECRETS_BACKUP_SEGMENTS));
    if (previous !== null && previous !== "unreadable") rec = previous;
  }
  const recorded: SecretKeySource | null | "unreadable" = rec === null || rec === "unreadable" ? rec : rec.source;
  const recordedHeadless: HeadlessKeyFile | undefined = rec !== null && rec !== "unreadable" ? rec.headless : undefined;
  if (recorded === "unreadable") {
    return { source: os === "windows" ? "credential-manager" : "key-file", key: async () => { throw new ContractError("invalid", "the secrets file is not one this store wrote"); }, locked: "the secrets file isn't one this store wrote" };
  }

  if (os === "windows") {
    if (recorded !== null && recorded !== "credential-manager") return { source: recorded, key: keyFileKey(keyFile, file), locked: `the secrets file's key is kept in ${recorded}, which Windows doesn't have` };
    const answers = await vaultAnswers(keys);
    seen.osStore = answers === "yes" ? "unlocked" : "locked";
    return { source: "credential-manager", key: vaultKey(keys, file, undefined, "Credential Manager"), ...(answers === "yes" ? {} : { locked: "Credential Manager didn't answer" }) };
  }

  // Linux. A file already made keeps its key's source, and is locked while that source can't be reached (#205's S3).
  // The keyring's state is read first WITHOUT asking it for anything that could raise a prompt (`secretServiceState`): a write to a locked
  // or not yet made login keyring starts an unlock prompt, and on a login nobody can answer (a server, an auto-login desktop) the call
  // never returns, and the engine with it. Only a keyring seen open is then used; one that can't be told is probed with a time limit.
  const state = await (o.serviceState ?? defaultServiceState(o))();
  const service = state === "unknown" ? await probeSecretService(keys, PROBE_LIMIT_MS) : state;
  seen.osStore = service;
  const interactive = o.interactive ?? Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  // A file that claims a weaker key than this computer keeps (a planted secrets.enc saying `key-file`, with a planted
  // secrets.key) is taken as replaced: locked, never opened or written under the weaker key (#205's check 2).
  // A keyring that is there but locked (or unreadable) may hold the real key, so a file claiming the unsealed key
  // file waits until the keyring answers (#205's check 3). The one exception is a file this engine made itself over exactly
  // that locked keyring (its header says so: `headless`) while nothing in this session can unlock it (no display): it was never
  // sealed under a keyring key, so there is none to wait for. With a display present the person can unlock, and it waits as before.
  if (recorded === "key-file" && service === "locked" && !(recordedHeadless !== undefined && !interactive)) {
    return { source: "key-file", key: async () => { throw new ContractError("locked", "the keyring is locked"); }, locked: KEYS_LOCKED };
  }
  if (recorded !== null) {
    const rank: Record<SecretKeySource, number> = { "key-file": 0, "systemd-creds": 1, "secret-service": 2, "credential-manager": 2 };
    let vaultHasKey = false;
    // Only an open keyring is read: a read of a shut one would prompt (and a keyring that is not there has no key to find).
    if (service === "unlocked") { try { vaultHasKey = (await keys.get("secrets-file-key")) !== null; } catch { /* unreachable: no evidence either way */ } }
    const strongest = vaultHasKey ? 2 : present(sealedFile) ? 1 : 0;
    if (rank[recorded] < strongest) {
      return { source: recorded, key: async () => { throw new ContractError("locked", "the secrets file may have been replaced"); }, locked: "the secrets file claims a weaker key than this environment keeps: it may have been replaced, so saved logins stay locked" };
    }
  }
  const credsOf = async () => (o.systemdCreds !== undefined ? o.systemdCreds : await probeSystemdCreds(o.credsRunner));
  const sealed = (creds: SystemdCreds): FileStoreChoice => ({ source: "systemd-creds", key: systemdCredsKey(sealedFile, creds, file, o.credsRunner), tpm: creds.tpm });
  if (recorded === "secret-service") return { source: "secret-service", key: vaultKey(keys, file), ...(service === "unlocked" ? {} : { locked: service === "absent" ? "the keyring that holds the key isn't running" : KEYS_LOCKED }) };
  if (recorded === "systemd-creds") {
    const creds = await credsOf();
    return creds ? sealed(creds) : { source: "systemd-creds", key: async () => { throw missingKey("systemd-creds"); }, locked: "systemd-creds, which holds the key, isn't available here" };
  }
  if (recorded === "key-file") return { source: "key-file", key: keyFileKey(keyFile, file), ...(recordedHeadless !== undefined ? { headless: recordedHeadless } : {}) };
  if (recorded === "credential-manager") return { source: "credential-manager", key: vaultKey(keys, file), locked: "the secrets file's key is kept in Credential Manager, which Linux doesn't have" };

  // A new store: `secretKeySourceFor`'s one decision. A keyring that is there but locked is never passed over for the unsealed key
  // file while someone can unlock it (#205's S3: it's waited for) or systemd-creds can seal the key; where neither, the key file
  // is the answer, as for a computer with no keyring, and the header says why (the headless choice, fresh home or not).
  const needCreds = service !== "unlocked" && !(service !== "absent" && interactive);
  const creds = needCreds ? await credsOf() : null;
  const pick = secretKeySourceFor({ os: "linux", secretService: service, interactive, systemdCreds: creds !== null, tpm: creds?.tpm ?? false, fresh: service === "locked" ? homeIsFresh(o.home) : false });
  if ("locked" in pick) return { source: "secret-service", key: vaultKey(keys, file), locked: service === "locked" ? KEYS_LOCKED : pick.locked };
  if (pick.source === "secret-service") return { source: "secret-service", key: vaultKey(keys, file) };
  if (pick.source === "systemd-creds") return sealed(creds!);
  return { source: "key-file", key: keyFileKey(keyFile, file), ...(pick.headless !== undefined ? { headless: pick.headless } : {}) };
}

/** The home holds nothing an old token could be paired with: no secrets file was ever made here (the file, its previous copy or the
 *  note that one was), no contract-store index (`credentials/index.json`, its second copy or the note), and no file under
 *  `devices/` (`registry.json` the paired devices and peers, `program-keys.json`, `terminal-changes.json`). Anything unreadable
 *  counts as not fresh. A planter can make a home look not fresh (the engine then only waits longer), and can make it look
 *  fresh only by deleting those records, which a process with the home's write rights can do to the secrets file as well. */
export function homeIsFresh(home: string): boolean {
  const file = join(home, SECRETS_FILE_NAME);
  if (secretsFileMade(file)) return false;
  for (const segs of [SECRETS_INDEX_SEGMENTS, SECRETS_INDEX_COPY_SEGMENTS, SECRETS_INDEX_MADE_SEGMENTS]) if (present(join(home, ...segs))) return false;
  try {
    for (const e of readdirSync(join(home, "devices"), { withFileTypes: true })) if (!e.isDirectory() || readdirSync(join(home, "devices", e.name)).length > 0) return false;
  } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; }
  return true;
}

/** What a store's status says about a choice: its backend, where the key is, the `plaintext` label. */
export function fileStoreStatus(c: FileStoreChoice): SecretStoreStatus {
  return { backend: "encrypted-file", keySource: c.source, ...(c.source === "systemd-creds" ? { tpm: c.tpm ?? false } : {}), plaintext: c.source === "key-file", state: "unlocked" };
}

/** This computer's store (spec §8.5): the Keychain on macOS; on Windows and Linux the encrypted file, its key in
 *  Credential Manager or the Secret Service, or on a headless Linux computer a key file labelled `plaintext`
 *  sealed by `systemd-creds` where it is here, and only as a last resort a key file labelled `plaintext`, which
 *  `secretStoreWarning` turns into a warning. `vault` stands in for `Bun.secrets` (tests). */
export async function openMossSecretStore(o: {
  home: string;
  /** The daemon's Keychain service (`keychainService(profile, home)`); the store keeps its items under `<service>.items`
   *  and the file's key under `<service>.key`, apart from the inherited items. */
  service: string;
  os?: "macos" | "windows" | "linux";
  vault?: (service: string) => Vault;
  clock?: Pick<Clock, "now">;
  interactive?: boolean;
  /** Linux: what `systemd-creds` offers (`probeSystemdCreds`); probed when not given. */
  systemdCreds?: SystemdCreds | null;
  credsRunner?: CredsRunner;
  /** Linux: the keyring's state (tests; read off the session bus without a prompt by default). */
  serviceState?: () => Promise<SecretServiceState>;
  /** Linux: what a use of a locked keyring asks through (tests; `defaultKeyringAsker` by default). */
  keyringAsk?: KeyringAsker;
}): Promise<MossSecretStore> {
  const os = o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const vault = o.vault ?? bunVault;
  const clock = o.clock ? { clock: o.clock } : {};
  if (os === "macos") return new MossSecretStore({ home: o.home, values: new KeychainValues(vault(`${o.service}.items`)), status: { backend: "keychain", plaintext: false, state: "unlocked" }, ...clock });
  // The OS vault is the real one unless the caller gave one: the keyring's state is then read without a prompt (`defaultServiceState`).
  const serviceState = o.serviceState ?? defaultServiceState({ vault: o.vault });
  const c = await chooseFileStore({ ...o, os, vault, serviceState });
  const valuesFor = (choice: FileStoreChoice) => new EncryptedFileValues(join(o.home, SECRETS_FILE_NAME), choice.key, choice.source, undefined, choice.headless !== undefined ? { headless: choice.headless } : {});
  // Linux: a keyring that was shut when the engine started is asked again later (the person signs in at the desktop), and the store then takes
  // its key without the engine restarting. Where the key can't be reached by asking again (Windows, a key file), nothing is asked.
  const reopen = os === "linux" && c.locked !== undefined
    ? async () => { const again = await chooseFileStore({ ...o, os, vault, serviceState }); return again.locked === undefined ? { values: valuesFor(again) as ValueBackend, status: fileStoreStatus(again) } : undefined; }
    : undefined;
  // A use of the shut keyring asks it once (a desktop session only); the start and every re-check never do.
  const asker = reopen !== undefined ? (o.keyringAsk ?? defaultKeyringAsker({ service: o.service, ...(o.vault ? { vault: o.vault } : {}), serviceState })) : undefined;
  const askKeyring = asker !== undefined ? async () => ((await serviceState()) === "locked" ? asker.ask() : "not-needed" as const) : undefined;
  return new MossSecretStore({
    home: o.home, values: valuesFor(c), status: fileStoreStatus(c),
    ...(c.locked !== undefined ? { locked: c.locked } : {}), ...(reopen !== undefined ? { reopen } : {}), ...(askKeyring !== undefined ? { askKeyring } : {}), ...clock,
  });
}

/** Whether an OS vault answers at all (a read). */
async function vaultAnswers(v: Vault): Promise<"yes" | "no"> {
  try { await v.get("probe"); return "yes"; } catch { return "no"; }
}

/** The Secret Service, probed by a write (a service with no login collection answers reads and refuses writes, measured
 *  on the Ubuntu 26.04 VM). `absent` only when the session bus says no such service is there (or there's no bus);
 *  any other refusal is `locked`, never taken for "no keyring" (#205's S3). */
export async function probeSecretService(keys: Vault, limitMs?: number): Promise<"unlocked" | "locked" | "absent"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = (async () => { await keys.set("probe", "1"); await keys.delete("probe"); })();
    // A limit: a service whose prompt nobody answers never returns, and that is "locked", not a wait with no end.
    if (limitMs === undefined) await probe;
    else {
      probe.catch(() => undefined);
      await Promise.race([probe, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the keyring didn't answer in time (locked)")), limitMs); timer.unref?.(); })]);
    }
    return "unlocked";
  } catch (e) {
    const m = String(e);
    return /ServiceUnknown|was not provided by any|NoServer|Cannot autolaunch|DBUS_SESSION_BUS_ADDRESS|Failed to connect to socket|No such file or directory|not supported on this platform/i.test(m) ? "absent" : "locked";
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
