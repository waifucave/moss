// The browser's network settings on a real daemon (temp home, a stand-in for the app that runs the pages): what the person sets, the proxy
// and a bot's local network, reaches that program before a tab opens there, at each change while tabs are open, and again when it comes back.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../../plugin-sdk/src/catalogs/index";
import { FakeProvider } from "../../src/agent/fake-provider";
import { FileSecretStore } from "../../src/auth/secret-store";
import { Drivers } from "../../src/bots/tests/fixtures";
import { APP_BROWSER_FEATURE, APP_BROWSER_NETWORK_FEATURE } from "../../src/browser/app-port";
import { AGENT_VIEWPORT, partitionFor, type BrowserNetworkConfig, type TabOwner } from "../../src/browser";
import { FakePluginRegistry } from "../../src/contracts/fakes/plugin-registry";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";

setDefaultTimeout(60_000);

/** MOSS Code's program, as far as its browser goes: it answers the engine's tab requests and keeps them in order. */
async function pagesProgram(path: string, token: string, features = [APP_BROWSER_FEATURE, APP_BROWSER_NETWORK_FEATURE], failing = { times: 0 }) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: { result?: any; error?: { code: number; message: string } }) => void>();
  const asked: { method: string; params: any }[] = [];
  let next = 1;
  const answer = (method: string, params: { id: string; owner: TabOwner; url?: string; place: string }): unknown => {
    if (method === "app.tab.open") {
      return { tab: { id: params.id, computer: "Studio", owner: params.owner, partition: partitionFor(params.owner), url: params.url ?? "about:blank", title: "", place: "headless", viewport: AGENT_VIEWPORT, loading: false, heldByUser: false } };
    }
    return method === "app.tab.list" ? { tabs: [] } : method === "app.tab.command" ? { result: null } : { ok: true };
  };
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l);
        if (typeof m.method !== "string") { pending.get(m.id)?.(m); pending.delete(m.id); continue; }
        if (m.id === undefined) continue;
        if (/^app\.(tab|browser)\./.test(m.method)) asked.push({ method: m.method, params: m.params });
        const fails = m.method === "app.browser.configure" && failing.times-- > 0;
        writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, ...(fails ? { error: { code: -32000, message: "the browser isn't started" } } : { result: answer(m.method, m.params) }) }));
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  const request = (method: string, params?: unknown) => { const id = next++; writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params })); return new Promise<{ result?: any; error?: { code: number; message: string } }>((r) => pending.set(id, r)); };
  const hello = await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "pages-test", surface: "code", features });
  expect(hello.error).toBeUndefined();
  return { request, asked, failing, told: () => asked.filter((a) => a.method === "app.browser.configure").map((a) => a.params as BrowserNetworkConfig), close: () => socket.end() };
}

async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !ok();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

const PROXY = { mode: "explicit" as const, url: "http://proxy.test:3128" };

describe("the browser's network settings", () => {
  let daemon: RunningDaemon | undefined;
  const open: { close(): void }[] = [];
  afterEach(async () => { for (const c of open.splice(0)) c.close(); await daemon?.stop(); daemon = undefined; });

  async function boot() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-browser-network-")));
    const home = join(root, "Studio");
    const net = new MemoryNetwork();
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(root, "secrets.json")), agentProvider: { provider: new FakeProvider([]), model: "fake-1" }, appPeer: "none",
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
      parts: {
        userHome: join(root, "Studio-user"),
        bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
        agents: false,
      },
    });
    await daemon.mossParts.ready;
    const program = async (features?: string[]) => {
      const p = await pagesProgram(daemon!.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"), features);
      open.push(p);
      return p;
    };
    /** The person's settings.json, as an editor writes it. */
    const write = (proxy: unknown) => {
      const file = join(home, "settings.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), browser: { proxy } }));
    };
    /** A tab the person opens, as the browser's panel asks for it. */
    const openTab = async (app: Awaited<ReturnType<typeof pagesProgram>>, owner: TabOwner, url = "https://a.example/") => { expect((await app.request("browser.open", { owner, url })).error).toBeUndefined(); };
    return { program, openTab, write, home };
  }

  test("a bot's local network and the proxy reach the pages' program before its first tab, and at each change while the tab is open", async () => {
    const { program, openTab, write } = await boot();
    const app = await program();
    const made = await app.request("bot.create", { name: "Luna", model: "winter-test/calls" });
    expect(made.error).toBeUndefined();
    const bot = made.result.bot.id as string;
    await openTab(app, { kind: "bot", bot });
    // Before the tab, never after it.
    expect(app.asked.map((a) => a.method)).toEqual(["app.browser.configure", "app.tab.open"]);
    expect(app.told()).toEqual([{ proxy: { mode: "off" }, lanBots: [] }]);
    expect((await app.request("bot.setUserLayer", { id: bot, patch: { lan: true } })).error).toBeUndefined();
    await until("the bot's local network", () => app.told().length === 2);
    expect(app.told()[1]).toEqual({ proxy: { mode: "off" }, lanBots: [bot] });
    write(PROXY);
    await until("the proxy", () => app.told().length === 3);
    expect(app.told()[2]).toEqual({ proxy: PROXY, lanBots: [bot] });
    // A change of something else of the bot's says nothing.
    await app.request("bot.edit", { id: bot, patch: { name: "Mira" } });
    await app.request("bot.setUserLayer", { id: bot, patch: { lan: null } });
    await until("the local network off", () => app.told().length === 4);
    expect(app.told()[3]).toEqual({ proxy: PROXY, lanBots: [] });
    // The tab was never opened again for it.
    expect(app.asked.filter((a) => a.method === "app.tab.open").length).toBe(1);
  });

  test("changed in Settings, both reach an open tab at once, are kept in settings.json, and read back in the list", async () => {
    const { program, openTab, home } = await boot();
    const app = await program();
    const bot = (await app.request("bot.create", { name: "Luna", model: "winter-test/calls" })).result.bot.id as string;
    await openTab(app, { kind: "bot", bot });
    const set = async (id: string, value: unknown) => (await app.request("settings.set", { computer: "Studio", id, value }));
    expect((await set("browser.proxyAddress", PROXY.url)).result.entry.value).toBe(PROXY.url);
    expect(app.told().at(-1)).toEqual({ proxy: PROXY, lanBots: [] });
    expect((await set(`bot:${bot}.lan`, true)).result.entry.value).toBe(true);
    await until("the bot's local network", () => app.told().at(-1)!.lanBots.length === 1);
    expect(app.told().at(-1)).toEqual({ proxy: PROXY, lanBots: [bot] });
    expect((await set("browser.proxyAddress", "http://me:hunter2@proxy.test:1")).error?.message).toContain("can't use a proxy with a name and password");
    expect((await set("browser.proxy", "off")).result.entry.value).toBe("off");
    expect(app.told().at(-1)).toEqual({ proxy: { mode: "off" }, lanBots: [bot] });
    const kept = readFileSync(join(home, "settings.json"), "utf8");
    expect(JSON.parse(kept).browser).toEqual({ proxy: { mode: "off", url: PROXY.url } });
    expect(kept).not.toContain("hunter2");
    const rows = (await app.request("settings.list", { computer: "Studio" })).result.computers[0].entries as { id: string; value: unknown }[];
    expect(["browser.proxy", "browser.proxyAddress", `bot:${bot}.lan`].map((id) => rows.find((e) => e.id === id)?.value)).toEqual(["off", PROXY.url, true]);
  });

  test("a change made while the pages' program was away reaches it when it is back, with no tab opened: its open pages are on the old settings", async () => {
    const { program, write } = await boot();
    const first = await program();
    write(PROXY);
    await until("the proxy", () => first.told().some((c) => c.proxy.mode === "explicit"));
    const bot = (await first.request("bot.create", { name: "Luna", model: "winter-test/calls" })).result.bot.id as string;
    first.close();
    // A phone or the other app changes them meanwhile.
    const other = await program([]);
    expect((await other.request("settings.set", { computer: "Studio", id: "browser.proxy", value: "off" })).error).toBeUndefined();
    expect((await other.request("bot.setUserLayer", { id: bot, patch: { lan: true } })).error).toBeUndefined();
    other.close();
    const back = await program();
    await until("the settings of now", () => back.told().length > 0);
    expect(back.told()).toEqual([{ proxy: { mode: "off" }, lanBots: [bot] }]);
    expect(back.asked.map((a) => a.method)).toEqual(["app.browser.configure"]);
  });

  test("a telling that failed is made again until the program takes it, with no tab opened", async () => {
    const { program, openTab, write } = await boot();
    const app = await program();
    await openTab(app, { kind: "session", session: "s_one" });
    const before = app.told().length;
    app.failing.times = 1;
    write(PROXY);
    await until("the second telling", () => app.told().length === before + 2);
    expect(app.told().slice(before)).toEqual([{ proxy: PROXY, lanBots: [] }, { proxy: PROXY, lanBots: [] }]);
    // Taken: it isn't told a third time.
    await Bun.sleep(1_500);
    expect(app.told().length).toBe(before + 2);
  });

  test("the program that comes back is told before its first tab; one from before these settings opens its tabs as it did", async () => {
    const { program, openTab, write } = await boot();
    const first = await program();
    write(PROXY);
    await until("the proxy", () => first.told().some((c) => c.proxy.mode === "explicit"));
    first.close();
    const again = await program();
    await openTab(again, { kind: "session", session: "s_one" });
    await openTab(again, { kind: "session", session: "s_one" }, "https://b.example/");
    expect(again.asked.map((a) => a.method)).toEqual(["app.browser.configure", "app.tab.open", "app.tab.open"]);
    expect(again.told()).toEqual([{ proxy: PROXY, lanBots: [] }]);
    again.close();
    const older = await program([APP_BROWSER_FEATURE]);
    await openTab(older, { kind: "session", session: "s_two" });
    expect(older.asked.map((a) => a.method)).toEqual(["app.tab.open"]);
  });

  test("a proxy in the file that can't be read, or one with a name and password, is no proxy, and the password is in no log", async () => {
    const lines: string[] = [];
    const said = console.error;
    console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    try {
      const { program, openTab, write, home } = await boot();
      const app = await program();
      write(PROXY);
      await until("the proxy", () => app.told().some((c) => c.proxy.mode === "explicit"));
      write({ mode: "explicit", url: "http://someone:hunter2@proxy.test:3128" });
      await until("no proxy", () => app.told().at(-1)?.proxy.mode === "off");
      // What can't be read, after one that can.
      for (const unreadable of [{ mode: "explicit", url: 3128 }, { mode: "sideways" }, "http://proxy.test:3128"]) {
        const before = app.told().length;
        write(PROXY);
        await until("the proxy again", () => app.told().length === before + 1);
        write(unreadable);
        await until("no proxy again", () => app.told().length === before + 2);
        expect(app.told().slice(-2).map((c) => c.proxy.mode)).toEqual(["explicit", "off"]);
      }
      await openTab(app, { kind: "session", session: "s_one" });
      expect(JSON.stringify(app.asked)).not.toContain("hunter2");
      let log = "";
      try { log = readFileSync(join(home, "logs", "daemon.log"), "utf8"); } catch { /* none is written here */ }
      expect(lines.join("\n") + log).not.toContain("hunter2");
    } finally { console.error = said; }
  });
});
