// The browser module's logic that needs no Electron: the popup choice, the screen-reader switch, and that the app's
// mirror of lane B's contract matches the core's. The Electron side runs in CI only (`browser.test.ts`).
import { describe, expect, test } from "bun:test";
import * as appContract from "../src/main/browser/contract";
import { Writes } from "../src/main/browser/writes";
import { disabledFeatures, PORT_DRAWING } from "@waifucave/moss-app-release/chromium-features";
import { PageLoads } from "../src/main/browser/page-loads";
import { choosePopup, siteOf } from "../src/main/browser/popups";
import { parseGdbusBool, parseMacVoiceOver, parseWindowsTasklist, ScreenReaderSwitch, type ScreenReaderProbe } from "../src/main/browser/screen-reader";
import { DISABLED_FEATURES } from "../../../packages/core/src/browser/headless/flags";
import * as coreContract from "../../../packages/core/src/browser/contract";
import { CDP_DENIED_METHODS as CORE_DENIED_METHODS, partitionFor as corePartitionFor } from "../../../packages/core/src/browser/policy";

describe("the contract mirrors", () => {
  test("the app's and the core's copies of lane B's contract agree", () => {
    expect(appContract.AGENT_VIEWPORT).toEqual(coreContract.AGENT_VIEWPORT);
    expect([...appContract.CDP_ALLOWED_DOMAINS]).toEqual([...coreContract.CDP_ALLOWED_DOMAINS]);
    expect([...appContract.CDP_DENIED_DOMAINS]).toEqual([...coreContract.CDP_DENIED_DOMAINS]);
    expect([...appContract.BROWSER_REFUSED_SCHEMES]).toEqual([...coreContract.BROWSER_REFUSED_SCHEMES]);
    for (const url of ["https://a.b/", "file:///x", "about:blank", "about:config", "moss-ui://x", "chrome://gpu", "data:text/plain,x"]) {
      expect(appContract.isBrowserUrlAllowed(url)).toBe(coreContract.isBrowserUrlAllowed(url));
    }
    for (const m of ["Page.reload", "Target.getTargets", "Runtime.evaluate", "Tracing.start", "Browser.close"]) {
      expect(appContract.isCdpMethodAllowed(m)).toBe(coreContract.isCdpMethodAllowed(m));
    }
    // The methods refused inside allowed domains: the same list, refused on the tab's debugger too.
    expect([...appContract.CDP_DENIED_METHODS]).toEqual([...CORE_DENIED_METHODS]);
    for (const m of CORE_DENIED_METHODS) expect(appContract.isCdpCallAllowed(m)).toBe(false);
    expect(appContract.isCdpCallAllowed("Page.reload")).toBe(true);
    // A tab's site icon: the same rule, or the core refuses the app's whole report.
    expect(appContract.TAB_ICON_MAX).toBe(coreContract.TAB_ICON_MAX);
    expect([...appContract.TAB_ICON_TYPES]).toEqual([...coreContract.TAB_ICON_TYPES]);
    for (const icon of ["data:image/png;base64,iVBORw0K", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/vnd.microsoft.icon;base64,AAABAA==", "data:image/png;base64,", "data:text/html;base64,PGI+", "data:image/svg+xml,<svg/>", "https://a.b/i.png", `data:image/png;base64,${"A".repeat(16 * 1024)}`, 3]) {
      expect(appContract.isTabIcon(icon)).toBe(coreContract.isTabIcon(icon));
    }
    for (const owner of [{ kind: "user" }, { kind: "bot", bot: "alpha" }, { kind: "bot", bot: "pack/luna" }, { kind: "session", session: "sess_1" }, { kind: "session", session: "a:b.c-d" }, { kind: "plugin", plugin: "acme/tool" }] as const) {
      expect(appContract.partitionFor(owner)).toBe(corePartitionFor(owner));
    }
  });
});

test("on Windows the apps and the browser where no app runs start without Chromium's drawing of ports, which loses a connection now and then; what the command line turned off stays off", () => {
  expect(disabledFeatures("", "win32")).toBe(PORT_DRAWING);
  expect(disabledFeatures("Translate, MediaRouter", "win32")).toBe(`Translate,MediaRouter,${PORT_DRAWING}`);
  expect([disabledFeatures("", "darwin"), disabledFeatures("", "linux"), disabledFeatures("Translate", "linux")]).toEqual([undefined, undefined, "Translate"]);
  expect(DISABLED_FEATURES).toContain(PORT_DRAWING);
});

describe("a page the network filter never answered", () => {
  const CART = "http://shop.test/cart";
  test("is loaded once more, whichever way it wasn't answered; a second failure is the tab's", () => {
    for (const said of ["ERR_PROXY_CONNECTION_FAILED", "ERR_SOCKS_CONNECTION_FAILED"]) {
      const log: string[] = [], loads = new PageLoads((_url, word) => word, (l) => log.push(l));
      loads.asked("http://shop.test:80/cart");
      expect([loads.again(CART, said), loads.again(CART, said)]).toEqual([true, false]);
      expect(log).toEqual([`browser: a page didn't reach the network filter (${said}) and is loaded once more`]);
    }
  });
  test("not one the filter answered, one that failed further on, or one at an address the page sent it on to", () => {
    const refused = new PageLoads(() => "ERR_CONNECTION_REFUSED"), loads = new PageLoads((_url, word) => word);
    refused.asked(CART);
    loads.asked(CART);
    expect([refused.again(CART, "ERR_SOCKS_CONNECTION_FAILED"), loads.again(CART, "ERR_CONNECTION_RESET"), loads.again("http://pay.test/", "ERR_PROXY_CONNECTION_FAILED")]).toEqual([false, false, false]);
  });
  test("not once a page is there, still loading its pictures: a form it sends to its own address and that fails is said, not made again as a read", () => {
    const loads = new PageLoads((_url, word) => word);
    loads.asked(CART);
    loads.reached();
    expect(loads.again(CART, "ERR_PROXY_CONNECTION_FAILED")).toBe(false);
  });
  test("not once the load is over, and not one another page has taken the place of", () => {
    const loads = new PageLoads((_url, word) => word);
    loads.asked(CART)();
    expect(loads.again(CART, "ERR_PROXY_CONNECTION_FAILED")).toBe(false);
    const over = loads.asked(CART);
    loads.asked("http://news.test/");
    over();
    expect([loads.again(CART, "ERR_PROXY_CONNECTION_FAILED"), loads.again("http://news.test/", "ERR_PROXY_CONNECTION_FAILED")]).toEqual([false, true]);
  });
});

describe("a request that must go out only once, as the pages' connections change", () => {
  /** Old connections to these places; what ended is said in order, and what was given up. */
  const start = (places: string[], waitMs = 10_000, goneMs = 20) => {
    const writes = new Writes(), old = new Set(places), said: string[] = [];
    return {
      writes, said, old: () => [...old],
      began: (id: number, url: string, method = "POST", ends = true, page: unknown = id) => writes.began(id, method, url, () => { said.push(`given up ${id}`); if (ends) queueMicrotask(() => writes.over(id)); }, page),
      change: () => writes.settle((busy) => { for (const p of old) if (!busy(p)) { old.delete(p); said.push(`ended ${p}`); } return new Set(old); }, waitMs, goneMs),
    };
  };
  const [SHOP, CHAT] = ["shop.test:443", "chat.test:443"];

  test("only the connections to where one is on its way are kept; all others end at once, and a page's reads keep none", () => {
    const t = start([SHOP, CHAT]);
    t.began(1, "https://shop.test/pay");
    t.began(2, "https://chat.test/", "GET");
    t.change();
    expect(t.said).toEqual([`ended ${CHAT}`]);
    // One that begins after the change, to a place that is free, holds nothing.
    t.began(3, "https://chat.test/say");
    t.writes.answered(1);
    expect(t.old()).toEqual([SHOP]);
    t.writes.over(1);
    expect(t.said).toEqual([`ended ${CHAT}`, `ended ${SHOP}`]);
  });
  test("they end once it is over there: answered, failed, or sent on to a page that only reads or to another place", () => {
    const t = start([SHOP, CHAT]);
    t.began(1, "https://shop.test/pay");
    t.began(2, "https://shop.test/pay", "PUT");
    t.began(3, "https://chat.test/say", "DELETE");
    t.change();
    t.writes.over(1);
    expect(t.said).toEqual([]);
    t.began(2, "https://shop.test/thanks", "GET");
    expect(t.said).toEqual([`ended ${SHOP}`]);
    t.began(3, "https://elsewhere.test/say", "DELETE");
    expect(t.said).toEqual([`ended ${SHOP}`, `ended ${CHAT}`]);
  });
  test("after a while one with no answer is given up, before its connection ends; a long answer isn't waited for any more; one elsewhere is left alone", async () => {
    const t = start([SHOP, CHAT], 20);
    t.began(1, "https://shop.test/pay");
    t.began(2, "https://chat.test/say");
    t.began(3, "http://localhost:3000/build");
    t.change();
    t.writes.answered(2);
    expect(t.said).toEqual([]);
    await Bun.sleep(60);
    expect(t.said).toEqual([`ended ${CHAT}`, "given up 1", `ended ${SHOP}`]);
  });
  test("one begun since is not given up with it: it has as long, and its page's older one waits for it", async () => {
    // (Times with room between them: with 15 ms of it a pause of the machine let the first time run out before the second request.)
    const t = start([SHOP], 300);
    t.began(1, "https://shop.test/hang", "POST", true, "a");
    t.change();
    await Bun.sleep(150);
    t.began(2, "https://shop.test/pay", "POST", true, "b");
    await Bun.sleep(225);
    expect(t.said).toEqual(["given up 1"]);
    t.writes.over(2);
    expect(t.said).toEqual(["given up 1", `ended ${SHOP}`]);
    const same = start([SHOP], 300);
    same.began(1, "https://shop.test/hang", "POST", true, "a");
    same.change();
    await Bun.sleep(150);
    same.began(2, "https://shop.test/pay", "POST", true, "a");
    await Bun.sleep(225);
    expect(same.said).toEqual([]);
    same.writes.answered(2);
    same.writes.over(2);
    await Bun.sleep(5);
    expect(same.said).toEqual(["given up 1", `ended ${SHOP}`]);
  });
  test("however many come after one another, all old connections end after twice the time", async () => {
    const t = start([SHOP], 200, 50);
    t.began(1, "https://shop.test/a", "POST", false);
    t.change();
    await Bun.sleep(100);
    t.began(2, "https://shop.test/b", "POST", false);
    await Bun.sleep(450);
    expect(t.said).toEqual(["given up 1", "given up 2", `ended ${SHOP}`]);
  });
  test("one that can't be given up holds its connection no longer either", async () => {
    const t = start([SHOP], 20);
    t.began(1, "https://shop.test/pay", "POST", false);
    t.change();
    await Bun.sleep(80);
    expect(t.said).toEqual(["given up 1", `ended ${SHOP}`]);
  });
});

describe("a page's windows", () => {
  test("a site is the scheme and the last two labels; IPs and one-label hosts are their own", () => {
    expect(siteOf("https://accounts.example.com/x")).toBe("https://example.com");
    expect(siteOf("http://127.0.0.1:8080/a")).toBe("http://127.0.0.1");
    expect(siteOf("http://localhost:8080/a")).toBe("http://localhost");
    expect(siteOf("about:blank")).toBeUndefined();
  });

  test("cross-site stays offscreen; same-site is a real window while watched, else a new tab", () => {
    expect(choosePopup("https://shop.example/", "https://accounts.idp.example/", false)).toBe("offscreen-tab");
    expect(choosePopup("http://127.0.0.1:8080/", "http://localhost:8080/popup", false)).toBe("offscreen-tab");
    expect(choosePopup("https://a.example.com/", "https://b.example.com/popup", true)).toBe("real-window");
    expect(choosePopup("https://a.example.com/", "https://a.example.com/popup", false)).toBe("new-tab");
    // A blank opener (about:blank) can't be told apart: treated as same-site.
    expect(choosePopup("about:blank", "https://x.example/", false)).toBe("new-tab");
  });
});

describe("the screen-reader switch", () => {
  test("each OS's signal is read from its tool's output", () => {
    expect(parseMacVoiceOver("1\n")).toBe(true);
    expect(parseMacVoiceOver("0\n")).toBe(false);
    expect(parseMacVoiceOver("")).toBeUndefined();
    expect(parseWindowsTasklist('"explorer.exe","1","Console","1","10 K"\r\n"Narrator.exe","2","Console","1","9 K"\r\n')).toBe(true);
    expect(parseWindowsTasklist('"explorer.exe","1","Console","1","10 K"\r\n')).toBe(false);
    expect(parseWindowsTasklist('"nvda.exe","3","Console","1","9 K"')).toBe(true);
    expect(parseGdbusBool("(<true>,)\n")).toBe(true);
    expect(parseGdbusBool("(<false>,)\n")).toBe(false);
    expect(parseGdbusBool("Error: no bus")).toBeUndefined();
  });

  function electron(enabled: boolean) {
    const listeners: ((e: unknown, on: boolean) => void)[] = [];
    return {
      state: enabled,
      isAccessibilitySupportEnabled() { return this.state; },
      on(_event: "accessibility-support-changed", l: (e: unknown, on: boolean) => void) { listeners.push(l); return this; },
      fire(on: boolean) { this.state = on; for (const l of listeners) l({}, on); },
    };
  }
  const probe = (value: boolean | undefined): ScreenReaderProbe & { value: boolean | undefined } => ({ name: "test", value, async read() { return this.value; } });

  test("an OS signal that answers wins over Electron's state, which turns on for any assistive client", async () => {
    const os = probe(false);
    const s = new ScreenReaderSwitch({ electron: electron(true), probes: [os], pollMs: 60_000 });
    await s.start();
    expect(s.on).toBe(false);
    os.value = true;
    expect(await s.refresh()).toBe(true);
    s.stop();
  });

  test("with no OS signal, Electron's state decides, and its change event is heard", async () => {
    const e = electron(false);
    const changes: boolean[] = [];
    const s = new ScreenReaderSwitch({ electron: e, probes: [probe(undefined)], pollMs: 60_000, onChange: (on) => changes.push(on) });
    await s.start();
    expect(s.on).toBe(false);
    e.fire(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(s.on).toBe(true);
    expect(changes).toEqual([true]);
    s.stop();
  });

  test("an override fixes the answer", async () => {
    const s = new ScreenReaderSwitch({ electron: electron(false), probes: [probe(false)], override: true });
    await s.start();
    expect(s.on).toBe(true);
    s.stop();
  });
});
