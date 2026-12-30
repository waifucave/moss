// A model's connection is opened with a key and keeps it until it closes (`plugin-host/socket-daemon.ts`, `turn-way-thread.ts`). When the
// person replaces or removes the key, or signs out, the connections of that provider go: the idle ones at once, a busy one after its answer.
//
// Two ways to hear of it. The doors a key is typed or a sign-in made at tell `replaced` themselves. A key that came from another of the
// person's computers, or that any other part of the engine wrote, is seen in the store: each write is told by name, and what the item now
// holds says whether it is another key than the engine found when it first read the item. (With one it never read no connection is open.) A
// sign-in's own renewal is not: the same account's next token leaves the connections alone.
import { createHash } from "node:crypto";
import { readCredentialMaterial } from "../../auth/credential-material";
import type { Unsubscribe } from "../../contracts/common";
import type { SecretStore as ContractSecretStore } from "../../contracts/secret-store";
import type { NotifyingSecretStore } from "../../sync/keys";
import { credentialInventory } from "../keychain";
import { modelPluginId } from "./bundled";
import { installedModelPlugins } from "./index";

export interface ReplacedKeysOptions {
  /** The providers' slots. */
  named: Pick<NotifyingSecretStore, "get" | "onChange" | "onRead">;
  /** Other plugins' own secrets. */
  plugins: Pick<ContractSecretStore, "watch">;
  /** Whether a plugin's secret is a sign-in the engine renews: its writes are renewals, and its door tells the rest. */
  renewed(pluginId: string, name: string): boolean;
  /** The plugin host's connections, and the sessions' own. */
  host(): { keyReplaced?(pluginId: string): { closed: number; after: number } } | undefined;
  sessions: { keyReplaced(provider: string): void };
  /** The plugin that serves a provider (the installed model plugins by default). */
  pluginOf?(provider: string): string;
  log(line: string): void;
}

export interface ReplacedKeys {
  /** The person replaced or removed this provider's key, or signed in or out. */
  replaced(provider: string): void;
  stop(): void;
}

/** Whose key an item holds: another text for another key or account, the same one for a renewed token. The key itself isn't kept. */
async function holderOf(store: Pick<NotifyingSecretStore, "get">, name: string): Promise<string> {
  const m = await readCredentialMaterial(store as never, name);
  if (m === null) return "none";
  if (m.kind === "api-key") return createHash("sha256").update(m.key).digest("hex");
  return m.kind === "oauth" ? `oauth:${m.accountId ?? ""}` : m.kind;
}

export function watchReplacedKeys(o: ReplacedKeysOptions): ReplacedKeys {
  const held = new Map<string, string>();
  const pluginOf = o.pluginOf ?? ((provider: string) => installedModelPlugins()?.snapshot?.set.byProvider.get(provider)?.input.pluginId ?? modelPluginId(provider));
  const close = (pluginId: string): void => {
    const n = o.host()?.keyReplaced?.(pluginId);
    if (n !== undefined && n.closed + n.after > 0) o.log(`[models] ${pluginId}: its key changed: ${n.closed} open connection(s) closed, ${n.after} to close after the answer under way`);
  };
  const replaced = (provider: string): void => {
    close(pluginOf(provider));
    o.sessions.keyReplaced(provider);
  };
  const looks = new Map<string, Promise<void>>();
  /** One after another for each item, so that what was read before a write is known before the write is looked at. */
  const after = (name: string, then: () => Promise<void>): void => {
    const next = (looks.get(name) ?? Promise.resolve()).then(then).catch(() => undefined).finally(() => { if (looks.get(name) === next) looks.delete(name); });
    looks.set(name, next);
  };
  const providerOf = (name: string): string | undefined => credentialInventory().find((s) => s.secretName === name)?.provider;
  const look = async (name: string, provider: string): Promise<void> => {
    // One that can't be read now is another as far as anyone can tell.
    const now = await holderOf(o.named, name).catch(() => undefined);
    const before = held.get(name);
    if (now === undefined) held.delete(name);
    else held.set(name, now);
    if (before !== undefined && now !== before) replaced(provider);
  };
  const offs: Unsubscribe[] = [
    o.named.onChange((name) => {
      const provider = providerOf(name);
      if (provider !== undefined) after(name, () => look(name, provider));
    }),
    o.named.onRead((name, value) => {
      if (held.has(name) || providerOf(name) === undefined) return;
      after(name, async () => { if (!held.has(name)) held.set(name, await holderOf({ get: async () => value }, name)); });
    }),
    o.plugins.watch((c) => {
      if ("status" in c || c.meta.ref.owner.kind !== "plugin") return;
      const { pluginId } = c.meta.ref.owner;
      if (c.deleted || !o.renewed(pluginId, c.meta.ref.name)) close(pluginId);
    }),
  ];
  return { replaced, stop: () => { for (const off of offs.splice(0)) off(); } };
}
