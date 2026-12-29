// What the Settings tools and Secrets say back to a bot, against what happened: a refusal says its cause, a run that has only started
// is not called done, and a saved secret that nothing will use yet says so.
import { describe, expect, test } from "bun:test";
import { ERR, LINK_FEATURE_SETTINGS } from "@waifucave/moss-protocol";
import { MethodError, toMethodError } from "../../src/rpc/handler";
import { ContractError } from "../../src/contracts/common";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { settingsTools, type SettingsTools } from "../../src/settings-list/bot-tools";
import { SecretPrompts, ref } from "../../src/settings-list/secret-prompts";
import { secretsTool, type SecretUse } from "../../src/settings-list/secrets-tool";
import { SettingsList } from "../../src/settings-list/service";
import { modelsCovered } from "../../src/runtime-sdk/plugin-auth";
import { pinnedFetch, type PlatformFetch } from "../../src/plugin-host/pinned-fetch";
import { FakePluginHost } from "../../src/contracts/fakes/plugin-host";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { homedir } from "node:os";

function deps(over: Partial<SettingsTools> = {}) {
  return {
    bot: "alpha", session: "b_alpha", home: "/none", origin: () => "user", granted: () => true, step: async () => ({}), routines: () => undefined,
    request: async () => true, list: { list: async () => [], choiceList: async () => ({ choices: [] }), set: async () => ({ entry: {} }) }, dispatch: async () => ({}), ...over,
  } as unknown as SettingsTools & { bot: string };
}
const action = (d: SettingsTools) => (name: string, params: Record<string, unknown> = {}) => settingsTools(d).find((t) => t.name === "SettingsAction")!.run({ action: name, params });
const throws = (err: Error) => async () => { throw err; };

describe("SettingsAction says why nothing was done", () => {
  test("the engine's own sentence reaches the bot", async () => {
    const off = "Fill in Bot token first: the steps on Slack's page say where it comes from.";
    for (const err of [new MethodError(ERR.INVALID_REQUEST, off, { code: "refused" }), new ContractError("refused", off)]) {
      const r = await action(deps({ dispatch: throws(err) }))("plugin.setEnabled", { id: "moss/slack", enabled: true });
      expect(r).toMatchObject({ isError: true, text: `Not done: ${off}` });
    }
  });
  test("an error nobody wrote a sentence for stays unsaid, and a wrong field is named", async () => {
    const r = await action(deps({ dispatch: throws(new MethodError(ERR.INTERNAL, "EACCES /x/y")) }))("plugin.setEnabled", { id: "moss/slack", enabled: true });
    expect(r.text).toBe("Could not complete the request. Check the ID, fields and environment, then read the current state.");
    const bad = await action(deps())("plugin.setEnabled", { id: "moss/slack" });
    expect(bad).toMatchObject({ isError: true, text: "Check enabled. Never include secret values." });
  });
  test("params the engine turns away are answered with what the action takes", async () => {
    const r = await action(deps({ dispatch: throws(Object.assign(new Error("invalid params for plugin.auth.list"), { code: ERR.INVALID_PARAMS })) }))("plugin.auth.list");
    expect(r).toMatchObject({ isError: true, text: "No change made. Check params. plugin.auth.list takes: id to discover provider sign-in methods and indexes." });
  });
  test("a cause the engine gives under the same error code is said, not taken for wrong params", async () => {
    const why = "Beta doesn't run MOSS's core, so it can't be the main environment";
    const r = await action(deps({ dispatch: throws(new MethodError(ERR.INVALID_PARAMS, why)) }))("main.set", { device: "beta0000000000000000" });
    expect(r).toMatchObject({ isError: true, text: `Not done: ${why}` });
    const field = await action(deps({ dispatch: throws(new MethodError(ERR.INVALID_PARAMS, "main.set: device: Required")) }))("main.set");
    expect(field.text).toStartWith("No change made. Check params. main.set takes: ");
  });
  test("a routine run by hand has started, not finished", async () => {
    const r = await action(deps({ dispatch: async () => ({ session: "s_run" }) }))("routine.runNow", { id: "r_1" });
    expect(r).toEqual({ isError: false, text: "A run of it has started (session s_run). It isn't finished: how it goes isn't known yet." });
  });
  test("undo names a way back only where there is one", async () => {
    const say = async (name: string, params: Record<string, unknown>) => JSON.parse((await action(deps())(name, params)).text) as { undo?: string };
    expect((await say("plugin.restart", { id: "moss/slack" })).undo).toBeUndefined();
    expect((await say("plugin.setEnabled", { id: "moss/slack", enabled: false })).undo).toBe("Reverse to undo");
    expect((await say("bot.delete", { id: "fig" })).undo).toBe("Permanently delete, no undo");
  });
});

describe("what the engine didn't write isn't repeated to the bot", () => {
  const unsaid = "Could not complete the request. Check the ID, fields and environment, then read the current state.";
  const written = "GET https://api.example.test/voices?key=sample-key-123 failed";

  test("a plugin's handler that throws behind a field's choices", async () => {
    const host = new FakePluginHost({ clock: new FakeClock() });
    host.define("moss/voice", { listeners: () => { throw new Error(written); } });
    const service = new SettingsList({ sources: { pluginChoices: async (pluginId: string) => host.invoke({ pluginId, handler: "listeners", ui: true, args: {}, caller: { kind: "core" } }) } } as never);
    const entry = { id: "plugin:moss/voice.listener", section: "plugins", title: "Listener", value: "a", kind: "choice", change: "yes", choicesFrom: "plugin:moss/voice.listener" };
    const d = deps({ list: { list: async () => [{ computer: "Studio", self: true, online: true, entries: [entry] }], choiceList: (p: { list: string }) => service.listHere(p.list) } as never });
    const r = await settingsTools(d).find((t) => t.name === "SettingsGet")!.run({ id: entry.id });
    expect(r).toMatchObject({ isError: true, text: unsaid });
  });
  test("nor a coded error the handler let through", async () => {
    const host = new FakePluginHost({ clock: new FakeClock() });
    host.define("moss/voice", { listeners: () => { throw new ContractError("refused", written); } });
    const service = new SettingsList({ sources: { pluginChoices: async (pluginId: string) => host.invoke({ pluginId, handler: "listeners", ui: true, args: {}, caller: { kind: "core" } }) } } as never);
    const entry = { id: "plugin:moss/voice.listener", section: "plugins", title: "Listener", value: "a", kind: "choice", change: "yes", choicesFrom: "plugin:moss/voice.listener" };
    const d = deps({ list: { list: async () => [{ computer: "Studio", self: true, online: true, entries: [entry] }], choiceList: (p: { list: string }) => service.listHere(p.list) } as never });
    expect(await settingsTools(d).find((t) => t.name === "SettingsGet")!.run({ id: entry.id })).toMatchObject({ isError: true, text: unsaid });
  });
  test("nor another environment's thrown text, a connector's error, or an internal one behind `failed`", async () => {
    for (const err of [
      new ContractError("failed", written),
      new MethodError(ERR.INTERNAL, written, { code: "failed" }),
      Object.assign(new Error(written), { code: -32000 }),
    ]) {
      const r = await action(deps({ dispatch: throws(err) }))("plugin.setEnabled", { id: "moss/voice", enabled: true });
      expect(r).toMatchObject({ isError: true, text: unsaid });
    }
  });
  test("where a refusal ends in what a step threw, the bot hears it without that", async () => {
    const err = new ContractError("refused", "moss/voice is only partly removed: the store is locked", { said: "moss/voice is only partly removed." });
    for (const thrown of [err, toMethodError(err)]) {
      expect((await action(deps({ dispatch: throws(thrown) }))("plugin.remove", { id: "moss/voice" })).text).toBe("Not done: moss/voice is only partly removed.");
    }
  });
  test("a path under the home folder is written from ~", async () => {
    const r = await action(deps({ dispatch: throws(new ContractError("refused", `a file in ${homedir()}/notes/data is still in use`)) }))("plugin.setEnabled", { id: "moss/voice", enabled: true });
    expect(r.text).toBe("Not done: a file in ~/notes/data is still in use");
    const win = await action(deps({ dispatch: throws(new ContractError("refused", `a file in ${homedir()}\\notes is still in use`)) }))("plugin.setEnabled", { id: "moss/voice", enabled: true });
    expect(win.text).toBe("Not done: a file in ~\\notes is still in use");
  });
});

describe("\"Not done\" only where nothing was done", () => {
  const lost = new ContractError("computer_offline", "Beta can't be reached now.", { lostInFlight: true });
  const unheard = new ContractError("timeout", "`settings.set` to Beta ran past 30000 ms", { lostInFlight: true });

  test("a change whose link was lost in flight, or that wasn't answered in time, may have been done", async () => {
    for (const err of [lost, toMethodError(lost), unheard, toMethodError(unheard)]) {
      const r = await action(deps({ dispatch: throws(err) }))("plugin.setEnabled", { id: "moss/voice", enabled: true });
      expect(r).toMatchObject({ isError: true, text: `It may have been done: ${err.message}` });
    }
  });
  test("a read that wasn't answered, and a wait that ran out with nothing sent, aren't", async () => {
    const list = await action(deps({ dispatch: throws(lost) }))("plugin.list");
    expect(list.text).toBe(`Not done: ${lost.message}`);
    const entry = { id: "plugin:moss/voice.listener", section: "plugins", title: "Listener", value: "a", kind: "choice", change: "yes", choicesFrom: "plugin:moss/voice.listener" };
    const d = deps({ list: { list: async () => [{ computer: "Studio", self: true, online: true, entries: [entry] }], choiceList: throws(unheard) } as never });
    expect((await settingsTools(d).find((t) => t.name === "SettingsGet")!.run({ id: entry.id })).text).toBe(`Not done: ${unheard.message}`);
    const signIn = new ContractError("timeout", "the sign-in wasn't finished in time");
    const w = await secrets({ dispatch: throws(signIn) });
    expect((await w.call({ action: "provider", name: "openai", provider: "moss/model-openai" })).text).toBe(`Not done: ${signIn.message}`);
  });
  test("looking for updates, which changes nothing, is a read", async () => {
    expect((await action(deps({ dispatch: throws(lost) }))("plugin.update")).text).toBe(`Not done: ${lost.message}`);
  });
  test("one another environment took but didn't answer for isn't called not done", async () => {
    const entry = { id: "appearance.theme", section: "appearance", title: "Light or dark", value: "light", kind: "choice", change: "yes", choices: [{ value: "dark", title: "Dark" }] };
    const beta = { computer: "Beta", self: false, online: true, entries: [entry] };
    const service = new SettingsList({ sources: {}, computers: () => [{ name: "Beta", device: "beta0000000000000000", self: false, online: true }], peerFeatures: () => [LINK_FEATURE_SETTINGS], carry: async () => ({}) } as never);
    const d = deps({ list: { list: async () => [beta], set: (c: never, p: never) => service.set(c, p) } as never });
    const r = await settingsTools(d).find((t) => t.name === "SettingsSet")!.run({ id: entry.id, value: "dark", environment_id: "Beta" });
    expect(r).toMatchObject({ isError: true, text: "It may have been done: the current state shows whether it was." });
  });
  test("a use of a secret that worked is told as it went, though its last use couldn't be written down", async () => {
    const w = await secrets({}, { fetch: async () => new Response("made", { status: 201 }) });
    w.store.set = async () => { throw new Error("the store is locked"); };
    expect(await w.call({ action: "web", name: "openai", url: "https://api.example.org/things", method: "POST" })).toEqual({ isError: false, text: "HTTP 201\nmade" });
    expect(await w.call({ action: "command", name: "openai", command: "true", variable: "KEY" })).toMatchObject({ isError: false });
  });
});

describe("Secrets web says whether anything was sent", () => {
  const send = { action: "web", name: "openai", url: "https://api.example.org/things", method: "POST" };
  const said = async (fetch: PlatformFetch) => (await secrets({}, { fetch })).call(send);
  const refusing = (code: string) => pinnedFetch({ resolve: async () => ["93.184.216.34"], fetch: async () => { throw Object.assign(new Error("no"), { code }); } });

  test("a name at a private address, or at none, and one that can't be looked up or connected to: not sent", async () => {
    expect((await said(pinnedFetch({ resolve: async () => ["10.0.0.5"] }))).text).toStartWith("Not sent: api.example.org resolves to 10.0.0.5, a private address");
    expect((await said(pinnedFetch({ resolve: async () => [] }))).text).toBe("Not sent: api.example.org resolves to no address.");
    expect((await said(pinnedFetch({ resolve: async () => { throw Object.assign(new Error("no"), { code: "ENOTFOUND" }); } }))).text).toBe("Not sent: that name couldn't be looked up, or nothing took the connection.");
    expect((await said(refusing("ConnectionRefused"))).text).toBe("Not sent: that name couldn't be looked up, or nothing took the connection.");
  });
  test("a connection that broke without an answer may have carried it", async () => {
    expect((await said(refusing("ECONNRESET"))).text).toStartWith("No answer came back from that address. The request may or may not have reached it");
  });
  test("a status that came with a body that broke is the status", async () => {
    const broken = new ReadableStream({ start: (c) => c.error(new Error("cut")) });
    expect(await said(async () => new Response(broken, { status: 201 }))).toEqual({ isError: false, text: "HTTP 201\n[the rest of the answer didn't arrive]" });
  });
});

describe("SettingsAction and a connector that still waits", () => {
  const rows = { plugins: [{ id: "moss/notes", name: "Notes", enabled: true, state: "running", labels: [] }, { id: "moss/off", name: "Off", enabled: false, state: "off", labels: [] }] };
  const waits = "Notes waits for the person to sign in, so its tools aren't here yet.";
  test("plugin.list says what still waits, for those that are on", async () => {
    const r = await action(deps({ dispatch: async () => rows, waiting: () => waits }))("plugin.list");
    expect(JSON.parse(r.text)).toEqual([{ ...rows.plugins[0], waits }, rows.plugins[1]]);
  });
  test("a connector added from the chat will ask for its sign-in there, and isn't called added before the card", async () => {
    const added: string[] = [];
    const r = await action(deps({ dispatch: async () => ({ id: "mcp-notes", state: "found", treeHash: "t", card: "c" }), added: (id) => added.push(id) }))("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: "https://example.org/mcp" } });
    expect(r).toEqual({ isError: false, text: "Waiting for the person's card, so mcp-notes isn't added yet. Should it then need a sign-in, they are asked for it here; plugin.list shows what still waits." });
    expect(added).toEqual(["mcp-notes"]);
  });
});

async function secrets(over: Partial<SettingsTools> = {}, use: Partial<SecretUse> = {}, value = "sk-sample-0123456789") {
  const store = new MemorySecretStore(), prompts = new SecretPrompts(store, () => {});
  await store.set(ref("openai"), JSON.stringify({ value, purpose: "Talk to a model", addedAt: 1 }), { synced: false });
  const tool = secretsTool(deps(over), { prompts, computer: "Studio", blocked: () => [], command: async () => ({ kind: "exited", code: 0, stdout: "", stderr: "", shell: "sh" }), ...use });
  return { value, store, call: (input: Record<string, unknown>) => tool.run(input) };
}

describe("Secrets says what happened", () => {
  test("a sign-in that is refused says why, with the value left out", async () => {
    const w = await secrets({ dispatch: throws(new MethodError(ERR.INVALID_PARAMS, "this sign-in takes no key (sk-sample-0123456789)", { code: "invalid" })) });
    expect(await w.call({ action: "provider", name: "openai", provider: "moss/model-openai" }))
      .toEqual({ isError: true, text: "Not done: this sign-in takes no key ([masked])" });
  });
  test("a long refusal is masked before it is cut, and a value the engine quotes trimmed is masked too", async () => {
    const across = await secrets({ dispatch: throws(new ContractError("refused", `${"x".repeat(590)} sk-sample-0123456789 was turned down`)) });
    const long = await across.call({ action: "provider", name: "openai", provider: "moss/model-openai" });
    expect(long.text).not.toContain("sk-sam");
    expect(long.text).toContain("[masked]");
    const spaced = await secrets({ dispatch: throws(new ContractError("refused", "the key sk-sample-0123456789 was turned down")) }, {}, "sk-sample-0123456789 \n");
    const short = await spaced.call({ action: "provider", name: "openai", provider: "moss/model-openai" });
    expect(short.text).toContain("[masked]");
    expect(short.text).not.toContain("sk-sam");
  });
  test("a list with one entry that can't be read lists the others and names that one", async () => {
    const w = await secrets();
    await w.store.set(ref("broken"), "not a saved secret", { synced: false });
    const r = await w.call({ action: "list" });
    expect(r).toMatchObject({ isError: false });
    expect(r.text).toContain('"name":"openai"');
    expect(r.text).toEndWith(" Saved too, and can't be read here: broken.");
  });
  test("removing one secret doesn't wait on reading the others", async () => {
    const w = await secrets();
    await w.store.set(ref("broken"), "not a saved secret", { synced: false });
    expect(await w.call({ action: "remove", name: "openai" })).toMatchObject({ isError: false });
    expect(await w.call({ action: "remove", name: "openai" })).toEqual({ isError: true, text: "There is no saved secret openai here: list shows them." });
  });
  test("a key that serves no model isn't said to bring models", async () => {
    const w = await secrets({ dispatch: async () => ({ state: "signed-in" }) }, { models: () => false });
    expect(await w.call({ action: "provider", name: "openai", provider: "moss/provider-hetzner" })).toEqual({ isError: false, text: "Signed in with it. Use plugin.auth.signOut to disconnect." });
    expect(modelsCovered({ manifest: { contributes: { computerProviders: [{ auth: [{ method: "api-key", secret: "t" }] }] } } } as never, 0)).toBe(false);
    expect(modelsCovered({ manifest: { contributes: { models: [{ provider: "openai", auth: [{ method: "api-key", secret: "k" }] }] } } } as never, 0)).toBe(true);
  });
  test("a signed-in provider's models are still to be chosen", async () => {
    const w = await secrets({ dispatch: async () => ({ state: "signed-in" }) });
    expect((await w.call({ action: "provider", name: "openai", provider: "moss/model-openai" })).text)
      .toBe("Provider signed in: its models can be chosen now (model.default). Use plugin.auth.signOut to disconnect.");
  });
  test("a secret put into a plugin that is switched off says nothing uses it yet", async () => {
    const list = { list: async () => [{ computer: "Studio", self: true, online: true, entries: [{ id: "plugin:moss/slack.botToken", kind: "secret" }] }], choiceList: async () => ({ choices: [] }), set: async () => ({ entry: {} }) };
    const w = await secrets({ list: list as never, dispatch: async (method) => (method === "plugin.list" ? { plugins: [{ id: "moss/slack", name: "Slack", enabled: false }] } : {}) });
    expect((await w.call({ action: "setting", name: "openai", id: "plugin:moss/slack.botToken" })).text)
      .toBe("Secret field set. Slack is switched off, so nothing uses it yet: plugin.setEnabled turns it on. Set the field to null to remove it.");
  });
  test("a request nobody answered may still have arrived", async () => {
    const w = await secrets({}, { fetch: async () => { throw new Error("socket closed"); } });
    expect(await w.call({ action: "web", name: "openai", url: "https://example.org/send", method: "POST" }))
      .toEqual({ isError: true, text: "No answer came back from that address. The request may or may not have reached it: check there before sending it again." });
  });
  test("long output says where it was cut", async () => {
    const w = await secrets({}, { command: async () => ({ kind: "exited", code: 0, stdout: "x".repeat(40_000), stderr: "", shell: "sh" }) });
    const r = await w.call({ action: "command", name: "openai", command: "status", variable: "KEY" });
    expect(r.text.endsWith("\n[cut at 30000 of 40001 characters]")).toBe(true);
  });
  test("removing a secret that isn't saved asks nobody and says so", async () => {
    let asked = 0;
    const w = await secrets({ request: async () => { asked++; return true; } });
    expect(await w.call({ action: "remove", name: "other" })).toEqual({ isError: true, text: "There is no saved secret other here: list shows them." });
    expect(asked).toBe(0);
  });
  test("an empty list says it is empty", async () => {
    const w = await secrets();
    await w.call({ action: "remove", name: "openai" });
    expect((await w.call({ action: "list" })).text).toBe("No secret is saved here yet: request adds one.");
  });
});
