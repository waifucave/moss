import { CredentialResolutionError } from "@waifucave/clover-provider-runtime";
import type { CredentialMaterial as RuntimeCredentialMaterial, CredentialRef, CredentialStore } from "@waifucave/clover-provider-runtime";
import type { SecretStore } from "../auth/secret-store";
import { clearCredentialMaterial, readCredentialMaterial, writeCredentialMaterial, type CredentialMaterial as MossCredentialMaterial } from "../auth/credential-material";

const STORE_NAME = "moss keychain credential store";

/** `@waifucave/clover-provider-runtime`'s `CredentialMaterial` union is a SUPERSET of MOSS's own
 *  (it adds `aws`/`gcp-service-account`/`gcp-access-token`, kinds MOSS never writes for these two
 *  providers) — narrow to the arms `auth/credential-material.ts`'s `writeCredentialMaterial`
 *  actually accepts, or refuse typed rather than silently dropping a field the write would need. */
function toMossMaterial(material: RuntimeCredentialMaterial): MossCredentialMaterial {
  switch (material.kind) {
    case "api-key":
      return { kind: "api-key", key: material.key };
    case "bearer": {
      // Winter Phase 10a (P10a-4): `expiresAt` is optional/additive on MOSS's OWN `BearerMaterial`
      // (auth/credential-material.ts) already, but the pinned `@waifucave/clover-provider-runtime`
      // (0.0.5) has not published its matching bearer field yet (the controller's own carry, tied
      // to the SDK's v0.0.6) — read it defensively off the runtime value rather than the (currently
      // narrower) declared type, so this line needs no further edit the day the package catches up.
      const expiresAt = (material as { expiresAt?: number }).expiresAt;
      return { kind: "bearer", token: material.token, ...(expiresAt !== undefined ? { expiresAt } : {}) };
    }
    case "oauth":
      return {
        kind: "oauth",
        accessToken: material.accessToken,
        ...(material.refreshToken !== undefined ? { refreshToken: material.refreshToken } : {}),
        ...(material.expiresAt !== undefined ? { expiresAt: material.expiresAt } : {}),
        ...(material.accountId !== undefined ? { accountId: material.accountId } : {}),
        ...(material.idToken !== undefined ? { idToken: material.idToken } : {}),
      };
    default:
      throw new CredentialResolutionError(
        "unsupported",
        `${STORE_NAME}: cannot store a "${material.kind}" credential — MOSS's material records support api-key/oauth/bearer only`,
      );
  }
}

/**
 * A `@waifucave/clover-provider-runtime` `CredentialStore` over MOSS's OWN Keychain-backed
 * `SecretStore`, delegating every read/write to `auth/credential-material.ts` — the SAME
 * parser/writer the post-8b hotfix defined for the spawned MOSS child (lane-5 brief, P8c-10's
 * seam). A `{kind:"keychain",account}` ref's `account` IS the material record name
 * (`CREDENTIAL_MATERIAL_NAMES.openai` = `"openai:default"`, or `codexCredentialRef("default").account`
 * = `"codex-oauth:default"`), so the daemon's own internal model calls (compactor/titler/
 * bash-reviewer/status) and the spawned MOSS child read — and, on a codex 401 refresh, WRITE BACK
 * — exactly the same token set. One parser, one writer, one record per provider.
 *
 * Only `{kind:"keychain"}` refs are handled (plus `{kind:"none"}`, which every store answers
 * identically) — the daemon never configures an `env`/`file`/`inline`/`aws-default-chain` ref for
 * either of these two providers, so anything else refuses typed rather than silently resolving to
 * nothing (mirrors the package's own `file`/`env` stores' `unsupported` arm).
 */
/** Where a sign-in's renewal goes (the sign-in sync's `SignInRouter`): the one computer that renews it, asked over the
 *  link when that isn't this one (lead L12; spec §8.5 "Credentials"). */
export interface RoutedRenewal {
  /** Whether this slot is a synced sign-in. */
  handles(account: string): boolean;
  /** Resolves when newer material may be stored (read it again); throws when none can come now. */
  renewAccount(account: string): Promise<void>;
}

/**
 * With `renewal`, the store has `refresh` (`CredentialStore.refresh`, WS-25 §7's seam): the agent runtime's
 * `refreshOauthMaterial` then posts no refresh-token grant itself, it asks this, which renews through the computer that
 * renews the sign-in and reads the slot again. A slot that isn't a synced sign-in answers what is stored, as `get` does.
 */
export function credentialStoreOverSecretStore(secrets: SecretStore, renewal?: RoutedRenewal): CredentialStore {
  return {
    ...(renewal === undefined ? {} : {
      async refresh(ref: Extract<CredentialRef, { kind: "keychain" }>): Promise<RuntimeCredentialMaterial> {
        if (renewal.handles(ref.account)) await renewal.renewAccount(ref.account);
        const material = await readCredentialMaterial(secrets, ref.account);
        if (material === null) throw new CredentialResolutionError("io", `${STORE_NAME}: no credential is stored for ${ref.account}`);
        return material;
      },
    }),
    async get(ref: CredentialRef): Promise<RuntimeCredentialMaterial | null> {
      if (ref.kind === "none") return null;
      if (ref.kind !== "keychain") {
        throw new CredentialResolutionError("unsupported", `${STORE_NAME}: cannot resolve a "${ref.kind}" credential reference`);
      }
      return await readCredentialMaterial(secrets, ref.account);
    },
    async set(ref: Extract<CredentialRef, { kind: "keychain" }>, material: RuntimeCredentialMaterial): Promise<void> {
      await writeCredentialMaterial(secrets, ref.account, toMossMaterial(material));
    },
    async delete(ref: Extract<CredentialRef, { kind: "keychain" }>): Promise<void> {
      await clearCredentialMaterial(secrets, ref.account);
    },
  };
}
