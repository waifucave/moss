import { expect, test } from "bun:test";
import { runAuth, runAuthCommand, runModel, readStatus } from "../src/settings-cli";
import { createPluginAuth, pluginAuthMethods } from "../../core/src/runtime-sdk/plugin-auth";
import { MemorySecretStore } from "../../core/src/contracts/fakes/secret-store";
import type { PluginRecord } from "../../core/src/contracts/plugin-registry";
import { modelPluginSlotFor } from "../../core/src/runtime-sdk/model-plugins/keychain-tokens";
import { SetupService, setupMethods } from "../../core/src/setup-state";

const caller = { kind: "user", client: "cli" } as const;
const never = async (): Promise<never> => { throw new Error("unexpected input"); };

test("a provider key goes to the Settings slot and disappears on logout", async () => {
  const values = new Map<string, string>();
  const plugin = { id: "moss/model-groq", source: "bundled", manifest: {
    contributes: { models: [{ provider: "groq", auth: [{ method: "api-key", secret: "api-key" }] }] },
  } } as unknown as PluginRecord;
  const methods = pluginAuthMethods(createPluginAuth({
    registry: { get: id => id === plugin.id ? plugin : undefined },
    secrets: {
      get: async name => values.get(name) ?? null,
      set: async (name, value) => { values.set(name, value); },
      delete: async name => values.delete(name),
    },
    pluginSecrets: new MemorySecretStore(),
  }));
  const call = (method: string, params: unknown) => methods[method]!(params, { caller });
  const result = await runAuth(["credentials", "set", "groq"], call, async () => "fixture-value\n");
  expect(result).toBe("moss/model-groq signed-in");
  expect(values.has(modelPluginSlotFor("groq").account)).toBe(true);
  expect(await runAuth(["credentials", "list", "groq"], call, never)).toBe("moss/model-groq  0  api-key  signed-in");
  expect(await runAuth(["logout", "groq"], call, never)).toBe("moss/model-groq signed out");
  expect(values.size).toBe(0);
});

test("a key that is a JSON file is read from the file and kept on one line; pasted by its first line it says how", async () => {
  const sent: unknown[] = [];
  const call = async (method: string, params: unknown) => {
    if (method === "plugin.auth.list") return { auth: [{ index: 0, method: "api-key", state: "signed-out" }, { index: 1, method: "custom", secret: "savedKey", name: "The key saved for Google Vertex AI", state: "signed-out" }] };
    sent.push(params);
    return { state: "signed-in" };
  };
  expect(await runAuth(["credentials", "list", "vertex-anthropic"], call, never)).toBe("moss/model-vertex-anthropic  0  api-key  signed-out\nmoss/model-vertex-anthropic  1  custom  signed-out  The key saved for Google Vertex AI");
  await expect(runAuth(["login", "vertex-anthropic", "0"], call, async () => "{")).rejects.toThrow("moss login vertex-anthropic 0 < key.json");
  await runAuth(["login", "vertex-anthropic", "0"], call, async () => '{\n  "type": "service_account"\n}\n');
  await runAuth(["login", "vertex-anthropic", "1"], call, never);
  expect(sent).toEqual([{ id: "moss/model-vertex-anthropic", index: 0, key: '{"type":"service_account"}' }, { id: "moss/model-vertex-anthropic", index: 1 }]);
});

test("login refuses extra arguments and does not echo a rejected key", async () => {
  await expect(runAuth(["login", "groq", "extra"], never, never)).rejects.toThrow("usage");
  const call = async (method: string) => {
    if (method === "plugin.auth.list") return { auth: [{ index: 0, method: "api-key", state: "signed-out" }] };
    throw new Error("fixture-value");
  };
  await expect(runAuth(["login", "groq"], call, async () => "fixture-value")).rejects.toThrow(/^MOSS could not save the key\. Check the key and your sign-in permissions\.$/);
});

test("browser sign-in returns the link without reading a key or claiming success", async () => {
  const output = await runAuth(["login"], async (method, params) => {
    if (method === "plugin.auth.list") return { auth: [{ index: 0, method: "oauth-pkce", state: "signed-out" }] };
    expect(method).toBe("plugin.auth.signIn");
    expect(params).toEqual({ id: "moss/model-codex-oauth", index: 0 });
    return { state: "refreshing", authorizeUrl: "https://example.org/login" };
  }, never);
  expect(output).toContain("https://example.org/login");
  expect(output).not.toContain("signed-in");
});

test("the setup service checks a model before writing it and status reads the same default", async () => {
  let model: string | undefined;
  const methods = setupMethods(new SetupService({
    readPresent: async () => ({ present: new Set(["groq"]), complete: true }),
    storedModel: () => model, storedEffort: () => undefined, recommend: () => undefined,
    effortFor: () => undefined, writeModel: m => { model = m; }, clearModel: () => { model = undefined; },
    dismissed: () => false, writeDismissed() {}, offered: m => m === "groq/one" || m === "other/one", emit() {}, log() {},
  }));
  const call = async (method: string, params: unknown) => {
    if (method === "host.status") return { state: "running", since: 1, crashes: 0 };
    if (method === "pair.status") return { bots: [], routines: 0, agents: 1, canHandOver: false, safeMode: false };
    return methods[method]!(params, { caller });
  };
  await expect(runModel(["groq/missing"], call)).rejects.toThrow("isn't a model MOSS offers");
  await expect(runModel(["other/one"], call)).rejects.toThrow("add other first");
  expect(model).toBeUndefined();
  expect(await runModel(["groq/one"], call)).toBe("Default: groq/one");
  const report = await readStatus(call);
  expect(report).toContain("MOSS host: running");
  expect(report).toContain("agents: 1");
  expect(report).toContain("default: groq/one");
});

test("a key typed where the provider's name belongs is never printed back, whatever the engine answers", async () => {
  const typed = "fixturekeytyped0";
  const call = async () => { throw new Error(`no plugin moss/model-${typed}`); };
  const error = await runAuth(["login", typed], call, never).then(() => undefined, (e: Error) => e);
  expect(error?.message.includes(typed)).toBe(false);
  expect(error?.message).toContain("Unknown plugin");
});

test("the list of every plugin's sign-ins goes over one connection; one plugin's and a sign-in don't open one", async () => {
  const plugins = Array.from({ length: 300 }, (_, i) => ({ id: `moss/model-p${i}`, enabled: true }));
  let opened = 0, closed = 0, asked = 0, single = 0;
  const answer = async (method: string) => method === "plugin.list" ? { plugins } : { auth: [{ index: 0, method: "api-key", state: "signed-out" }] };
  const held = async () => { opened++; return { request: (method: string) => { asked++; return answer(method); }, close: () => { closed++; } }; };
  const call = (method: string) => { single++; return answer(method); };

  const listed = await runAuthCommand(["credentials", "list"], call, held, never);
  expect(listed.split("\n")).toHaveLength(300);
  expect([opened, closed, asked, single]).toEqual([1, 1, 301, 0]);

  await runAuthCommand(["credentials"], call, held, never);
  expect([opened, closed, single]).toEqual([2, 2, 0]);

  await runAuthCommand(["credentials", "list", "p1"], call, held, never);
  expect([opened, single]).toEqual([2, 1]);
});

test("signing in with no engine running says that MOSS isn't running, not that the plugin is unknown", async () => {
  const stopped = async (): Promise<never> => { throw new Error("MOSS isn't running on this environment: start it, then try again"); };
  for (const argv of [["login"], ["login", "deepseek"], ["logout"], ["credentials", "set", "deepseek"], ["credentials", "list", "deepseek"]])
    await expect(runAuth(argv, stopped, never)).rejects.toThrow("MOSS isn't running on this environment");
});
