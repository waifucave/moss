// The core's own pages (spec §5.8): the welcome guide's providers, terms and sign-ins, and safe mode's plugin manager,
// through the main process's checked calls. A key the user pastes reaches the daemon's sign-in and nothing else.
import { describe, expect, test } from "bun:test";
import { anyReady, guideOpens, listManaged, listProviders, pageCall, PAGE_CALLS, type PageClient, type PageDeps } from "../src/main/core-pages";

const SUMMARY = { version: "1.0.0", source: "index", class: "code", namespace: "x", scope: "everywhere", adult: false, children: [], dev: false };

function client(overrides: Record<string, (params: Record<string, unknown>) => unknown> = {}): PageClient & { calls: { method: string; params: unknown }[] } {
  const calls: { method: string; params: unknown }[] = [];
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    "point.list": () => ({ points: [{ name: "models", shape: "list", declaredBy: "core", spot: false, occupants: [{ pluginId: "luna-models", entry: "models" }, { pluginId: "moss/openai", entry: "models" }, { pluginId: "luna-models", entry: "models" }], waiting: [], replacesShipped: false, private: false }] }),
    "plugin.get": (p) => ({ plugin: { name: p.id, manifest: { contributes: { models: p.id === "luna-models"
      ? [{ provider: "luna", name: { en: "Luna AI", fr: "Luna IA" }, terms: "https://luna.example/terms", auth: [{ method: "api-key", help: "Make a key in Luna's console." }, { method: "oauth-pkce" }] }]
      : [{ provider: "openai", name: "OpenAI", terms: "Be nice.", auth: [{ method: "api-key" }] }] } } } }),
    "plugin.auth.list": (p) => ({ auth: p.id === "luna-models" ? [{ index: 0, method: "api-key", state: "signed-out" }, { index: 1, method: "oauth-pkce", state: "signed-out" }] : [{ index: 0, method: "api-key", state: "signed-in", account: "me@example.com" }] }),
    "plugin.list": () => ({ plugins: [
      { id: "moss", name: "MOSS", state: "enabled", enabled: true, ...SUMMARY, source: "bundled" },
      { id: "moss/shell", parent: "moss", name: "Shell", state: "enabled", enabled: true, ...SUMMARY, source: "bundled" },
      { id: "alpha", name: "Alpha", state: "enabled", enabled: true, ...SUMMARY, source: "bundled" },
      { id: "vn-shell", name: { en: "VN shell" }, state: "enabled", enabled: true, ...SUMMARY },
      { id: "vn-shell/extra", parent: "vn-shell", name: "Extra", state: "disabled", enabled: false, ...SUMMARY },
      { id: "found-one", name: "Found", state: "found", enabled: false, ...SUMMARY, reason: "waiting for your OK" },
    ] }),
    ...overrides,
  };
  return {
    calls,
    async request<T>(method: string, params?: unknown): Promise<T> {
      calls.push({ method, params });
      const answer = answers[method];
      if (answer === undefined) throw new Error(`no ${method}`);
      return (await answer((params ?? {}) as Record<string, unknown>)) as T;
    },
  };
}

function deps(c: PageClient | undefined, more: Partial<PageDeps> = {}): PageDeps & { opened: string[]; done: number; closed: number } {
  const d = {
    opened: [] as string[],
    done: 0,
    closed: 0,
    client: () => c,
    lang: () => "fr",
    openExternal: async (url: string) => void d.opened.push(url),
    welcomeDone: () => void d.done++,
    page: () => "welcome" as const,
    closePage: () => void d.closed++,
    registryReady: () => true,
    ...more,
  };
  return d;
}

describe("the registry's state", () => {
  test("registry.state says whether the daemon has the registry open, and is a call the root may make", async () => {
    expect(PAGE_CALLS).toContain("registry.state");
    expect(await pageCall("registry.state", {}, deps(undefined, { registryReady: () => false }))).toEqual({ ready: false });
    expect(await pageCall("registry.state", {}, deps(undefined))).toEqual({ ready: true });
  });
});

describe("the welcome guide", () => {
  test("lists each model provider once, in the user's language, with its terms and its sign-ins", async () => {
    const providers = await listProviders(client(), "fr");
    expect(providers).toEqual([
      { id: "luna-models", name: "Luna IA", providers: ["luna"], terms: { url: "https://luna.example/terms" }, auth: [{ index: 0, method: "api-key", state: "signed-out", help: "Make a key in Luna's console." }, { index: 1, method: "oauth-pkce", state: "signed-out" }] },
      { id: "moss/openai", name: "OpenAI", providers: ["openai"], terms: { text: "Be nice." }, auth: [{ index: 0, method: "api-key", state: "signed-in", account: "me@example.com" }] },
    ]);
    expect(anyReady(providers)).toBe(true);
    expect(anyReady(providers.slice(0, 1))).toBe(false);
  });

  test("a key goes to the daemon's sign-in and nowhere else; an error never carries it", async () => {
    const key = "sk-test-not-a-real-key-0001";
    const c = client({ "plugin.auth.signIn": (p) => {
      if (p.index === 0) throw new Error(`the provider refused ${String(p.key)}`);
      return { state: "signed-in" };
    } });
    const d = deps(c);
    const err = await pageCall("welcome.signIn", { id: "luna-models", index: 0, key }, d).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("the provider refused …");
    expect(c.calls.find((x) => x.method === "plugin.auth.signIn")?.params).toEqual({ id: "luna-models", index: 0, key });
    // Nothing else saw it.
    expect(JSON.stringify(c.calls.filter((x) => x.method !== "plugin.auth.signIn"))).not.toContain(key);
  });

  test("a browser sign-in opens the provider's own page in the user's browser, an https one only", async () => {
    let url = "https://luna.example/authorize?x=1";
    const c = client({ "plugin.auth.signIn": () => ({ state: "signed-out", authorizeUrl: url }) });
    const d = deps(c);
    expect(await pageCall("welcome.signIn", { id: "luna-models", index: 1 }, d)).toEqual({ state: "signed-out", opened: true });
    expect(d.opened).toEqual(["https://luna.example/authorize?x=1"]);
    url = "javascript:alert(1)";
    expect(await pageCall("welcome.signIn", { id: "luna-models", index: 1 }, d)).toEqual({ state: "signed-out", opened: false });
    expect(d.opened).toHaveLength(1);
  });

  test("the terms open only when they are a link; done closes the guide for good", async () => {
    const d = deps(client());
    await pageCall("welcome.openTerms", { id: "luna-models" }, d);
    expect(d.opened).toEqual(["https://luna.example/terms"]);
    await expect(pageCall("welcome.openTerms", { id: "moss/openai" }, d)).rejects.toThrow("no terms to open");
    await pageCall("welcome.done", {}, d);
    expect([d.done, d.closed]).toEqual([1, 1]);
  });
});

describe("the setup guide's engine half", () => {
  const SETUP = { ready: false, missing: ["model"], providers: ["luna", "openai"], dismissed: false };
  const engine = () => client({
    "setup.state": () => SETUP,
    "setup.dismiss": (p) => ({ ...SETUP, dismissed: p.dismissed }),
    "models.list": () => ({ models: [
      { id: "luna/moon-1", name: { en: "Moon 1" }, provider: "luna", providerName: { en: "Luna AI" }, plugin: "luna-models", efforts: [], images: false, signedIn: true },
      { id: "dark/x", name: "X", provider: "dark", providerName: "Dark", plugin: "dark-models", efforts: [], images: false, signedIn: false },
    ] }),
    "models.setDefault": (p) => ({ setup: { ...SETUP, ready: true, missing: [], default: { model: p.model, source: "chosen" } } }),
  });

  test("it opens by itself only while the home isn't set up and the person hasn't skipped it", () => {
    expect(guideOpens({ ready: false, dismissed: false })).toBe(true);
    expect(guideOpens({ ready: true, dismissed: false })).toBe(false);
    expect(guideOpens({ ready: false, dismissed: true })).toBe(false);
  });

  test("the state, the signed-in models only, a default picked, and a skip the engine keeps", async () => {
    const c = engine();
    const d = deps(c);
    expect(await pageCall("welcome.setup", {}, d)).toEqual(SETUP);
    expect(await pageCall("welcome.models", {}, d)).toEqual({ models: [{ id: "luna/moon-1", name: "Moon 1", provider: "luna", providerName: "Luna AI" }] });
    expect(await pageCall("welcome.setDefault", { model: "luna/moon-1" }, d)).toMatchObject({ ready: true, default: { model: "luna/moon-1" } });
    await expect(pageCall("welcome.setDefault", { model: 7 }, d)).rejects.toThrow("which model?");
    await pageCall("welcome.skip", {}, d);
    expect(c.calls.filter((x) => x.method === "setup.dismiss").map((x) => x.params)).toEqual([{ dismissed: true }]);
    expect([d.done, d.closed]).toEqual([0, 1]);
  });

  test("a default model whose provider is signed out comes with its names (any provider), the tag's own parts when the catalog has no row", async () => {
    const out = { ...SETUP, missing: ["default-provider"], signedOut: "dark/x" };
    const withRow = deps(client({ "setup.state": () => out, "models.list": () => ({ models: [{ id: "dark/x", name: "X", provider: "dark", providerName: { en: "Dark Labs" }, plugin: "dark-models", efforts: [], images: false, signedIn: false }] }) }));
    expect(await pageCall("welcome.setup", {}, withRow)).toEqual({ ...out, signedOutAs: { model: "X", provider: "Dark Labs" } });
    const noRow = deps(client({ "setup.state": () => out, "models.list": () => { throw new Error("down"); } }));
    expect(await pageCall("welcome.setup", {}, noRow)).toEqual({ ...out, signedOutAs: { model: "dark/x", provider: "dark" } });
  });
});

describe("safe mode's plugin manager", () => {
  test("lists every plugin but the app's own, and turns one off or removes it", async () => {
    const c = client({ "plugin.setEnabled": () => ({ applied: true }), "plugin.remove": () => ({ ok: true }) });
    expect((await listManaged(c, "en")).map((p) => [p.id, p.state, p.enabled, p.child])).toEqual([
      ["found-one", "found", false, false],
      ["vn-shell", "enabled", true, false],
      ["vn-shell/extra", "disabled", false, true],
    ]);
    const d = deps(c);
    await pageCall("plugins.turnOff", { id: "vn-shell" }, d);
    await pageCall("plugins.remove", { id: "vn-shell" }, d);
    expect(c.calls.filter((x) => x.method === "plugin.setEnabled" || x.method === "plugin.remove").map((x) => [x.method, x.params])).toEqual([
      ["plugin.setEnabled", { id: "vn-shell", enabled: false }],
      ["plugin.remove", { id: "vn-shell" }],
    ]);
  });

  test("never the app's own, never a child on its own, never another call", async () => {
    const d = deps(client());
    await expect(pageCall("plugins.turnOff", { id: "moss/shell" }, d)).rejects.toThrow();
    await expect(pageCall("plugins.remove", { id: "alpha" }, d)).rejects.toThrow();
    await expect(pageCall("plugins.remove", { id: "vn-shell/extra" }, d)).rejects.toThrow();
    await expect(pageCall("plugin.setEnabled", { id: "vn-shell", enabled: true }, d)).rejects.toThrow("not a call");
    await expect(pageCall("plugins.list", {}, deps(undefined))).rejects.toThrow("isn't running");
    expect(PAGE_CALLS).not.toContain("plugins.turnOn" as never);
  });
});

describe("the app's own key dialog (the Plugins page's ui.secret)", () => {
  test("the root (re)loading with the key dialog open clears it: the page is gone, and a later ui.secret may open one", async () => {
    let page: string | null = "key";
    let closed = 0;
    const open: { target: never; session: string; shown?: boolean } = { target: { id: "tarot", key: "token" } as never, session: "s" };
    const d = deps(undefined, { page: () => page as never, keyTarget: () => open, closePage: () => { page = null; closed++; } });
    // Not shown yet (the window opening for it): the root shows it.
    expect(await pageCall("page.current", {}, d)).toEqual({ page: "key" });
    expect(closed).toBe(0);
    open.shown = true;
    expect(await pageCall("page.current", {}, d)).toEqual({ page: null });
    expect(closed).toBe(1);
    page = "plugins";
    expect(await pageCall("page.current", {}, d)).toEqual({ page: "plugins" });
  });

  const keyed = () => {
    const stored = new Map<string, unknown>();
    const c = client({
      "plugin.get": (p) => ({ plugin: { name: { en: "Tarot", fr: "Tarot FR" }, manifest: { settings: { token: { type: "secret", title: { en: "Deck key", fr: "Clé du jeu" } }, region: { type: "string" } } } } }),
      "plugin.settings.get": () => ({ settings: [{ key: "token", set: stored.has("token") }, { key: "region", value: "eu" }] }),
      "plugin.settings.set": (p) => {
        if (p.value === "bad") throw new Error(`refused: bad is not a key`);
        if (p.value === null) stored.delete(p.key as string);
        else stored.set(p.key as string, p.value);
        return { applied: true };
      },
      "plugin.auth.list": () => ({ auth: [{ index: 0, method: "api-key", state: stored.has("auth0") ? "signed-in" : "signed-out" }, { index: 1, method: "oauth-pkce", state: "signed-out" }] }),
      "plugin.auth.signIn": (p) => { stored.set(`auth${p.index}`, p.key); return { state: "signed-in" }; },
      "plugin.auth.signOut": (p) => { stored.delete(`auth${p.index}`); return { ok: true }; },
    });
    return { c, stored };
  };

  test("names the plugin and field from the registry, enters, replaces and removes a setting's key; the value never comes back", async () => {
    const { c, stored } = keyed();
    const d = deps(c, { page: () => "key", keyTarget: () => ({ target: { id: "tarot", key: "token" }, session: "s1" }) });
    expect(await pageCall("key.view", {}, d)).toEqual({ session: "s1", plugin: "Tarot FR", label: "Clé du jeu", set: false });
    // A save or removal from another opening of the dialog (a stale session, or none) is refused.
    for (const session of [undefined, "s0"]) await expect(pageCall("key.save", { value: "sk-x", session }, d)).rejects.toThrow("out of date");
    await expect(pageCall("key.remove", { session: "s0" }, d)).rejects.toThrow("out of date");
    expect(stored.size).toBe(0);
    // The page's id or key is never used: main's target is.
    const saved = await pageCall("key.save", { value: " sk-one ", id: "other", key: "region", session: "s1" }, d);
    expect(saved).toEqual({ session: "s1", plugin: "Tarot FR", label: "Clé du jeu", set: true });
    expect(JSON.stringify(saved)).not.toContain("sk-one");
    expect(stored.get("token")).toBe("sk-one");
    expect(c.calls.filter((x) => x.method === "plugin.settings.set").map((x) => x.params)).toEqual([{ id: "tarot", key: "token", value: "sk-one" }]);
    await pageCall("key.save", { value: "sk-two", session: "s1" }, d);
    expect(stored.get("token")).toBe("sk-two");
    expect(await pageCall("key.remove", { session: "s1" }, d)).toEqual({ session: "s1", plugin: "Tarot FR", label: "Clé du jeu", set: false });
    expect(stored.has("token")).toBe(false);
    // An error never carries the key; an empty one isn't sent.
    const err = await pageCall("key.save", { value: "bad", session: "s1" }, d).catch((e: Error) => e.message);
    expect(err).not.toContain("bad");
    await expect(pageCall("key.save", { value: "  ", session: "s1" }, d)).rejects.toThrow("type or paste");
  });

  test("in a Japanese window the dialog's refusals are Japanese", async () => {
    const { c } = keyed();
    const at = { target: { id: "tarot", key: "token" } as never, session: "s" };
    const d = deps(c, { lang: () => "ja", page: () => "key", keyTarget: () => at });
    await expect(pageCall("key.save", { value: "  ", session: "s" }, d)).rejects.toThrow("先にキーを入力するか貼り付けてください");
    await expect(pageCall("key.save", { value: "x".repeat(8193), session: "s" }, d)).rejects.toThrow("このキーは長すぎます");
    await expect(pageCall("key.remove", { session: "old" }, d)).rejects.toThrow("このキー入力画面は古くなっています。閉じてもう一度開いてください");
    await expect(pageCall("key.save", { value: "x", session: "s" }, deps(c, { lang: () => "ja", page: () => "key" }))).rejects.toThrow("入力中のキーはありません");
  });

  test("an api-key sign-in the same way; a browser sign-in, a plain setting, no target or another page: refused", async () => {
    const { c, stored } = keyed();
    const at = (target: unknown) => ({ target: target as never, session: "s" });
    const d = deps(c, { page: () => "key", keyTarget: () => at({ id: "tarot", index: 0 }) });
    await pageCall("key.save", { value: "sk-auth", session: "s" }, d);
    expect(stored.get("auth0")).toBe("sk-auth");
    expect(await pageCall("key.view", {}, d)).toMatchObject({ set: true });
    await pageCall("key.remove", { session: "s" }, d);
    expect(stored.has("auth0")).toBe(false);
    await expect(pageCall("key.view", {}, deps(c, { page: () => "key", keyTarget: () => at({ id: "tarot", index: 1 }) }))).rejects.toThrow("doesn't take a key");
    await expect(pageCall("key.save", { value: "x", session: "s" }, deps(c, { page: () => "key", keyTarget: () => at({ id: "tarot", key: "region" }) }))).rejects.toThrow("isn't one of the plugin's keys");
    await expect(pageCall("key.save", { value: "x", session: "s" }, deps(c, { page: () => "key" }))).rejects.toThrow("no key is being entered");
    await expect(pageCall("key.save", { value: "x", session: "s" }, deps(c, { page: () => "plugins" as never, keyTarget: () => at({ id: "tarot", key: "token" }) }))).rejects.toThrow("no key is being entered");
    expect(stored.size).toBe(0);
  });

  test("a plugin with several key sign-ins: the dialog's label is the entry's secret in words", async () => {
    const c = client({
      "plugin.auth.list": () => ({ auth: [
        { index: 0, method: "api-key", secret: "currency-key", state: "signed-out" },
        { index: 1, method: "api-key", secret: "weather-key", state: "signed-in" },
      ] }),
    });
    const at = (index: number) => ({ target: { id: "tarot", index } as never, session: "s" });
    const d0 = deps(c, { page: () => "key", keyTarget: () => at(0) });
    expect(await pageCall("key.view", {}, d0)).toMatchObject({ label: "Currency key", set: false });
    const d1 = deps(c, { page: () => "key", keyTarget: () => at(1) });
    expect(await pageCall("key.view", {}, d1)).toMatchObject({ label: "Weather key", set: true });
  });
});

test("the guide maps an older choice and sends a raise to the local approval card", async () => {
  const c = client({
    "computer.list": () => ({ computers: [{ name: "Away", link: "relay", level: "ask" }, { name: "Here", link: "self", level: "ask" }] }),
    "computer.setLevel": () => ({ applied: false, card: "card_wait" }),
  });
  const d = deps(c);
  expect(await pageCall("welcome.level", {}, d)).toEqual({ level: "ask-risky" });
  await expect(pageCall("welcome.level", { level: "read-only" }, d)).rejects.toThrow("Settings");
  await pageCall("welcome.level", { level: "ask-risky" }, d);
  expect(await pageCall("welcome.level", { level: "automatic", name: "Away" }, d)).toMatchObject({ ok: false, waiting: true, card: "card_wait" });
  expect(c.calls.filter(x => x.method === "computer.setLevel").map(x => x.params)).toEqual([{ name: "Here", level: "automatic" }]);
  expect(c.calls.some(x => x.method.startsWith("card."))).toBe(false);
});

test("the guide reads and writes only the editable shard on this computer", async () => {
  const id = "plugin:moss/shell.appearance.shard";
  const value = JSON.stringify({ seed: "Garden", shape: "egg" });
  const c = client({
    "settings.list": () => ({ computers: [{ computer: "Away", self: false, entries: [] }, { computer: "Here", self: true, entries: [{ id, change: "yes", value }] }] }),
    "settings.set": () => ({ applied: true }),
  });
  const d = deps(c);
  expect(await pageCall("welcome.shard", {}, d)).toBe(value);
  await pageCall("welcome.shard", { computer: "Away", id: "wrong", value }, d);
  expect(c.calls.filter(x => x.method === "settings.set").map(x => x.params)).toEqual([{ computer: "Here", id, value }]);
});

test("a ready home never opens the guide, and dismissal is shared", () => {
  expect(guideOpens({ ready: true, dismissed: false })).toBe(false);
  expect(guideOpens({ ready: true, dismissed: true })).toBe(false);
});
