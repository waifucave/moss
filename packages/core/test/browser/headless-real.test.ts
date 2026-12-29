// The headless shell for real (spec §12.1, "Where no app runs"): the pinned build installed into a temp folder (or
// `MOSS_HEADLESS_DIR`, a CI cache), a bot's tab on a local fixture server, its pictures, the URL rule, the refused
// DevTools domains, the address policy through the real network filter (R13), a stream, a page's window, dialogs and
// permissions. Skipped unless MOSS_HEADLESS_TESTS=1. The headless shell opens no window, so it may run on a
// developer's machine; in CI it runs on all four OSes (on Linux with unprivileged user namespaces allowed for
// Chromium's sandbox, as the app's tests).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { connect, createServer as createNetServer, type AddressInfo } from "node:net";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BOT_POLICY, NetworkFilter, policyFor, type AddressPolicy } from "../../src/browser/network";
import { BrowserError, partitionFor } from "../../src/browser/policy";
import type { AppTabEvent, StreamChunk, TabOwner, TabView } from "../../src/browser/contract";
import { HeadlessBrowser, imageSize, launchHeadlessShell } from "../../src/browser/headless";
import { PublicPages } from "../../src/browser/public-page";
import { startBrowser } from "../../src/browser/daemon";
import type { BrowserEvent } from "../../src/browser/service";

const RUN = process.env.MOSS_HEADLESS_TESTS === "1";
/** One install folder for the whole file (CI's cache when it gives one): the second describe reuses the first's
 *  install instead of downloading the shell again. */
let sharedDir: string | undefined;
const SHARED_DIR = (): string => (sharedDir ??= process.env.MOSS_HEADLESS_DIR ?? mkdtempSync(join(tmpdir(), "moss-headless-")));
const T = 120_000;

/** A bot allowed loopback, so its tab can load the local fixture server: only the R13 checks use the real policies. */
const lab: TabOwner = { kind: "bot", bot: "lab" };
const alpha: TabOwner = { kind: "bot", bot: "alpha" };
const coding: TabOwner = { kind: "session", session: "sess_r13" };
let labPolicy: AddressPolicy = { loopback: true, privateNetworks: false, linkLocal: false };

describe.skipIf(!RUN)("the headless shell, for real", () => {
  const dir = SHARED_DIR();
  const events: AppTabEvent[] = [];
  const chunks: { stream: string; chunk: StreamChunk }[] = [];
  const names: string[] = [];
  const logs: string[] = [];
  const secret = join(mkdtempSync(join(tmpdir(), "moss-headless-file-")), "secret.txt");
  writeFileSync(secret, "FILE-MARKER-7f3a");
  let server: ReturnType<typeof Bun.serve>;
  let base = "";
  let network: NetworkFilter;
  let browser: HeadlessBrowser;
  let n = 0;

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/redirect") return new Response(null, { status: 302, headers: { location: pathToFileURL(secret).href } });
        if (url.pathname === "/frame") return html(`<title>Frame</title><iframe src="${pathToFileURL(secret).href}"></iframe><a id="a" href="${pathToFileURL(secret).href}">x</a>`);
        if (url.pathname === "/opener") return html(`<title>Opener</title><button id="b" onclick="window.open('/popup')">open</button>`);
        if (url.pathname === "/popup") return html(`<title>Popup</title><p>POPUP</p>`);
        return html(`<title>Fixture</title><p id="m">LOOPBACK-MARKER</p>`);
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    network = new NetworkFilter({
      lookup: async (host) => {
        names.push(host);
        return (await import("node:dns/promises")).lookup(host, { all: true, verbatim: true }).then((a) => a.map((x) => x.address));
      },
    });
    browser = new HeadlessBrowser({
      dir,
      computer: "Server",
      network,
      report: (e) => events.push(...e),
      streamData: (stream, chunk) => chunks.push({ stream, chunk }),
      policyFor: (owner) => (owner.kind === "bot" && owner.bot === "lab" ? labPolicy : policyFor(owner)),
      log: (l) => logs.push(l),
      newId: () => `pop_${++n}`,
      idleMs: 2_000,
    });
  });

  // The real headless browser's shutdown waits on its process: ci.yml's headless step runs a plain `bun test` (bun's 5 s default).
  afterAll(async () => {
    await browser?.shutdown();
    await network?.close();
    server?.stop(true);
  }, 30_000);

  async function waitFor<T>(what: string, get: () => T | undefined, ms = 20_000): Promise<T> {
    const until = Date.now() + ms;
    for (;;) {
      const v = get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}; logs: ${logs.slice(-5).join(" | ")}`);
      await Bun.sleep(50);
    }
  }

  const evaluate = async (id: string, expression: string): Promise<unknown> => {
    const r = (await browser.command(id, { kind: "cdp", method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })) as { result: { value?: unknown } };
    return r.result.value;
  };
  const lastView = (id: string): TabView | undefined => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.kind === "changed" && e.tab.id === id) return e.tab;
    }
    return undefined;
  };
  const loaded = (id: string, title: string) => waitFor(`${id} to load ${title}`, () => {
    const v = lastView(id);
    return v !== undefined && v.title === title && !v.loading ? v : undefined;
  });

  test("installs the pinned build, opens a bot's tab on the fixture, in the bot's own profile", async () => {
    const view = await browser.open({ id: "t1", owner: lab, url: `${base}/`, place: "headless" });
    expect(view).toMatchObject({ id: "t1", owner: lab, partition: partitionFor(lab), place: "headless", viewport: { width: 1280, height: 800 }, computer: "Server" });
    const done = await loaded("t1", "Fixture");
    expect(done.url).toBe(`${base}/`);
    expect(await evaluate("t1", "document.getElementById('m').textContent")).toBe("LOOPBACK-MARKER");
    expect(await evaluate("t1", "innerWidth + 'x' + innerHeight + '@' + devicePixelRatio")).toBe("1280x800@1");
    expect(existsSync(join(dir, "profiles", "bot-lab"))).toBe(true);
  }, T);

  test("a public page runs its script in a hidden tab and its own private request is refused", async () => {
    // Serve only the fixture's document and script, at the browser's normal request interception point
    // after it approves each. The script's fetch uses the actual proxy and the test's own resolver.
    const url = "https://concert.example/porto", script = "https://concert.example/app.js";
    const resources = new Map([
      [url, '<html><body><main></main><script src="/app.js"></script><img src="/poster"></body></html>'],
      [script, `fetch("https://inside.example/seats").then(() => "answered", () => "refused").then(result => {
        document.querySelector("main").innerHTML = "<h2>Tickets</h2><p>12 left</p><p>Inside " + result + "</p>";
      })`],
    ]);
    const asked: string[] = [], names: string[] = [], dialled: string[] = [];
    const net = new NetworkFilter({
      lookup: async (name) => { names.push(name); return ["10.0.0.4"]; },
      dial: (_port, ip) => { dialled.push(ip); throw new Error("no outside network in this test"); },
    });
    const host: HeadlessBrowser = new HeadlessBrowser({
      dir, computer: "Server", network: net, report: (events) => { for (const e of events) reader.report(e); },
      launch: async (spec) => {
        const c = await launchHeadlessShell(spec);
        const requests = new Map<unknown, string>();
        c.on(({ method, params }) => {
          if (method === "Fetch.requestPaused") requests.set(params.requestId, (params.request as { url: string }).url);
        });
        const send = c.send.bind(c);
        c.send = <T>(method: string, params?: Record<string, unknown>, session?: string, timeout?: number) => {
          const at = requests.get(params?.requestId);
          if (method === "Fetch.continueRequest" && at) {
            asked.push(at);
            const body = resources.get(at);
            if (body !== undefined) return send<T>("Fetch.fulfillRequest", {
              requestId: params!.requestId, responseCode: 200, body: Buffer.from(body).toString("base64"),
              responseHeaders: [{ name: "Content-Type", value: at === url ? "text/html" : "application/javascript" }],
            }, session, timeout);
          }
          return send<T>(method, params, session, timeout);
        };
        return c;
      },
    });
    const reader = new PublicPages({ app: () => host, newId: () => "reading", battery: async () => false });
    try {
      const read = await reader.read("moss/trigger-page", url, () => []);
      expect(read).toMatchObject({ status: 200, url, html: expect.stringContaining("<h2>Tickets</h2><p>12 left</p><p>Inside refused</p>") });
      expect(asked).not.toContain("https://concert.example/poster");
      expect(names).toContain("inside.example");
      expect(dialled).toEqual([]);
      expect(host.browserPids()).toEqual([]);
      // The signed reader gets the bot's own storage, and leaves its existing tab alone.
      const owner = { kind: "bot" as const, bot: "watcher" };
      resources.set(url, '<body><script>localStorage.setItem("seats","Balcony"); document.body.innerText="Saved"</script></body>');
      await host.open({ id: "original", owner, place: "headless" });
      const cdp = async (method: string, params: Record<string, unknown>) => host.command("original", { kind: "cdp", method, params });
      await cdp("Page.navigate", { url });
      const stored = async () => (await cdp("Runtime.evaluate", { expression: "localStorage.getItem('seats')", returnByValue: true }) as { result?: { value?: string } }).result?.value;
      for (let i = 0; i < 100 && await stored().catch(() => undefined) !== "Balcony"; i++) await Bun.sleep(50);
      expect(await stored()).toBe("Balcony");
      resources.set(url, '<body><h2>Tickets</h2><p data-area="rows"></p><script>document.querySelector("p").innerText=localStorage.getItem("seats")</script></body>');
      expect(await reader.read("moss/trigger-page", url, () => [], owner.bot)).toMatchObject({ status: 200, html: "<body><h2>Tickets</h2><p>Balcony</p></body>" });
      expect((await host.list()).map(t => t.id)).toEqual(["original"]);
      expect(await stored()).toBe("Balcony");
    } finally { reader.dispose(); await host.shutdown(); await net.close(); }
  }, T);

  test("screenshots are 1280×800 in each format", async () => {
    for (const format of ["png", "jpeg", "webp"] as const) {
      const shot = (await browser.command("t1", { kind: "screenshot", format })) as { data: string; width: number; height: number; format: string; takenAt: number };
      expect(shot).toMatchObject({ format, width: 1280, height: 800 });
      expect(imageSize(Buffer.from(shot.data, "base64"))).toEqual({ width: 1280, height: 800 });
    }
  }, T);

  test("a refused scheme never loads: not by DevTools, a redirect, a frame or a link", async () => {
    await expect(browser.command("t1", { kind: "navigate", url: pathToFileURL(secret).href })).rejects.toThrow();
    const nav = (await browser.command("t1", { kind: "cdp", method: "Page.navigate", params: { url: pathToFileURL(secret).href } })) as { errorText?: string };
    expect(nav.errorText).toBe("net::ERR_BLOCKED_BY_CLIENT");
    expect(String(await evaluate("t1", "document.documentElement.innerText"))).not.toContain("FILE-MARKER");
    await browser.command("t1", { kind: "cdp", method: "Page.navigate", params: { url: `${base}/redirect` } });
    await Bun.sleep(500);
    expect(String(await evaluate("t1", "location.href + document.documentElement.innerText"))).not.toContain("FILE-MARKER");
    await browser.command("t1", { kind: "navigate", url: `${base}/frame` });
    await loaded("t1", "Frame");
    await evaluate("t1", "document.getElementById('a').click()");
    await Bun.sleep(500);
    expect(String(await evaluate("t1", "location.href"))).not.toStartWith("file:");
    expect(logs.some((l) => l.includes("refused a file: request"))).toBe(true);
  }, T);

  test("Target, Browser and Storage are refused on the tab's session, and the browser stays up", async () => {
    for (const method of ["Target.getTargets", "Browser.close", "Storage.clearDataForOrigin", "Target.createTarget", "DOM.setFileInputFiles"]) {
      const err = await browser.command("t1", { kind: "cdp", method }).then(() => undefined, (e: unknown) => e);
      expect(err).toBeInstanceOf(BrowserError);
      expect((err as BrowserError).code).toBe("method_refused");
    }
    const shot = (await browser.command("t1", { kind: "screenshot", format: "jpeg" })) as { width: number };
    expect(shot.width).toBe(1280);
  }, T);

  test("R13: a bot's tab can't reach loopback through the filter, a coding session's can", async () => {
    const byName = `http://localhost:${server.port}/`;
    await browser.open({ id: "bot", owner: alpha, url: `${base}/`, place: "headless" });
    await waitFor("the bot's tab to settle", () => lastView("bot")?.loading === false && lastView("bot"));
    expect(String(await evaluate("bot", "document.documentElement.innerText"))).not.toContain("LOOPBACK-MARKER");
    await browser.command("bot", { kind: "navigate", url: byName });
    await Bun.sleep(300);
    await waitFor("the bot's tab to settle", () => lastView("bot")?.loading === false && lastView("bot"));
    expect(String(await evaluate("bot", "document.documentElement.innerText"))).not.toContain("LOOPBACK-MARKER");
    expect(policyFor(alpha)).toEqual(BOT_POLICY);

    await browser.open({ id: "code", owner: coding, url: `${base}/`, place: "headless" });
    await loaded("code", "Fixture");
    await browser.command("code", { kind: "navigate", url: byName });
    await waitFor("the session's tab by name", () => lastView("code")?.url === byName && !lastView("code")!.loading && lastView("code"));
    expect(await evaluate("code", "document.getElementById('m')?.textContent")).toBe("LOOPBACK-MARKER");
    expect(existsSync(join(dir, "profiles", partitionFor(coding).slice("persist:".length)))).toBe(true);
    // Nothing of the browser's own reached out: every name the filter was asked for is the fixture's.
    expect([...new Set(names)].filter((h) => h !== "localhost")).toEqual([]);
  }, T);

  test("a stream gives its config, then JPEG frames, and ends when stopped", async () => {
    await browser.command("t1", { kind: "navigate", url: `${base}/` });
    await loaded("t1", "Fixture");
    await browser.command("t1", { kind: "stream", stream: "s1", on: true, maxKbps: 4000 });
    await evaluate("t1", "document.body.style.background = 'rgb(200, 30, 30)'; new Promise((r) => requestAnimationFrame(() => r(1)))");
    const frame = await waitFor("a frame", () => chunks.find((c) => c.stream === "s1" && c.chunk.kind === "frame"));
    expect(chunks.find((c) => c.stream === "s1")!.chunk).toEqual({ kind: "config", codec: "jpeg", width: 1280, height: 800, codecString: "jpeg" });
    if (frame.chunk.kind !== "frame") throw new Error("not a frame");
    expect([frame.chunk.data[0], frame.chunk.data[1]]).toEqual([0xff, 0xd8]);
    expect(frame.chunk.key).toBe(true);
    expect(imageSize(frame.chunk.data)).toEqual({ width: 1280, height: 800 });
    // The frames never reach the API as DevTools events.
    expect(events.some((e) => e.kind === "cdp" && e.method === "Page.screencastFrame")).toBe(false);
    const before = chunks.length;
    await browser.command("t1", { kind: "stream-control", stream: "s1", keyframe: true, kbps: 600 });
    await waitFor("the key frame again", () => chunks.slice(before).find((c) => c.chunk.kind === "frame"));
    await browser.command("t1", { kind: "stream", stream: "s1", on: false });
    expect(chunks.at(-1)).toEqual({ stream: "s1", chunk: { kind: "ended", reason: "stopped" } });
  }, T);

  test("dialogs are answered at once, permissions are denied, and a page's window becomes a tab of the same bot", async () => {
    expect(await evaluate("t1", "alert('hi'); confirm('sure?') ? 'yes' : 'no'")).toBe("no");
    // The browser reports its events from a setImmediate batch (HeadlessBrowser.queue), which a slow runner can run after this
    // test's evaluate has already resolved: wait for the report, never read it at once. (A run that read it at once failed here,
    // and the next test, which needs the navigation this one makes to /opener, then timed out waiting for t1 to reopen.)
    await waitFor("the dialog's event", () => events.some((e) => e.kind === "cdp" && e.id === "t1" && e.method === "Page.javascriptDialogOpening") || undefined);
    for (const name of ["geolocation", "notifications", "camera", "microphone"]) {
      expect(await evaluate("t1", `navigator.permissions.query({ name: '${name}' }).then((s) => s.state)`)).toBe("denied");
    }
    await browser.command("t1", { kind: "navigate", url: `${base}/opener` });
    await loaded("t1", "Opener");
    await evaluate("t1", "window.open('/popup'); 1");
    const popup = await waitFor("the page's window as a tab", () => events.find((e): e is Extract<AppTabEvent, { kind: "changed" }> => e.kind === "changed" && e.tab.id.startsWith("pop_") && e.tab.title === "Popup"));
    expect(popup.tab.owner).toEqual(lab);
    expect(popup.tab.partition).toBe(partitionFor(lab));
    expect((await browser.list()).map((t) => t.id)).toContain(popup.tab.id);
    // The page closes its own window: closed by the page.
    await evaluate(popup.tab.id, "window.close(); 1");
    await waitFor("the window's close", () => events.find((e) => e.kind === "closed" && e.id === popup.tab.id && e.by === "page"));
  }, T);

  test("a changed policy restarts the profile with its new proxy, and its tabs reopen at their addresses", async () => {
    labPolicy = { ...BOT_POLICY };
    const reopened = await browser.refreshPolicies();
    expect(reopened).toContain("t1");
    await waitFor("t1 to reopen", () => lastView("t1")?.url === `${base}/opener` && !lastView("t1")!.loading && lastView("t1")).catch((e) => { throw new Error(`${e}; last: ${JSON.stringify(lastView("t1"))}`); });
    // Its new proxy is a bot's: the fixture on loopback no longer loads.
    expect(await evaluate("t1", "document.getElementById('b') === null")).toBe(true);
    await browser.command("t1", { kind: "close" });
    await waitFor("t1's close", () => events.find((e) => e.kind === "closed" && e.id === "t1" && e.by === "user"));
    expect((await browser.list()).map((t) => t.id)).not.toContain("t1");
  }, T);
});

describe.skipIf(!RUN)("a proxy that changes under an open page, for real", () => {
  test("a form or an order on its way is sent once: answered, it says so; never answered, it fails after a while; the page's next request goes the new way", async () => {
    // The shop is a public name, which the filter's dial and the proxy both join to this server: nothing leaves this machine.
    const PUBLIC = "93.184.216.34";
    const posts: string[] = [], direct: string[] = [], proxied: string[] = [];
    const shop = createServer((req, res) => {
      if (req.method === "POST") {
        posts.push(req.url!);
        req.resume();
        if (req.url !== "/hang") setTimeout(() => res.end("paid"), 2_000);
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end("<title>Shop</title><p>SHOP</p>");
    });
    const listen = (s: { listen(port: number, host: string, then: () => void): unknown; address(): unknown }) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
    const port = await listen(shop);
    const proxy = createNetServer((c) => {
      c.on("error", () => undefined);
      c.once("data", (d: Buffer) => {
        proxied.push(/^CONNECT (\S+)/.exec(d.toString("latin1"))?.[1] ?? "");
        const up = connect(port, "127.0.0.1", () => { c.write("HTTP/1.1 200 Connection established\r\n\r\n"); up.pipe(c); c.pipe(up); });
        up.on("error", () => c.destroy());
        c.on("close", () => up.destroy());
      });
    });
    const proxyPort = await listen(proxy);
    const network = new NetworkFilter({
      lookup: async (host) => (host === "shop.test" ? [PUBLIC] : []),
      dial: (p, ip) => { if (ip !== PUBLIC) return connect(p, ip); direct.push(`${ip}:${p}`); return connect(port, "127.0.0.1"); },
    });
    const events: AppTabEvent[] = [];
    const browser = new HeadlessBrowser({ dir: SHARED_DIR(), computer: "Server", network, report: (e) => events.push(...e), policyFor: (owner) => policyFor(owner), writeWaitMs: 4_000 });
    const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(50); if (!ok()) throw new Error(`timed out waiting for ${what}`); };
    const evaluate = async (expression: string): Promise<unknown> => ((await browser.command("order", { kind: "cdp", method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })) as { result: { value?: unknown } }).result.value;
    const through = { proxy: { mode: "explicit" as const, url: `http://127.0.0.1:${proxyPort}` }, lanBots: [] };
    const run = async (path: string) => {
      await browser.configure(through);
      await evaluate(`fetch("/warm", { cache: "no-store" }).then((r) => r.text()).then(() => 0)`);
      posts.length = 0;
      await evaluate(`fetch("${path}", { method: "POST", body: "order=1" }).then((r) => r.text(), () => "failed").then((t) => { window.said = t; }); window.said = ""`);
      await until("the order at the shop", () => posts.length > 0);
      const t0 = Date.now(), [was, asked] = [direct.length, proxied.length];
      await browser.configure({ proxy: { mode: "off" }, lanBots: [] });
      const said = await evaluate(`new Promise((r) => { const t = Date.now(), look = () => (window.said !== "" || Date.now() - t > 12000 ? r(window.said) : setTimeout(look, 50)); look(); })`);
      const took = Date.now() - t0;
      await Bun.sleep(1_500);
      const next = await evaluate(`fetch("/next", { cache: "no-store" }).then((r) => r.status, () => "failed")`);
      return { said, sent: [...posts], next, direct: direct.length > was, stillProxied: proxied.length - asked, inTime: took < 8_000 };
    };
    try {
      await browser.configure(through);
      await browser.open({ id: "order", owner: { kind: "bot", bot: "buyer" }, url: `http://shop.test:${port}/`, place: "headless" });
      await until("the shop's page", () => events.some((e) => e.kind === "changed" && e.tab.title === "Shop" && !e.tab.loading));
      const seen = { answered: await run("/pay"), never: await run("/hang") };
      console.log(`a proxy that changes under an order, ${process.platform}: ${JSON.stringify(seen)}`);
      expect(seen).toEqual({
        answered: { said: "paid", sent: ["/pay"], next: 200, direct: true, stillProxied: 0, inTime: true },
        never: { said: "failed", sent: ["/hang"], next: 200, direct: true, stillProxied: 0, inTime: true },
      });
    } finally {
      await browser.shutdown();
      await network.close();
      shop.closeAllConnections();
      shop.close();
      proxy.close();
    }
  }, T);
});

describe.skipIf(!RUN)("the daemon's browser where no app runs, for real", () => {
  test("startBrowser: the headless shell drives tabs through the service, and its filter takes only the shell's own connections", async () => {
    const dir = SHARED_DIR();
    const home = mkdtempSync(join(tmpdir(), "moss-daemon-browser-"));
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html(`<title>Daemon</title><p>DAEMON-MARKER</p>`) });
    const logs: string[] = [];
    const events: BrowserEvent[] = [];
    const browser = startBrowser({
      computer: "Server", home, headless: true, log: (l) => logs.push(l), emit: (e) => events.push(e),
      // The install the tests above made (or CI's cache); and a bot allowed loopback, for the fixture.
      headlessOptions: { dir, policyFor: (owner, lan) => (owner.kind === "bot" && owner.bot === "lab" ? { loopback: true, privateNetworks: false, linkLocal: false } : policyFor(owner, lan)) },
    });
    try {
      const tab = await browser.service.open({ kind: "user" }, { owner: lab, url: `http://127.0.0.1:${server.port}/` });
      // Wait on the condition, not a guess: the shell's own report that the page loaded (the filter's owner lookups
      // can take Windows seconds on a loaded runner). A DevTools call sent while the page is still committing can go
      // unanswered, so the page is read only once it has loaded, and a read that fails is tried again.
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline && !events.some((e) => e.type === "tab_changed" && e.tab.id === tab.id && e.tab.title === "Daemon" && !e.tab.loading)) await Bun.sleep(100);
      let text = "";
      while (Date.now() < deadline && !text.includes("DAEMON-MARKER")) {
        const r = (await browser.service.cdp({ kind: "user" }, tab.id, "Runtime.evaluate", { expression: "document.body ? document.body.innerText : ''", returnByValue: true }).catch(() => undefined)) as { result?: { value?: string } } | undefined;
        text = r?.result?.value ?? "";
        if (!text.includes("DAEMON-MARKER")) await Bun.sleep(250);
      }
      expect(`${text} ${JSON.stringify(events.filter((e) => e.type === "tab_changed").slice(-3))}`).toContain("DAEMON-MARKER");
      // This test's own process is not the shell's: its connection to the filter is closed unanswered.
      const ports = browser.filterPorts();
      expect(ports.length).toBeGreaterThanOrEqual(3);
      const answer = await new Promise<string>((resolve) => {
        const s = require("node:net").connect(ports[0], "127.0.0.1", () => s.write(Buffer.from([5, 1, 0])));
        // The same lookups decide this connection: it is answered or closed once they finish, however long that takes.
        const t = setTimeout(() => { s.destroy(); resolve("no answer"); }, 45_000);
        s.on("data", () => { clearTimeout(t); s.destroy(); resolve("answered"); });
        s.on("close", () => { clearTimeout(t); resolve("closed"); });
        s.on("error", () => { clearTimeout(t); resolve("closed"); });
      });
      expect(`${answer} ${logs.join(" | ")}`).toStartWith("closed");
    } finally {
      // Which way the filter told the shell's connections apart on this machine (Linux: /proc/<pid>/fd, or refused).
      console.log(`network filter, ${process.platform}: ${JSON.stringify(logs.filter((l) => /network filter/.test(l)))}`);
      await browser.shutdown();
      server.stop(true);
    }
  }, 300_000);
});

function html(body: string): Response {
  return new Response(`<!doctype html><meta charset="utf-8">${body}`, { headers: { "content-type": "text/html; charset=utf-8" } });
}
