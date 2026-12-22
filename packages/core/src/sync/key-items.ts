// What of the person's secrets is copied to his other computers (lead L12's key sync; spec §8.5 "Credentials"): ONE
// allow list, read by the keys stream (keys.ts), the sign-in stream (lane KS2's) and a revocation's rotation list.
//
// * `key`, the keys stream's: the provider API-key slots (`credentialInventory()`'s rows holding `api-key` material),
//   the tool keys (`exa-api-key`, `web-search-api-key`), and a plugin's own secrets that are not an oauth-pkce sign-in's
//   access token (`isPluginSignIn`, the renewal's `handles`; without it no plugin item counts as a key).
// * `sign-in`, the sign-in stream's and never the keys stream's: `codex-oauth:default`, the MCP sign-ins and their
//   client registrations (`mcp-oauth:*`, `mcp-oauth-client:*`, `mcp-oauth-client-secret:*`), a plugin's oauth-pkce
//   access token.
// * Everything else never leaves the computer: every device item (the device key, link, pair, group and box keys, the
//   memory content keys, the account session, the file-id key, a plugin sign-in's renewal material), `anthropic:console`
//   (each computer's own `ant` renews it), the app, pairing, admin, harness and remote tokens, the bridge's per-session
//   tokens, the plugin registry's key and counters, and any name not named above.
//
// Never a value here: names, kinds and display names only.
import { isAnyPluginId } from "@waifucave/moss-protocol";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import type { SecretStore as NamedSecretStore } from "../auth/secret-store";
import { SECRET_NAME_RE, type SecretStore } from "../contracts/secret-store";
import { EXA_API_KEY_SECRET } from "../agent/exa-key";
import { WEB_SEARCH_API_KEY_SECRET } from "../agent/tools/web";
import { ANTHROPIC_CONSOLE_CREDENTIAL_SECRET_NAME, credentialInventory } from "../runtime-sdk/keychain";
import type { KeyItemId } from "./key-origin";

export type KeyItemKind = "key" | "sign-in";

/** The Codex sign-in's slot in the named store. */
export const CODEX_SIGN_IN_NAME = "codex-oauth:default";
/** The xAI sign-in's slot (the bundled xAI plugin's device sign-in lands there). */
export const XAI_SIGN_IN_NAME = "xai-oauth:default";
/** The OAuth slots in the named store that are sign-ins. Never `anthropic:console` (each computer's own `ant` renews it). */
export const NAMED_SIGN_IN_NAMES: readonly string[] = [CODEX_SIGN_IN_NAME, XAI_SIGN_IN_NAME];
/** The tool keys in the named store. */
export const TOOL_KEY_NAMES: readonly string[] = [EXA_API_KEY_SECRET, WEB_SEARCH_API_KEY_SECRET];
/** The MCP sign-ins' prefixes in the named store (`mcp-oauth-client:` and `mcp-oauth-client-secret:` included). */
export const MCP_SIGN_IN_PREFIXES: readonly string[] = ["mcp-oauth:", "mcp-oauth-client:", "mcp-oauth-client-secret:"];

export interface KeyItemDeps {
  /** Whether a plugin's secret is one of its oauth-pkce sign-ins (`OAuthRenewal.handles`). Unknown: every plugin item
   *  counts as a sign-in, so none goes with the keys. */
  isPluginSignIn?(pluginId: string, name: string): boolean;
}

let providerKeys: Map<string, string> | undefined;

/** The provider API-key slots by secret name, with the provider's display name. */
function providerKeySlots(): Map<string, string> {
  if (providerKeys) return providerKeys;
  const names = new Map<string, string>();
  const catalog = new Map(loadCatalog().providers.map((p) => [p.id, p.displayName] as const));
  for (const slot of credentialInventory()) {
    if (slot.secretName === CODEX_SIGN_IN_NAME || slot.secretName === ANTHROPIC_CONSOLE_CREDENTIAL_SECRET_NAME) continue;
    names.set(slot.secretName, catalog.get(slot.provider) ?? slot.provider);
  }
  providerKeys = names;
  return names;
}

/** Whether a name in the named store is a provider's API-key slot (whose value must be `api-key` material to sync). */
export function isProviderKeySlot(name: string): boolean {
  return providerKeySlots().has(name);
}

/** An MCP sign-in or its client registration, in the named store. */
export function isMcpSignInName(name: string): boolean {
  return MCP_SIGN_IN_PREFIXES.some((p) => name.startsWith(p) && name.length > p.length);
}

/** Whether an item is a sign-in (lane KS2's stream): the Codex or xAI sign-in, an MCP sign-in, or a plugin's oauth-pkce token
 *  (with no `isPluginSignIn` every plugin item counts as one). */
export function isSignInItem(item: KeyItemId, deps: KeyItemDeps = {}): boolean {
  return keyItemKind(item, deps) === "sign-in";
}

/** THE allow list: `key` (the keys stream's), `sign-in` (the sign-in stream's), or undefined (never synced). */
export function isConversationKey(name: string): boolean {
  return /^chat-secret:[A-Za-z0-9._-]{1,96}$/.test(name);
}

export function keyItemKind(item: KeyItemId, deps: KeyItemDeps = {}): KeyItemKind | undefined {
  if (!SECRET_NAME_RE.test(item.name)) return undefined;
  if (item.store === "named") {
    if (item.name === ANTHROPIC_CONSOLE_CREDENTIAL_SECRET_NAME) return undefined;
    if (NAMED_SIGN_IN_NAMES.includes(item.name) || isMcpSignInName(item.name)) return "sign-in";
    if (isConversationKey(item.name) || isProviderKeySlot(item.name) || TOOL_KEY_NAMES.includes(item.name)) return "key";
    return undefined;
  }
  if (!isAnyPluginId(item.pluginId)) return undefined;
  if (deps.isPluginSignIn === undefined) return "sign-in";
  return deps.isPluginSignIn(item.pluginId, item.name) ? "sign-in" : "key";
}

/** The named store's key names the keys stream looks for (the store can't list): provider slots and tool keys. */
export function namedKeyNames(): string[] {
  return [...providerKeySlots().keys(), ...TOOL_KEY_NAMES];
}

/** Whether a provider slot's stored text is `api-key` material (`{"kind":"api-key","key":"…"}`). */
export function isApiKeyMaterial(text: string): boolean {
  try {
    const v = JSON.parse(text) as { kind?: unknown; key?: unknown };
    return v !== null && typeof v === "object" && v.kind === "api-key" && typeof v.key === "string" && v.key.length > 0;
  } catch {
    return false;
  }
}

/** `isPluginSignIn` over the plugin registry: a secret of a plugin the registry doesn't know, or whose manifest isn't
 *  loaded, counts as a sign-in (never synced as a key), since only its manifest can say it isn't one. */
export function pluginSignInsOf(registry: { get(pluginId: string): { manifest?: unknown } | undefined }, handles: (pluginId: string, name: string) => boolean): (pluginId: string, name: string) => boolean {
  return (pluginId, name) => {
    const r = registry.get(pluginId);
    if (r === undefined || r.manifest === undefined) return true;
    return handles(pluginId, name);
  };
}

/** A synced item's record id in its stream: `named:<name>` or `plugin:<pluginId>:<name>`. */
export function keyRecordId(item: KeyItemId): string {
  return item.store === "named" ? `named:${item.name}` : `plugin:${item.pluginId}:${item.name}`;
}

/** The sign-in stream's record an item belongs to: one record per sign-in, so an MCP server's client registration and
 *  client secret are its token's record (`named:mcp-oauth:<id>`). Undefined for an item that isn't a sign-in. */
export function signInRecordIdOf(item: KeyItemId, deps: KeyItemDeps = {}): string | undefined {
  if (keyItemKind(item, deps) !== "sign-in") return undefined;
  if (item.store === "named") {
    for (const p of MCP_SIGN_IN_PREFIXES) if (p !== "mcp-oauth:" && item.name.startsWith(p)) return `named:mcp-oauth:${item.name.slice(p.length)}`;
  }
  return keyRecordId(item);
}

/** The item a record id names, or undefined when it names none. */
export function keyItemOf(id: string): KeyItemId | undefined {
  if (id.startsWith("named:")) {
    const name = id.slice(6);
    return SECRET_NAME_RE.test(name) ? { store: "named", name } : undefined;
  }
  if (id.startsWith("plugin:")) {
    const rest = id.slice(7);
    const at = rest.indexOf(":");
    if (at <= 0) return undefined;
    const pluginId = rest.slice(0, at);
    const name = rest.slice(at + 1);
    return isAnyPluginId(pluginId) && SECRET_NAME_RE.test(name) ? { store: "plugin", pluginId, name } : undefined;
  }
  return undefined;
}

/** What the person reads for an item: never a value. */
export function keyItemDisplayName(item: KeyItemId, pluginName?: (pluginId: string) => string | undefined): string {
  if (item.store === "plugin") return `${pluginName?.(item.pluginId) ?? item.pluginId} ${item.name}`;
  if (item.name === EXA_API_KEY_SECRET) return "Exa API key";
  if (item.name === WEB_SEARCH_API_KEY_SECRET) return "web search API key";
  if (item.name === CODEX_SIGN_IN_NAME) return "Codex sign-in";
  if (isMcpSignInName(item.name)) return `MCP sign-in ${item.name.slice(item.name.indexOf(":") + 1)}`;
  const provider = providerKeySlots().get(item.name);
  return provider !== undefined ? `${provider} API key` : item.name;
}

/** The item a rotation list's `{ owner, name }` names (`core` is the named store, `plugin:<id>` a plugin's own secret). */
export function rotationItemOf(r: { owner: string; name: string }): KeyItemId | undefined {
  if (!SECRET_NAME_RE.test(r.name)) return undefined;
  if (r.owner === "core") return { store: "named", name: r.name };
  if (!r.owner.startsWith("plugin:")) return undefined;
  const pluginId = r.owner.slice(7);
  return isAnyPluginId(pluginId) ? { store: "plugin", pluginId, name: r.name } : undefined;
}

/** What names a synced item in a sentence for the person. */
export interface HeldNameDeps extends KeyItemDeps {
  /** A plugin's display name. */
  pluginName?(pluginId: string): string | undefined;
  /** The configured name of the MCP server a sign-in account (`mcp-oauth:<id>`) belongs to. */
  mcpName?(account: string): string | undefined;
}

/** The longest a sign-in's name is allowed to be in a sentence (a server's or plugin's name comes from outside). Key names are
 *  printed whole, as they always were: the sentence's own fit (`sentenceWithNames`) covers their length. */
const NAME_MAX = 40;
const short = (s: string): string => {
  const chars = [...s.replace(/\s+/g, " ").trim()];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join("").trimEnd()}…` : chars.join("");
};

/** The names of the keys and sign-ins in `items`, each once, for a sentence: display names only, never a value, never an
 *  account or device id. Keys read as `keyItemDisplayName` gives them; a sign-in reads "Codex sign-in", "xAI sign-in",
 *  "<plugin> sign-in", "<server> MCP sign-in", and the MCP sign-ins whose server isn't known here are counted in plain words
 *  ("an MCP sign-in", "2 MCP sign-ins"). One MCP sign-in is one name however many of its items are listed. */
export function heldNames(items: readonly KeyItemId[], deps: HeldNameDeps = {}): { names: string[]; keys: number; signIns: number } {
  const keys = new Set<string>();
  const named = new Set<string>();
  const plugins = new Set<string>();
  const mcpKnown = new Set<string>();
  const mcpUnknown = new Set<string>();
  const kindDeps: KeyItemDeps = deps.isPluginSignIn ? { isPluginSignIn: (p, n) => deps.isPluginSignIn!(p, n) } : {};
  for (const item of items) {
    const kind = keyItemKind(item, kindDeps);
    if (kind === "key") {
      keys.add(keyItemDisplayName(item, deps.pluginName));
    } else if (kind === "sign-in") {
      if (item.store === "plugin") {
        plugins.add(`${short(deps.pluginName?.(item.pluginId) ?? item.pluginId)} sign-in`);
      } else if (item.name === CODEX_SIGN_IN_NAME) {
        named.add("Codex sign-in");
      } else if (item.name === XAI_SIGN_IN_NAME) {
        named.add("xAI sign-in");
      } else if (isMcpSignInName(item.name)) {
        const account = `mcp-oauth:${item.name.slice(item.name.indexOf(":") + 1)}`;
        const server = deps.mcpName?.(account);
        if (server !== undefined && server.trim() !== "") mcpKnown.add(`${short(server)} MCP sign-in`);
        else mcpUnknown.add(account);
      }
    }
  }
  const unknown = mcpUnknown.size;
  const signIns = [...named, ...plugins, ...mcpKnown, ...(unknown === 0 ? [] : [unknown === 1 ? "an MCP sign-in" : `${unknown} MCP sign-ins`])];
  return { names: [...keys, ...signIns], keys: keys.size, signIns: named.size + plugins.size + mcpKnown.size + unknown };
}

/** `head`, the names (as many as fit, the rest as "and N more") and `tail`, within `max` characters (counted as the
 *  notice store counts them): the last words are never the part that is cut. */
export function sentenceWithNames(head: string, names: readonly string[], tail: string, max = 400): string {
  const count = (s: string): number => [...s].length;
  const build = (shown: number): string => {
    const more = names.length - shown;
    const list = more === 0 ? names.join(", ") : shown === 0 ? `${more} in all` : `${names.slice(0, shown).join(", ")}, and ${more} more`;
    return `${head}${list}${tail}`;
  };
  for (let shown = names.length; shown > 0; shown--) {
    const s = build(shown);
    if (count(s) <= max) return s;
  }
  return build(0);
}

/** A revocation's rotation list (§8.1): every synced item this computer holds, keys and sign-ins, by owner and name
 *  only. `moreNamed`: named sign-ins the named store can't list (the MCP sign-ins the sign-in stream knows). */
export async function rotationItems(o: {
  named?: Pick<NamedSecretStore, "get">;
  contract?: Pick<SecretStore, "list">;
  moreNamed?: () => string[] | Promise<string[]>;
  /** The items the sync streams hold, by name (no store read): so a store that can't be read now still leaves them
   *  on the list. */
  held?: () => KeyItemId[];
}): Promise<{ owner: string; name: string }[]> {
  const out: { owner: string; name: string }[] = [];
  const seen = new Set<string>();
  const add = (owner: string, name: string) => {
    const k = `${owner}\u0000${name}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ owner, name });
  };
  for (const item of (() => { try { return o.held?.() ?? []; } catch { return []; } })()) {
    if (keyItemKind(item) === undefined) continue;
    if (item.store === "named") add("core", item.name);
    else add(`plugin:${item.pluginId}`, item.name);
  }
  if (o.named) {
    const more = await Promise.resolve().then(() => o.moreNamed?.() ?? []).catch((): string[] => []);
    const names = new Set([...namedKeyNames(), ...NAMED_SIGN_IN_NAMES, ...more]);
    for (const name of names) {
      if (keyItemKind({ store: "named", name }) === undefined) continue;
      const v = await o.named.get(name).catch(() => null);
      // A provider slot holding something other than an API key isn't a synced key there.
      if (v && (!isProviderKeySlot(name) || isApiKeyMaterial(v))) add("core", name);
    }
  }
  if (o.contract) {
    const metas = await o.contract.list().catch(() => []);
    for (const m of metas) {
      if (m.ref.owner.kind !== "plugin" || !m.synced) continue;
      if (keyItemKind({ store: "plugin", pluginId: m.ref.owner.pluginId, name: m.ref.name }) === undefined) continue;
      add(`plugin:${m.ref.owner.pluginId}`, m.ref.name);
    }
  }
  return out;
}
