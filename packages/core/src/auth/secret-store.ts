import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keychainService, resolveMossProfile } from "../profile";
import { inTurn } from "./in-turn";
import { isolatedTestBackend, testHomeKeepsFile, underTest } from "./test-isolation";

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  /**
   * WS-19 (W19-2): remove the item outright. `true` when something was actually removed, `false`
   * when there was nothing there — the exact shape `credential.remove`'s `removed` field reports.
   *
   * MOSS used to have no delete at all: `clearCredentialMaterial` wrote an EMPTY STRING and every
   * reader treated a blank as absent (`readCredentialMaterial`'s own `if (!raw) return null`). That
   * blank-as-absent rule is NOT retired by this method — a home written by an older build still
   * holds blanked items, and they must keep reading as absent — but a *new* removal deletes rather
   * than blanks, so a removed credential leaves no row behind at all.
   */
  delete(name: string): Promise<boolean>;
  /** The item, or the one `make` gives written first, in one step across processes where the backend can (the secrets
   *  file on Windows and Linux); absent where it can't (the Keychain). `made` says which. A blank item is absent. */
  getOrCreate?(name: string, make: () => string): Promise<{ value: string; made: boolean }>;
}

// DD branch review rider: resolved ONCE at module load (unlike `launchdLabel()`'s call-time
// `resolveMossProfile()` default param) — deliberate, but it means `MOSS_PROFILE` must be set
// in the environment BEFORE this module is first imported. Mutating `process.env.MOSS_PROFILE`
// afterward is inert; `SERVICE` will not re-resolve. This is why a launchd-installed dev daemon
// MUST have `MOSS_PROFILE` baked into its plist's `EnvironmentVariables` (see
// `packages/cli/src/launchd.ts` `renderPlist`) rather than relying on any later mutation.
//
// ISOLATION FIX (2026-10-09): the home an EXPLICIT `MOSS_HOME` names is passed through, so a process run on a
// custom home honours `MOSS_KEYCHAIN_SERVICE` (`keychainService`'s own rule). Without it this store — the
// daemon's and the CLI's — always used the profile's REAL service: a hand-started daemon on a temp home probed
// `com.waifucave.moss.core[.dev]` and raised one Keychain prompt per item another binary created. No `MOSS_HOME`
// still means "assert nothing" (the real service), exactly as before.
//
// LAZY (#243): resolved at the first store's construction, not at import, so nothing about the Keychain (its warning
// for an overridden service included) runs before main.ts's startup checks have had their say.
let defaultService: string | undefined;
export function defaultSecretService(): string {
  defaultService ??= keychainService(resolveMossProfile(), explicitMossHome());
  return defaultService;
}

function explicitMossHome(): string | undefined {
  const home = process.env.MOSS_HOME;
  return home !== undefined && home.length > 0 ? home : undefined;
}


/** `app-token-acl.ts`'s `APP_TOKEN_SHADOW_SUFFIX`, spelled here so this module stays free of the FFI. */
export const MIGRATION_SHADOW_SUFFIX = ".migrating";

/** Windows: this process's one line of calls to the credential store (`in-turn.ts`). */
const windowsStore = inTurn(() => Bun.secrets);

let testBackend: Pick<typeof Bun.secrets, "get" | "set" | "delete"> | undefined;

/** Tests only: the backend every store built without one gets while this is set (an in-memory recorder), so a test
 *  that boots the daemon without injected secrets never reaches a real keychain. In-process: no environment variable
 *  or file can set it. */
export function setDefaultSecretsBackendForTests(backend: Pick<typeof Bun.secrets, "get" | "set" | "delete"> | undefined): void {
  testBackend = backend;
}

/** The raw OS secret store: on macOS keychain-ffi pinned to the account's login keychain (`login-keychain.ts` says
 *  why the search list `Bun.secrets` uses is not enough); elsewhere `Bun.secrets` (libsecret, the Credential
 *  Manager). Loaded only on macOS, so this module stays free of the FFI everywhere else. On Windows and Linux this is
 *  NOT where MOSS keeps its secrets (`defaultSecretsBackend` is, the encrypted file): it holds only that file's key
 *  (`secrets/moss-secret-store.ts`'s `bunVault`) and is what the one-time move out of the OS store reads. */
export function osSecretsBackend(): Pick<typeof Bun.secrets, "get" | "set" | "delete"> {
  if (testBackend !== undefined) return testBackend;
  // Under a test (a test daemon too, by the variables it inherits): an isolated store only (test-isolation.ts). On
  // macOS the pinned backend below already opens the test keychain file, or throws.
  if (process.platform !== "darwin") {
    const os = process.platform === "win32" ? windowsStore : Bun.secrets;
    return underTest() ? isolatedTestBackend(os) : os;
  }
  const { pinnedSecretsBackend } = require("./login-keychain") as typeof import("./login-keychain");
  return pinnedSecretsBackend();
}

/** Where MOSS's named secrets (provider keys, sign-in tokens, the pairing tokens) are kept, the one door for every
 *  reader and writer of them (`KeychainSecretStore`, the MCP sign-in store, the CLI): on macOS the login keychain
 *  (`osSecretsBackend`); on Windows and Linux the encrypted secrets file in the MOSS home, its key in the OS store
 *  (spec §9.1, §8.5; `secrets/file-backend.ts`). A process under a test never reaches the file of any home it did not
 *  name: it gets the isolated store `osSecretsBackend` gives (so a test that builds a store with no home can never write
 *  the real `~/.moss`); a test of the file backend builds it itself, on a temp home. `home` and `service` default to the
 *  process's own (`MOSS_HOME`, the profile's service). `file` forces the file under a test, for a home and service the test names; an engine
 *  the acceptance run starts takes it by its home (`testHomeKeepsFile`). */
export function defaultSecretsBackend(o: { home?: string; service?: string; file?: boolean } = {}): Pick<typeof Bun.secrets, "get" | "set" | "delete"> {
  // `file: true` is for a test of the Windows and Linux wiring that names its own throwaway home and service: it takes the
  // very path a daemon takes there, never the isolated store. (It is no way to reach a real home: the home is the caller's.)
  const forced = o.file === true && o.home !== undefined && o.service !== undefined && process.platform !== "darwin";
  if (!forced && (testBackend !== undefined || process.platform === "darwin")) return osSecretsBackend();
  const home = o.home ?? (require("../moss-dir") as typeof import("../moss-dir")).resolveMossHome();
  if (!forced && underTest() && !testHomeKeepsFile(home)) return osSecretsBackend();
  const { sharedFileSecretsBackend } = require("../secrets/file-backend") as typeof import("../secrets/file-backend");
  return sharedFileSecretsBackend({ home, service: o.service ?? keychainService(resolveMossProfile(), home) });
}

/** The daemon's own store of named secrets (`daemon.ts` builds it with this, and a test of the Windows and Linux wiring calls
 *  this same function): `KeychainSecretStore` over `defaultSecretsBackend` for this home and service. `file` is a TEST-ONLY
 *  door (see `defaultSecretsBackend`): both `home` and `service` must be named by the caller, and the file's key still goes
 *  through the isolated OS store. */
export function daemonSecretStore(o: { home: string; service: string; file?: boolean }): KeychainSecretStore {
  return new KeychainSecretStore(defaultSecretsBackend({ home: o.home, service: o.service, ...(o.file ? { file: true } : {}) }), o.service);
}

/** Production store: the OS's secret store, on macOS the login keychain by path (`defaultSecretsBackend`). */
export class KeychainSecretStore implements SecretStore {
  /** `backend`/`service` exist for tests only (a recording fake, or a throwaway keychain — never the real one). */
  constructor(private readonly backend: Pick<typeof Bun.secrets, "get" | "set" | "delete"> = defaultSecretsBackend(), private readonly service: string = defaultSecretService()) {}
  async get(name: string): Promise<string | null> {
    return (await this.backend.get({ service: this.service, name })) ?? null;
  }
  async set(name: string, value: string): Promise<void> {
    await this.backend.set({ service: this.service, name, value });
  }
  /** Present only over a backend that can read and write in one hold (`fileSecretsBackend`'s `getOrSet`). */
  get getOrCreate(): ((name: string, make: () => string) => Promise<{ value: string; made: boolean }>) | undefined {
    const b = this.backend as { getOrSet?: (a: { service: string; name: string }, make: () => string) => Promise<{ value: string; made: boolean }> };
    if (typeof b.getOrSet !== "function") return undefined;
    return (name, make) => b.getOrSet!({ service: this.service, name }, make);
  }
  /** The backend's delete (`Bun.secrets.delete`'s contract) already answers the exact boolean this interface promises ("true if a
   *  credential was deleted, false if not found"), so nothing is re-derived here. WS-27: a migration
   *  shadow of the item (`<name>.migrating`, `auth/credential-acl.ts`) goes with it, so a removed
   *  credential can never be restored from one — deleted FIRST; its own result does not change the answer. */
  async delete(name: string): Promise<boolean> {
    // The shadow FIRST: a crash between the two deletes must never leave a shadow beside a missing original,
    // which recovery would restore.
    if (!name.endsWith(MIGRATION_SHADOW_SUFFIX)) {
      try { await this.backend.delete({ service: this.service, name: `${name}${MIGRATION_SHADOW_SUFFIX}` }); } catch { /* none, or not ours */ }
    }
    return await this.backend.delete({ service: this.service, name });
  }
}

/** Test/CI store: 0600 files in a directory. Never used in production paths. */
export class FileSecretStore implements SecretStore {
  constructor(private readonly dir: string) { mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  async get(name: string): Promise<string | null> {
    const p = join(this.dir, name);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  }
  async set(name: string, value: string): Promise<void> {
    const p = join(this.dir, name);
    writeFileSync(p, value, { mode: 0o600 });
  }
  /** Unlink, reporting whether a file was actually there. `rmSync(..., {force:true})` never throws
   *  for a missing path, so the existence check decides the return value rather than a caught
   *  ENOENT. */
  async delete(name: string): Promise<boolean> {
    const p = join(this.dir, name);
    const existed = existsSync(p);
    rmSync(p, { force: true });
    return existed;
  }
}
