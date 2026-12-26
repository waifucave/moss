// The dummies of the `computers` unit's key rows (keys-sync-step.ts), and the one process that plants the dummy sign-in.
//
// A person's Codex sign-in is written to the engine's named store by `moss login`, a process of its own; the engine's running
// door for a sign-in is a browser flow against the provider, which the run never reaches. So the sign-in row stops Alpha's
// engine, runs this file in Alpha's own environment (the run's `baseEnv()`: its home, its keychain service, its throwaway
// keychain), and starts the engine again: its first look at the store finds the sign-in and offers it to Beta, as it finds
// one `moss login` wrote. The store is the engine's own (`daemonSecretStore`, the same call and service the daemon makes).
//
// It is run only by the acceptance run, with the run's environment (see the guard below for exactly what it checks).
//
// Nothing here is a secret, and nothing here reaches a network: the tokens say so, and the expiry is the year 2100, so no
// computer ever finds the token due for a renewal (the refresher renews only a token near its expiry). Prints `planted` when
// the sign-in reads back as written, and never a value.
//
// The top of this file imports nothing of the engine (the unit's step table imports it for its constants); the engine's own
// modules are loaded only when it runs as the script.

/** The dummy API key the key row sets on Alpha. */
export const KEYS_API_DUMMY = "ACCEPTANCE-DUMMY-API-KEY-not-a-secret";
/** The dummy sign-in's two tokens. */
export const KEYS_SIGN_IN_ACCESS_DUMMY = "ACCEPTANCE-DUMMY-SIGN-IN-ACCESS-not-a-secret";
export const KEYS_SIGN_IN_REFRESH_DUMMY = "ACCEPTANCE-DUMMY-SIGN-IN-REFRESH-not-a-secret";
/** Its expiry, 2100-01-01: far past any renewal window, so it is never renewed (no request to any provider). */
export const KEYS_SIGN_IN_EXPIRES_AT = Date.UTC(2100, 0, 1);

/** The Codex slot's material as the engine reads it (`auth/credential-material.ts`'s `OauthMaterial`). */
export function dummySignInMaterial(): { kind: "oauth"; accessToken: string; refreshToken: string; expiresAt: number } {
  return { kind: "oauth", accessToken: KEYS_SIGN_IN_ACCESS_DUMMY, refreshToken: KEYS_SIGN_IN_REFRESH_DUMMY, expiresAt: KEYS_SIGN_IN_EXPIRES_AT };
}

if (import.meta.main) {
  // This guard only checks that the run's variables are there: MOSS_HOME and MOSS_KEYCHAIN_SERVICE are set (not empty), and on a
  // Mac MOSS_TEST_KEYCHAIN too. It does not look at what they hold. The isolation itself is the engine's own: MOSS_KEYCHAIN_SERVICE
  // and MOSS_TEST_KEYCHAIN put this process "under a test" (`underTest()`, auth/test-isolation.ts), and `osSecretsBackend`
  // (auth/secret-store.ts) then takes only an isolated store: on a Mac the pinned test keychain file (and it throws without
  // one), on Linux the private Secret Service, on Windows a throwaway test service, or, as the engine itself, the secrets file of the
  // run's own home (MOSS_TEST_SECRETS_FILE_IN); never the person's own store.
  const home = process.env.MOSS_HOME ?? "";
  const service = process.env.MOSS_KEYCHAIN_SERVICE ?? "";
  if (home === "" || service === "" || (process.platform === "darwin" && (process.env.MOSS_TEST_KEYCHAIN ?? "") === "")) {
    console.error("keys-sync-plant: MOSS_HOME, MOSS_KEYCHAIN_SERVICE (and, on a Mac, MOSS_TEST_KEYCHAIN) are not all set: this script is run by the acceptance run, with its environment");
    process.exit(2);
  }
  const { daemonSecretStore } = await import("../../packages/core/src/auth/secret-store");
  const { CREDENTIAL_MATERIAL_NAMES, writeCredentialMaterial } = await import("../../packages/core/src/auth/credential-material");
  const { keychainService, resolveMossProfile } = await import("../../packages/core/src/profile");
  const store = daemonSecretStore({ home, service: keychainService(resolveMossProfile(), home) });
  const name = CREDENTIAL_MATERIAL_NAMES.codexOauth;
  await writeCredentialMaterial(store, name, dummySignInMaterial());
  const back = await store.get(name);
  if (back !== JSON.stringify(dummySignInMaterial())) {
    console.error("keys-sync-plant: the sign-in does not read back as written");
    process.exit(1);
  }
  console.log("planted");
}
