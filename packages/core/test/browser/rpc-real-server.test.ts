import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_ERR, MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, type PluginState, type WritableSocket } from "@waifucave/moss-protocol";
import { startIpcServer } from "../../src/ipc/server";
import { createMossServer } from "../../src/ipc/moss";
import { MossTokens } from "../../src/auth/moss-tokens";
import { SessionStore } from "../../src/sessions/store";
import { FileSecretStore } from "../../src/auth/secret-store";
import { TokenAuthority } from "../../src/auth/tokens";
import { DaemonPair } from "../../src/platform/pair/policy";
import { resolveEndpoint } from "../../src/platform/transport";
import { grantsInForce } from "../../src/contracts/plugin-registry";
import type { PeerFacts } from "../../src/platform/caller-probe";
import { BrowserService } from "../../src/browser";
import { browserAppHandlers } from "../../src/browser/app-port";
import { browserRpcHandlers, hearsTabsOf } from "../../src/browser/rpc-handlers";
import { FakeApp } from "./fakes";
import { onDarwin } from "../helpers/darwin-only";

// The panel's `browser.*` calls over the daemon's real socket, the way its component's plugin layer makes them (role
// `layer`, `caller: { kind: "plugin", pluginId }`): through the role gate, the capability gate and the server's own
// dispatch, not a hand-built caller.

class Client {
  private decoder = new LineDecoder();
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();
  readonly fromDaemon: any[] = [];
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;
  private writer!: ConnWriter;
  static async connect(path: string): Promise<Client> {
    const c = new Client();
    c.socket = await Bun.connect({ unix: path, socket: {
      data(_s, chunk) {
        for (const line of c.decoder.push(chunk)) {
          const msg = JSON.parse(line);
          if (typeof msg.id === "number" && c.pending.has(msg.id)) { c.pending.get(msg.id)!(msg); c.pending.delete(msg.id); }
          else if (msg.method) {
            c.fromDaemon.push(msg);
            if (msg.method === "app.ping") c.writer.enqueue(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
          }
        }
      },
      drain() { c.writer.onDrain(); },
      close() {},
    } });
    c.writer = new ConnWriter(c.socket as unknown as WritableSocket);
    return c;
  }
  request(method: string, params?: unknown): Promise<any> {
    const id = this.nextId++;
    this.writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    return new Promise((r) => this.pending.set(id, r));
  }
  /** Several calls in one write, as a program that asks them at once sends them. */
  together(calls: { method: string; params: unknown }[]): Promise<any>[] {
    const ids = calls.map(() => this.nextId++);
    this.socket.write(Buffer.concat(calls.map((c, i) => Buffer.from(encodeLine({ jsonrpc: "2.0", id: ids[i]!, ...c })))));
    return ids.map((id) => new Promise((r) => this.pending.set(id, r)));
  }
  hello(role: string, token: string, extra: Record<string, unknown> = {}): Promise<any> {
    return this.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role, token, clientName: `test-${role}`, ...extra });
  }
  close(): void { this.socket.end(); }
}

const outside: PeerFacts = { pid: 4242, ancestors: [1], probe: { sandboxedMac: false, inHostNamespacesLinux: true, tokenRestrictedWin: false, appContainerWin: false }, floor: "outside-floor" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!onDarwin)("the MOSS Browser panel's calls over the real socket", () => {
  let stop: (() => void) | undefined;
  afterEach(() => { stop?.(); stop = undefined; });

  async function boot() {
    const rec = (source: string, granted: string[]) => ({ enabled: true, state: "running" as PluginState, granted, source });
    const records: Record<string, any> = {
      "moss/browser-view": rec("bundled", ["browser"]),
      "moss/other": rec("bundled", []),
      "acme/panel": rec("user", ["browser"]),
      "bare": rec("user", []),
    };
    // F5: by capability, never by a plugin's id.
    const holds = (id: string) => grantsInForce(records[id]).includes("browser");
    const home = mkdtempSync(join(tmpdir(), "moss-browser-rpc-"));
    const store = new SessionStore(home);
    mkdirSync(join(home, "run"), { recursive: true });
    const socketPath = resolveEndpoint(join(home, "run")).path;
    const authority = new TokenAuthority(new FileSecretStore(join(home, "secrets.json")));
    await authority.ensureTokens();
    const appToken = "a".repeat(43);
    const tokens = new MossTokens({ appToken, verifyCli: (t) => authority.verify("harness", t) });
    const pair = new DaemonPair({
      now: () => Date.now(), after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
      startApp: async () => "started", stopDaemon: () => {}, tellAppQuit: () => {},
    }, { desktop: true, graceMs: 60_000 });
    const app = new FakeApp();
    const service = new BrowserService({ computer: "Studio", app: () => app });
    const moss = createMossServer({
      tokens, processes: new (await import("../../src/auth/moss-caller")).SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32), pair, appToken, appPeer: "none",
      pluginCapabilities: (id: string) => grantsInForce(records[id]),
      hostPidOf: () => undefined, linkPid: () => 4242, probe: () => outside,
      handlers: { ...browserRpcHandlers(() => service, holds), ...browserAppHandlers(() => service) },
    });
    const server = startIpcServer({ socketPath, serverVersion: "test", tokens: authority, store, mossConnections: moss });
    stop = () => { moss.dispose(); pair.dispose(); server.stop(); store.close(); };
    const appClient = await Client.connect(socketPath);
    await appClient.hello("app", appToken);
    const layerOf = async (pluginId: string) => {
      const { token } = (await appClient.request("layer.token", { pluginId })).result;
      const c = await Client.connect(socketPath);
      await c.hello("layer", token, { pluginId });
      return c;
    };
    return { app, service, moss, appClient, layerOf, holds };
  }

  test("the bundled panel's layer lists and shows a bot's tab and takes it back; the app does too", async () => {
    const b = await boot();
    const botTab = await b.service.open({ kind: "user" }, { owner: { kind: "bot", bot: "alpha" }, url: "https://example.com/" });
    const panel = await b.layerOf("moss/browser-view");
    const listed = await panel.request("browser.tabs", { owner: { kind: "bot", bot: "alpha" } });
    expect(listed.result.tabs.map((t: { id: string }) => t.id)).toEqual([botTab.id]);
    const shown = await panel.request("browser.show", { id: botTab.id, view: "browser", viewport: { width: 800, height: 600 } });
    expect(shown.result.tab).toMatchObject({ place: "shown", view: "browser" });
    expect((await panel.request("browser.hide", { id: botTab.id })).result.tab).toMatchObject({ place: "headless" });
    // DevTools from the panel passes only the Browser's nine methods and the device preview's three.
    const cdp = await panel.request("browser.cdp", { id: botTab.id, method: "Network.getAllCookies" });
    expect(cdp.error?.data).toMatchObject({ code: "method_refused" });
    expect((await panel.request("browser.cdp", { id: botTab.id, method: "Emulation.setTouchEmulationEnabled", params: { enabled: true, maxTouchPoints: 5 } })).error).toBeUndefined();
    for (const method of ["Emulation.setDeviceMetricsOverride", "Emulation.setGeolocationOverride"]) {
      expect((await panel.request("browser.cdp", { id: botTab.id, method, params: {} })).error?.data).toMatchObject({ code: "method_refused" });
    }
    expect((await b.appClient.request("browser.tabs", {})).result.tabs.length).toBe(1);
    panel.close();
  });

  test("what the app reports last is what a tab is: a page that finished loading while a call before its reports was still out", async () => {
    const b = await boot();
    const tab = await b.service.open({ kind: "user" }, { owner: { kind: "user" }, url: "https://example.com/" });
    // A picture that takes a while, asked in the same breath as the report that the page loads; that it has loaded comes on its own.
    const command = b.app.command.bind(b.app);
    let drawn = (): void => {};
    b.app.command = async (id, c) => { if (c.kind === "screenshot") await new Promise<void>((r) => { drawn = r; }); return command(id, c); };
    const says = (loading: boolean) => ({ method: "browser.report", params: { events: [{ kind: "changed", tab: { ...tab, loading } }] } });
    const picture = b.appClient.together([{ method: "browser.screenshot", params: { id: tab.id } }, says(true)]);
    await wait(100);
    await b.appClient.together([says(false)])[0];
    drawn();
    await Promise.all(picture);
    expect(b.service.tabs({ kind: "user" })[0]?.loading).toBe(false);
  });

  test("a component holding browser gives a held tab back (browser.giveBack); one without it is refused, and the call never takes a tab, and a tab that isn't there says so", async () => {
    const b = await boot();
    const botTab = await b.service.open({ kind: "user" }, { owner: { kind: "bot", bot: "alpha" }, url: "https://example.com/" });
    b.service.hold(botTab.id, true);
    expect(b.service.tabs({ kind: "user" })[0]?.heldByUser).toBe(true);
    const panel = await b.layerOf("moss/browser-view");
    expect((await panel.request("browser.giveBack", { id: botTab.id })).result).toEqual({ ok: true });
    expect(b.service.tabs({ kind: "user" })[0]?.heldByUser).toBe(false);
    const none = await panel.request("browser.giveBack", { id: "tab_none" });
    expect(none.error?.data).toMatchObject({ code: "no_tab" });
    // A plugin that doesn't hold browser, and a third party that does: only the capability decides, never an id.
    b.service.hold(botTab.id, true);
    for (const id of ["moss/other", "bare"]) {
      const c = await b.layerOf(id);
      const r = await c.request("browser.giveBack", { id: botTab.id });
      expect([id, r.error?.code === MOSS_ERR.ROLE_REFUSED || r.error?.code === MOSS_ERR.CAPABILITY_REFUSED]).toEqual([id, true]);
      c.close();
    }
    expect(b.service.tabs({ kind: "user" })[0]?.heldByUser).toBe(true);
    const acme = await b.layerOf("acme/panel");
    expect((await acme.request("browser.giveBack", { id: botTab.id })).result).toEqual({ ok: true });
    expect(b.service.tabs({ kind: "user" })[0]?.heldByUser).toBe(false);
    // Giving back a tab nobody holds takes nothing.
    expect((await panel.request("browser.giveBack", { id: botTab.id })).result).toEqual({ ok: true });
    expect(b.service.tabs({ kind: "user" })[0]?.heldByUser).toBe(false);
    panel.close(); acme.close();
  });

  test("F5: a third-party component holding browser is a live view (the person's tabs); a plugin without it is refused", async () => {
    const b = await boot();
    const botTab = await b.service.open({ kind: "user" }, { owner: { kind: "bot", bot: "alpha" }, url: "https://example.com/" });
    const acme = await b.layerOf("acme/panel");
    expect((await acme.request("browser.tabs", {})).result.tabs.map((t: { id: string }) => t.id)).toEqual([botTab.id]);
    expect((await acme.request("browser.show", { id: botTab.id, view: "browser", viewport: { width: 800, height: 600 } })).result.tab).toMatchObject({ place: "shown" });
    acme.close();
    for (const id of ["moss/other", "bare"]) {
      const c = await b.layerOf(id);
      const r = await c.request("browser.tabs", {});
      expect([id, r.error?.code === MOSS_ERR.ROLE_REFUSED || r.error?.code === MOSS_ERR.CAPABILITY_REFUSED]).toEqual([id, true]);
      c.close();
    }
  });

  test("tab_changed reaches the app and the layers of plugins holding browser once each subscribed, and no other plugin's layer", async () => {
    const b = await boot();
    const panel = await b.layerOf("moss/browser-view");
    const other = await b.layerOf("moss/other");
    for (const c of [panel, other, b.appClient]) await c.request("events.subscribe", { areas: ["browser"] });
    const tab = { id: "tab_1", computer: "Studio", owner: { kind: "bot", bot: "alpha" }, partition: "persist:bot-alpha", url: "https://example.com/", title: "", place: "headless", viewport: { width: 1280, height: 800 }, loading: false, heldByUser: false };
    const sent = b.moss.coreEvent({ type: "tab_changed", tab } as never, { to: hearsTabsOf(b.holds) });
    await wait(100);
    const heard = (c: Client) => c.fromDaemon.filter((m) => m.method === "core.event" && m.params?.type === "tab_changed").length;
    expect([heard(panel), heard(other), heard(b.appClient)]).toEqual([1, 0, 1]);
    expect(sent).toBe(2);
    panel.close(); other.close();
  });
});
