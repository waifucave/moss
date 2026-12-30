// Which writes to the stores close a provider's open connections: another key, none, another account; never a sign-in's own renewal.
import { expect, test } from "bun:test";
import { writeCredentialMaterial } from "../../../src/auth/credential-material";
import type { SecretChange } from "../../../src/contracts/secret-store";
import { watchReplacedKeys } from "../../../src/runtime-sdk/model-plugins/key-replaced";
import { notifyingSecretStore } from "../../../src/sync/keys";

function world() {
  const items = new Map<string, string>();
  const named = notifyingSecretStore({ get: async (n) => items.get(n) ?? null, set: async (n, v) => void items.set(n, v), delete: async (n) => items.delete(n) });
  let tell: (c: SecretChange) => void = () => {};
  const plugins: string[] = [], sessions: string[] = [], lines: string[] = [];
  const keys = watchReplacedKeys({
    named, plugins: { watch: (fn) => { tell = fn; return () => { tell = () => {}; }; } },
    renewed: (_plugin, name) => name === "signin",
    host: () => ({ keyReplaced: (id) => { plugins.push(id); return { closed: 1, after: 0 }; } }),
    sessions: { keyReplaced: (p) => void sessions.push(p) },
    pluginOf: (p) => `moss/model-${p}`, log: (l) => lines.push(l),
  });
  const told = async (): Promise<string[]> => { await Bun.sleep(20); return sessions.splice(0); };
  const plugin = (name: string, deleted = false) => tell({ meta: { ref: { owner: { kind: "plugin", pluginId: "acme/models" }, name }, generation: 1, updatedAt: 0, synced: true }, deleted });
  return { items, named, keys, told, plugin, plugins, lines };
}

test("an API key replaced or removed closes its provider's connections, wherever it was changed; the same key written again doesn't", async () => {
  const w = world();
  const put = (key: string) => writeCredentialMaterial(w.named, "openai:default", { kind: "api-key", key });
  // There before the engine began, and read by nobody yet: no connection is open with it.
  await put("sk-none-0123456789");
  expect(await w.told()).toEqual([]);
  await w.named.get("openai:default");
  await put("sk-one-0123456789");
  expect(await w.told()).toEqual(["openai"]);
  await put("sk-one-0123456789");
  expect(await w.told()).toEqual([]);
  await put("sk-two-0123456789");
  expect(await w.told()).toEqual(["openai"]);
  await w.named.delete("openai:default");
  expect(await w.told()).toEqual(["openai"]);
  expect(w.lines.join()).not.toContain("sk-");
  w.keys.stop();
  await put("sk-three-0123456789");
  expect(await w.told()).toEqual([]);
});

test("a sign-in: its renewal leaves the connections, another account or signing out closes them, and signing in again is told by its door", async () => {
  const w = world();
  const put = (accessToken: string, accountId: string) => writeCredentialMaterial(w.named, "codex-oauth:default", { kind: "oauth", accessToken, refreshToken: "r", expiresAt: 1, accountId });
  // The first renewal after a start, of a sign-in a session read, and the next.
  w.items.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: "one", refreshToken: "r", expiresAt: 1, accountId: "me" }));
  await w.named.get("codex-oauth:default");
  await put("two", "me");
  await put("two and a half", "me");
  expect(await w.told()).toEqual([]);
  expect(w.lines).toEqual([]);
  await put("three", "other");
  expect(await w.told()).toEqual(["codex-oauth"]);
  await w.named.delete("codex-oauth:default");
  expect(await w.told()).toEqual(["codex-oauth"]);
  w.keys.replaced("codex-oauth");
  expect(await w.told()).toEqual(["codex-oauth"]);
  expect(w.plugins.at(-1)).toBe("moss/model-codex-oauth");
});

test("another plugin's own key: replaced or removed, its connections close; its sign-in renewed, they stay", async () => {
  const w = world();
  w.plugin("signin");
  expect(w.plugins).toEqual([]);
  w.plugin("KEY");
  w.plugin("signin", true);
  expect(w.plugins).toEqual(["acme/models", "acme/models"]);
});

test("the first change after a start, made on another computer: what a session read before it is what it is held against", async () => {
  const w = world();
  w.items.set("openai:default", JSON.stringify({ kind: "api-key", key: "sk-one-0123456789" }));
  await w.named.get("openai:default");
  await writeCredentialMaterial(w.named, "openai:default", { kind: "api-key", key: "sk-two-0123456789" });
  expect(await w.told()).toEqual(["openai"]);
});
