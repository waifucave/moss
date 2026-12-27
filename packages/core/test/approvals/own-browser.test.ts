// Connecting the person's own browser (browser/own-browser.ts): what the press puts in place and what taking it back removes, always in a
// made-up home; the cards that lead there; and that none of it shows until the extension is in the stores.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitOptions, type Card } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { BlockedQuestion, BrowserChoice, BusyQuestion } from "../../src/approvals/browser-choice";
import { BROWSERS, EXTENSION_ORIGINS, HOST_NAME, OwnBrowser, browserOfApp, connectionSaid, fileOwnBrowserStore, launcherText, openskyPicture, storePage, type OwnBrowserOptions } from "../../src/browser/own-browser";
import { isOpenskyRow } from "../../src/approvals/opensky-rows";
import { FakeClock } from "../../src/contracts/fakes/clock";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-own-")); temps.push(d); return d; };
const PROGRAM = { bun: "/Applications/MOSS.app/daemon/moss-plugin-bun", script: "/opt/sky/runtime/src/browser/native-host.mjs", socket: "/home/data/browser.sock" };
const CHROME = "com.google.Chrome";
/** The person's registry in memory: its keys and their default values. */
function keys(...there: string[]) {
  const at = new Map<string, string>(there.map((k) => [k, ""]));
  return { at, has: (k: string) => at.has(k), set: (k: string, text: string) => { at.set(k, text); return true; }, remove: (k: string) => { at.delete(k); } };
}

function world(o: Partial<OwnBrowserOptions> & { browsers?: string[] } = {}) {
  const home = temp(), mossHome = join(home, ".moss");
  const platform = o.platform ?? "darwin";
  const under = platform === "darwin" ? join(home, "Library", "Application Support") : join(home, ".config");
  for (const b of o.browsers ?? ["Google/Chrome", "Microsoft Edge"]) mkdirSync(join(under, b), { recursive: true });
  const opened: string[][] = [], asked: unknown[] = [], changes: boolean[] = [];
  const own = new OwnBrowser({
    stage: "published", platform, home, mossHome, store: fileOwnBrowserStore(mossHome), program: async () => PROGRAM,
    registry: keys(), open: (argv) => void opened.push(argv), connected: (yes) => void changes.push(yes), ...o,
  });
  const ask = async (_method: string, params: Record<string, unknown>) => { asked.push(params); return { version: 1, open: params.open, connected: false, extension: null, browser: null }; };
  const manifest = (dir: string) => join(under, dir, "NativeMessagingHosts", `${HOST_NAME}.json`);
  return { own, home, mossHome, opened, asked, ask, changes, manifest };
}
test("OpenSky's own rows wear its logo, from the plugin's own folder on every system; none where it isn't there or isn't a small picture", async () => {
  for (const name of ["opensky", "opensky-browser"]) {
    const folder = join(import.meta.dir, "../../../../plugins/moss/plugins", name), manifest = JSON.parse(readFileSync(join(folder, "moss.json"), "utf8"));
    expect(await openskyPicture({ folder, manifest })).toBe(readFileSync(join(folder, "assets", "icon.png")).toString("base64"));
  }
  const folder = temp();
  writeFileSync(join(folder, "words.png"), "no picture");
  for (const icon of [undefined, "words.png", "gone.png"]) expect(await openskyPicture({ folder, manifest: { icon } })).toBeNull();
  expect(await openskyPicture(undefined)).toBeNull();
});

const OPEN = { open: true, connected: false, extension: null, browser: null };
const CLOSED = { ...OPEN, open: false };

describe("connecting the person's own browser", () => {
  test("nothing is put anywhere, and no door opens, before their press", async () => {
    const w = world();
    await w.own.start();
    w.own.heard(CLOSED, w.ask);
    expect(await w.own.state()).toMatchObject({ on: false, connected: false, browser: { key: "chrome" } });
    expect([existsSync(w.own.launcher), existsSync(w.manifest("Google/Chrome")), w.asked, w.opened]).toEqual([false, false, [], []]);
  });

  test("the press does all that can be done from here, for the browsers that are here, and opens the extension's page", async () => {
    const w = world();
    w.own.heard(CLOSED, w.ask);
    expect((await w.own.connect(CHROME)).name).toBe("Chrome");
    for (const b of ["Google/Chrome", "Microsoft Edge"]) expect(JSON.parse(readFileSync(w.manifest(b), "utf8"))).toMatchObject({ name: HOST_NAME, type: "stdio", path: w.own.launcher, allowed_origins: EXTENSION_ORIGINS });
    expect(existsSync(join(w.home, "Library", "Application Support", "Chromium"))).toBe(false);
    const launcher = readFileSync(w.own.launcher, "utf8");
    for (const part of [PROGRAM.bun, PROGRAM.script, PROGRAM.socket]) expect(launcher).toContain(`'${part}'`);
    expect(statSync(w.own.launcher).mode & 0o111).toBe(0o111);
    expect(w.asked).toEqual([{ open: true }]);
    expect(w.opened).toEqual([["open", "-b", CHROME, storePage({ key: "chrome" })]]);
    expect(await w.own.state()).toMatchObject({ on: true, connected: false });
  });

  test("OpenSky doesn't run until it is needed: the press starts it, and one that ended is started again", async () => {
    let woken = 0;
    const w: ReturnType<typeof world> = world({ wake: async () => { woken++; w.own.heard(CLOSED, w.ask); } });
    expect([w.own.on, woken]).toEqual([false, 0]);
    await w.own.connect(CHROME);
    expect([w.own.on, woken, (w.asked.at(-1) as { open: boolean }).open]).toEqual([true, 1, true]);
    w.own.heard({ ...OPEN, connected: true }, w.ask);
    await w.own.connect(CHROME);
    expect(woken).toBe(1);
    w.own.gone();
    expect([w.own.connected, w.changes]).toEqual([false, [true, false]]);
    await w.own.connect(CHROME);
    expect(woken).toBe(2);
    await w.own.disconnect();
    expect(w.own.on).toBe(false);
  });

  test("after a new start of the engine or of OpenSky it is still connected, and the file names this build", async () => {
    const w = world();
    await w.own.connect(CHROME);
    const later = new OwnBrowser({
      stage: "published", platform: "darwin", home: w.home, mossHome: w.mossHome, store: fileOwnBrowserStore(w.mossHome), program: async () => ({ ...PROGRAM, bun: "/new/moss-plugin-bun" }),
      registry: keys(), open: () => { throw new Error("no page is opened by itself"); }, connected: (yes) => void w.changes.push(yes),
    });
    await later.start();
    expect(readFileSync(w.own.launcher, "utf8")).toContain("'/new/moss-plugin-bun'");
    later.heard(CLOSED, w.ask);
    await Bun.sleep(0);
    expect(w.asked).toEqual([{ open: true }]);
    later.heard({ ...OPEN, connected: true, extension: "1.3.0", browser: "chrome" }, w.ask);
    expect(w.changes).toEqual([true]);
    expect(await later.state()).toMatchObject({ on: true, connected: true });
  });

  test("taken back: the door closes and what was put there goes; another program's file of that name stays", async () => {
    const w = world();
    w.own.heard(CLOSED, w.ask);
    await w.own.connect();
    writeFileSync(w.manifest("Microsoft Edge"), "{}\n");
    await w.own.disconnect();
    expect(w.asked).toEqual([{ open: true }, { open: false }]);
    expect([existsSync(w.manifest("Google/Chrome")), existsSync(w.manifest("Microsoft Edge")), existsSync(w.own.launcher)]).toEqual([false, true, false]);
    expect(await w.own.state()).toMatchObject({ on: false, connected: false });
  });

  test("Linux and Windows: their own places and ways to open the page", async () => {
    const l = world({ platform: "linux", browsers: ["google-chrome"] });
    await l.own.connect("google-chrome");
    expect(existsSync(l.manifest("google-chrome"))).toBe(true);
    expect(l.opened).toEqual([["google-chrome", storePage({ key: "chrome" })]]);
    const text = launcherText({ bun: "C:\\MOSS\\moss-plugin-bun.exe", script: "C:\\sky\\src\\browser\\native-host.mjs", socket: "C:\\data\\browser.sock" }, "win32");
    expect(text).toContain('set "OPENSKY_BROWSER_SOCKET=C:\\data\\browser.sock"\r\n');
    expect(text).toContain('"C:\\MOSS\\moss-plugin-bun.exe" --no-install --no-env-file "C:\\sky\\src\\browser\\native-host.mjs" %*');
  });

  test("Windows: which browsers are here is read from the person's registry keys", async () => {
    const edge = "Software\\Microsoft\\Edge", brave = "Software\\BraveSoftware\\Brave-Browser";
    const none = world({ platform: "win32" });
    expect(await none.own.state()).toBeUndefined();
    await expect(none.own.connect()).rejects.toThrow("There is no Chrome, Edge or Brave");

    const registry = keys(brave, edge);
    const w = world({ platform: "win32", registry });
    expect((await w.own.here()).map((b) => b.key)).toEqual(["edge", "brave"]);
    expect(await w.own.state()).toMatchObject({ browser: { key: "edge" }, on: false });
  });

  test("the browsers it knows, by the id of an app on each system", () => {
    expect([CHROME, "/opt/google/chrome/google-chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "com.microsoft.edgemac", "com.apple.Safari", "firefox"].map((id) => browserOfApp(id)?.key)).toEqual(["chrome", "chrome", "chrome", "edge", undefined, undefined]);
    expect(new Set(BROWSERS.map((b) => b.key)).size).toBe(BROWSERS.length);
    expect(connectionSaid({ version: 1, id: "x", name: "y", session: "s" })).toBeUndefined();
  });

  test("while the extension isn't in the stores there is nothing to see or press", async () => {
    const w = world({ stage: "none" });
    expect(await w.own.state()).toBeUndefined();
    expect([w.own.shown, w.own.offers(CHROME), w.own.takeOffer(CHROME)]).toEqual([false, false, false]);
    await expect(w.own.connect()).rejects.toThrow("isn't available yet");
    expect(existsSync(w.own.launcher)).toBe(false);
  });
});

describe("the cards that lead there", () => {
  function talk(stage: OwnBrowserOptions["stage"] = "published") {
    const w = world({ stage });
    const cards: Card[] = [], told: string[] = [];
    let gone = 0;
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
    broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else gone++; });
    const choice = new BrowserChoice({ broker: () => broker, computer: () => "Studio", readOnly: () => false, tell: (_s, t) => void told.push(t), screen: () => undefined, own: w.own });
    const press = async (id: string) => {
      const card = cards.at(-1)!;
      expect(await broker.answer(card.id, { optionId: id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
      for (let i = 0; i < 100 && w.opened.length === 0; i++) await Bun.sleep(2);
      await Bun.sleep(5);
    };
    const seen = () => { const c = cards.at(-1)!; const { shown, more } = splitOptions(c.options); return [c.fields.title, c.fields.reason, shown.map((x) => x.label), more.map((x) => x.label)].map((x) => (typeof x === "object" && "text" in x ? x.text : x)); };
    const said = { version: 1, id: CHROME, name: "Google Chrome", system: "mac", action: "", session: "s_alpha" };
    return { ...w, cards, told, choice, press, seen, said, gone: () => gone };
  }
  const who = { session: "s_alpha", bot: "alpha", waits: false };

  test("an agent stopped because they were using Chrome: the offer comes once, the next card says what is left, and it goes on by itself", async () => {
    const w = talk();
    expect(w.choice.busy(BusyQuestion.parse({ ...w.said, kind: "busy" }), who, true)).toBe("accept");
    await Bun.sleep(5);
    expect(w.seen()).toEqual(["Let agents work in Chrome behind your windows?", "They get tabs of their own and leave yours alone. It adds OpenSky for Chrome.", ["Connect Chrome", "Not now"], []]);
    // The card has the logo, whose row the devices ask the engine for (`settings.icon`), as OpenSky's own rows in Settings do.
    expect([w.cards.at(-1)!.accessRow, isOpenskyRow(w.cards.at(-1)!.accessRow!)]).toEqual(["opensky:connect", true]);
    await w.press("connect");
    expect(w.cards.at(-1)!.accessRow).toBe("opensky:connect");
    expect(w.seen()).toEqual(["Add OpenSky for Chrome", "Google Chrome shows its page now. Everything goes on by itself once it is added.", ["Show the page again", "Use MOSS's browser"], ["Not now"]]);
    await w.press("page");
    // (The page is opened beside the answer to the press.)
    for (let i = 0; i < 400 && w.opened.length < 2; i++) await Bun.sleep(5);
    expect(w.opened.length).toBe(2);
    w.choice.connected();
    expect(w.told).toEqual([expect.stringMatching(/^Google Chrome is connected now\..*cua\.browsers\.get\("extension"\)/)]);
    expect(w.gone()).toBe(w.cards.length);
    // It waits no longer for them to stop.
    w.choice.free({ id: CHROME, name: "Google Chrome", session: "s_alpha" });
    expect(w.told.length).toBe(1);

    const before = w.cards.length;
    w.choice.busy(BusyQuestion.parse({ ...w.said, kind: "busy", session: "s_beta" }), { ...who, session: "s_beta" }, true);
    await Bun.sleep(5);
    expect(w.cards.length).toBe(before);
  });

  test("where Chrome can't be used as an app at all, connecting it is the first button and MOSS's browser the second", async () => {
    const w = talk();
    expect(await w.choice.blocked(BlockedQuestion.parse({ ...w.said, kind: "blocked", why: "unavailable" }), who)).toBe("cancel");
    expect(w.seen()).toEqual(["Connect Chrome to MOSS?", "In this desktop session your agents can only use it through OpenSky for Chrome.", ["Connect Chrome", "Use MOSS's browser"], ["Not now"]]);
  });

  test("while the stores review it: the switch in Settings works and says so, and no card offers it", async () => {
    const w = world({ stage: "review" });
    w.own.heard(CLOSED, w.ask);
    expect([w.own.shown, w.own.offers(CHROME), w.own.takeOffer(CHROME)]).toEqual([true, false, false]);
    await w.own.connect();
    expect(w.opened.length).toBe(1);
    expect(await w.own.state()).toMatchObject({ on: true, review: true });
  });

  test("not in the stores yet: the cards are the ones without it", async () => {
    const w = talk("none");
    w.choice.busy(BusyQuestion.parse({ ...w.said, kind: "busy" }), who, true);
    await Bun.sleep(5);
    expect(w.cards).toEqual([]);
    await w.choice.blocked(BlockedQuestion.parse({ ...w.said, kind: "blocked", why: "unavailable" }), who);
    expect(w.seen()[2]).toEqual(["Use MOSS's browser", "Not now"]);
  });
});
