// The providers reached with the person's MOSS account instead of a key (a bundled model plugin whose sign-in is the core flow `moss-account`): there is
// nothing to store, so having one takes two things. The account is signed in here, and the person turned the provider on, beside the sentence that says where
// their messages go. Being signed in alone turns nothing on, and until it is on the plugin's requests get no account token (`plugin-api.ts`).
//
// A leaf (`installModelPlugins` says which providers those are): the settings and the internal jobs read it with no import cycle.
import type { PluginRecord } from "../contracts/plugin-registry";
import type { SecretStore } from "../contracts/secret-store";

export const ACCOUNT_FLOW = "moss-account";
/** The name of the plugin's own item that says it is on. */
export const ACCOUNT_USE = "account-use";

interface FlowEntry { method: string; flow?: string }
export const isAccountFlow = (a: FlowEntry): boolean => a.method === "core" && a.flow === ACCOUNT_FLOW;

/** Whether a plugin's models are reached with the person's account. */
export function usesAccount(record: Pick<PluginRecord, "manifest"> | undefined): boolean {
  const models = (record?.manifest as { contributes?: { models?: { auth?: FlowEntry[] }[] } } | undefined)?.contributes?.models ?? [];
  return models.some((m) => (m.auth ?? []).some(isAccountFlow));
}

const none: ReadonlySet<string> = new Set();
let source: (() => ReadonlySet<string>) | undefined;
export function setAccountProvidersSource(fn: typeof source): void { source = fn; }
/** The providers among the installed model plugins'. */
export const accountProviders = (): ReadonlySet<string> => source?.() ?? none;

/** Whether the person turned such a plugin's provider on here. */
export async function accountUseOn(secrets: Pick<SecretStore, "get">, pluginId: string): Promise<boolean> {
  return (await secrets.get({ owner: { kind: "plugin", pluginId }, name: ACCOUNT_USE }).catch(() => null)) !== null;
}
