// A watched page, on a clock and a site of the test's own: one change wakes its routine once, the same text never.
import { describe, expect, test } from "bun:test";
import type { NetApi } from "@waifucave/moss-plugin-sdk";
import { PageWatch, PAGES_MAX, type Kept } from "../src/watch";

const MIN = 60_000, HOUR = 60 * MIN, URL_ = "https://tickets.example/porto";
type Answer = (() => string) | string | { status: number; headers?: Record<string, string>; to?: string; type?: string } | Error;

function world(first: Answer, over: { kept?: Record<string, Kept>; page?: NetApi["page"] } = {}) {
  let now = Date.UTC(2026, 11, 26, 12), timers: { at: number; fn: () => void }[] = [];
  const pages = new Map<string, Answer>([[URL_, first]]), asked: { url: string; headers: Record<string, string> }[] = [], fired: { routine: string; text: string }[] = [];
  let store = over.kept ?? {}, refuse: Error | undefined;
  const make = () => new PageWatch({
    page: over.page,
    now: () => now,
    after: (ms, fn) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
    fetch: async (url, init) => {
      asked.push({ url, headers: init.headers });
      const given = pages.get(url) ?? "", a = typeof given === "function" ? given() : given;
      if (a instanceof Error) throw a;
      if (typeof a !== "string") { const r = new Response(a.status === 304 ? null : "x", { status: a.status, headers: { "content-type": a.type ?? "text/html", ...a.headers } }); if (a.to !== undefined) Object.defineProperty(r, "url", { value: a.to }); return r; }
      return new Response(`<html><body>${a}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
    fire: async (routine, text) => { if (refuse !== undefined) throw refuse; fired.push({ routine, text }); },
    kept: { read: () => structuredClone(store), write: (all) => { store = structuredClone(all); } },
  });
  let watch = make();
  const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 1)); };
  const pass = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await settle();
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      timers = timers.filter((t) => t !== due); now = Math.max(now, due.at); due.fn();
    }
    now = end; await settle();
  };
  return {
    get watch() { return watch; }, pages, asked, fired, pass,
    says: (a: Answer, url = URL_) => pages.set(url, a),
    refuse: (e: Error | undefined) => { refuse = e; },
    again: () => { watch.close(); timers = []; watch = make(); },
    store: () => store,
  };
}
const page = (tickets: string, more = "") => `<nav><a href="/">Home</a> <a href="/x">Tickets</a></nav><h1>Porto, 14 March</h1><p>Doors open at eight.</p><h2>Tickets</h2><p>${tickets}</p><h2>How to get there</h2><p>Tram 1.${more}</p><footer>12 visitors</footer>`;
const FIELDS = { url: URL_, part: "Tickets" };

describe("the routine bot’s browser", () => {
  const fields = { ...FIELDS, browser: "bot" };
  const alpha = { id: "one", bot: "alpha" }, beta = { id: "two", bot: "beta" };
  test("the public page and two bots at the same address keep separate readings", async () => {
    const ids: string[] = [];
    const w = world(page("Public"), { page: async (url, id) => {
      ids.push(id!);
      return { status: 200, url, html: page(id === "one" ? "Balcony" : "Stalls") };
    } });
    await expect(w.watch.check(fields)).rejects.toThrow("isn't available");
    await expect(w.watch.check({ ...FIELDS, browser: "yes" }, alpha)).rejects.toThrow("Use bot for the bot’s browser sign-in, or leave the field empty.");
    expect((await w.watch.check(fields, alpha)).says).toContain("Balcony");
    expect((await w.watch.check(fields, beta)).says).toContain("Stalls");
    expect(w.watch.arm("a", fields, alpha).summary).toContain("30 minutes with the bot’s sign-in");
    w.watch.arm("b", fields, beta);
    w.watch.arm("c", FIELDS);
    await w.pass(MIN);
    expect(ids).toEqual(["one", "two"]);
    expect(w.store().a).toMatchObject({ bot: "alpha", text: "## Tickets\nBalcony" });
    expect(w.store().b).toMatchObject({ bot: "beta", text: "## Tickets\nStalls" });
    expect(w.store().c?.text).toContain("Public");
    w.watch.arm("a", fields, beta);
    await w.pass(MIN);
    expect(w.store().a?.text).toContain("Stalls");
    expect(w.fired).toEqual([]);
  });
  test("an expired sign-in is reported once, and the next good reading compares with the last good one", async () => {
    let answer = { status: 200, url: URL_, html: page("Sold out") };
    const w = world("", { page: async () => answer });
    w.watch.arm("a", fields, alpha);
    await w.pass(MIN);
    answer = { status: 200, url: "https://tickets.example/login", html: "<p>Sign in</p>" };
    await w.pass(30 * MIN);
    expect(w.fired.map(f => f.text)).toEqual([expect.stringContaining("needs a new sign-in")]);
    w.again();
    w.watch.arm("a", fields, alpha);
    answer = { status: 401, url: URL_, html: "" };
    await w.pass(HOUR);
    expect(w.fired).toHaveLength(1);
    expect(w.store().a?.text).toContain("Sold out");
    await expect(w.watch.check(fields, alpha)).rejects.toThrow("new sign-in");
    answer = { status: 200, url: URL_, html: page("12 left") };
    await w.pass(HOUR);
    expect(w.fired).toHaveLength(2);
    expect(w.fired[1]?.text).toContain("Before: Tickets · Sold out\nNow: Tickets · 12 left");
    expect(w.asked).toEqual([]);
  });
});

describe("text made by scripts", () => {
  const shell = "<div id=root></div><script src=/app.js></script>";
  const shown = (tickets: string) => ({ status: 200, url: URL_, html: page(tickets) });

  test("one look at setup, then the saved browser watch wakes once with both texts, even after restart", async () => {
    let reads = 0, tickets = "Sold out";
    const w = world(shell, { page: async () => { reads++; return shown(tickets); } });
    const made = await w.watch.check({ ...FIELDS, every: "10m" });
    expect(made.says).toContain("needs a browser, so it is looked at every 30 minutes");
    expect(made.says).toContain("Tickets · Sold out");
    expect(w.watch.arm("a", FIELDS).summary).toBe(made.summary);
    await w.pass(MIN);
    expect(w.store().a).toMatchObject({ browser: true, text: "## Tickets\nSold out" });
    w.again();
    expect(w.watch.arm("a", FIELDS).summary).toContain("every 30 minutes");
    tickets = "12 left";
    await w.pass(28 * MIN);
    expect(reads).toBe(1);
    await w.pass(31 * MIN);
    expect(reads).toBe(3);
    expect(w.asked).toHaveLength(1);
    expect(w.fired.map((r) => r.text.split("\n").slice(1))).toEqual([["Before: Tickets · Sold out", "Now: Tickets · 12 left"]]);
  });

  test("even short plain text stays plain, and a part only in the rendered page uses the browser by itself", async () => {
    let reads = 0;
    const w = world("<p>Porto</p>" + shell, { page: async () => { reads++; return shown("Sold out"); } });
    for (const fields of [{ url: URL_ }, { url: URL_, part: "Porto" }]) expect((await w.watch.check(fields)).summary).toContain("15 minutes");
    expect(reads).toBe(0);
    const fields = { ...FIELDS, every: "2h" };
    expect((await w.watch.check(fields)).summary).toContain("every 2 hours");
    await expect(w.watch.check({ ...FIELDS, part: "Waiting list" })).rejects.toThrow("aren't on the page");
    w.watch.arm("tickets", fields);
    w.watch.arm("porto", { url: URL_, part: "Porto" });
    await w.pass(HOUR);
    expect(w.store().tickets?.browser).toBe(true);
    expect(w.store().porto?.browser).toBeUndefined();
    expect(w.asked).toHaveLength(5);
    expect(reads).toBe(1);
    await w.pass(HOUR);
    expect(reads).toBe(2);
  });

  test("a whole page skips the minute look, shares a render and reports the first change", async () => {
    let reads = 0;
    const w = world(shell, { page: async () => shown(++reads === 1 ? "Sold out" : "12 left") });
    w.watch.arm("all", { url: URL_ });
    w.watch.arm("tickets", FIELDS);
    await w.pass(29 * MIN);
    expect(reads).toBe(1);
    expect(w.asked).toHaveLength(1);
    await w.pass(MIN);
    expect(reads).toBe(2);
    expect(w.fired.map((f) => f.routine).sort()).toEqual(["all", "tickets"]);
    expect(w.fired[0]!.text).toContain("12 left");
  });

  test("battery time is neither a failed look nor missed runs, and the next power check reads once", async () => {
    let battery = false, opens = 0;
    const w = world(shell, { page: async () => battery ? "battery" : shown(++opens === 1 ? "Sold out" : "12 left") });
    w.watch.arm("a", FIELDS);
    await w.pass(MIN);
    battery = true;
    await w.pass(7 * HOUR);
    expect(opens).toBe(1);
    expect(w.fired).toEqual([]);
    expect(w.store().a?.failing).toBeUndefined();
    battery = false;
    await w.pass(2 * MIN);
    expect(opens).toBe(2);
    expect(w.fired).toHaveLength(1);
    expect(w.asked).toHaveLength(1);
  });

  test("a missing browser, no power at setup or a sign-in gives the reason. A site gets the rest it asks for", async () => {
    await expect(world(shell, { page: async () => "unavailable" }).watch.check(FIELDS)).rejects.toThrow("no text before its scripts run");
    await expect(world(shell, { page: async () => "battery" }).watch.check(FIELDS)).rejects.toThrow("plugged in");
    await expect(world(shell, { page: async () => ({ ...shown("Sign in"), url: "https://tickets.example/login" }) }).watch.check(FIELDS)).rejects.toThrow("sign-in");
    let reads = 0;
    const w = world(shell, { page: async () => { reads++; return { ...shown("Busy"), status: 429, retryAfter: "7200" }; } });
    w.watch.arm("a", FIELDS);
    await w.pass(119 * MIN);
    expect(reads).toBe(1);
  });
});

describe("a watched part", () => {
  test("a change wakes the routine once, with the text before and now; the same text never, and neither does the rest of the page", async () => {
    const w = world(page("Sold out"));
    expect(await w.watch.check(FIELDS)).toEqual({ summary: "When tickets.example changes (“Tickets”), looked at every 15 minutes", says: "The part reads now: Tickets · Sold out" });
    w.watch.arm("r_1", FIELDS);
    await w.pass(2 * HOUR);
    w.says(page("Sold out", " Tram 6 too."));
    await w.pass(HOUR);
    expect(w.fired).toEqual([]);
    w.says(page("12 left, from 35 euros"));
    await w.pass(3 * HOUR);
    expect(w.fired).toHaveLength(1);
    expect(w.fired[0]!.routine).toBe("r_1");
    expect(w.fired[0]!.text).toMatch(/^The page https:\/\/tickets\.example\/porto changed \(looked at .*\)\.\nBefore: Tickets · Sold out\nNow: Tickets · 12 left, from 35 euros$/);
    // Every 15 minutes: the look while it was made serves as the first.
    expect(w.asked.length).toBe(1 + 6 * 4);
  });

  test("words that are no heading stand for their line and the next four; when they go from the page, that is a change", async () => {
    const w = world("<p>Lamp</p><p>Out of stock</p><p>Ships in a week</p>");
    w.watch.arm("r_1", { url: URL_, part: "out of STOCK" });
    await w.pass(MIN);
    w.says("<p>Lamp</p><p>Put into the basket</p><p>Ships in a week</p>");
    await w.pass(HOUR);
    expect(w.fired.map((f) => f.text.split("\n").slice(1))).toEqual([["Before: Out of stock · Ships in a week", "Now: the words “out of STOCK” are no longer on the page"]]);
  });

  test("it isn't made where it would see nothing, and says why", async () => {
    for (const [answer, fields, why] of [
      [page("Sold out"), { ...FIELDS, part: "Waiting list" }, "The words “Waiting list” aren't on the page"],
      [{ status: 401 }, FIELDS, "tickets.example asks for a sign-in"],
      [{ status: 200, to: "https://tickets.example/login?next=porto" }, FIELDS, "tickets.example asks for a sign-in"],
      [{ status: 404 }, FIELDS, "the page isn't there any more (404)"],
      [{ status: 200, type: "application/pdf" }, FIELDS, "it is a file (application/pdf)"],
      ["<div id=root></div><script src=/app.js></script>", { url: URL_ }, "no text before its scripts run"],
      [new Error("a private address"), FIELDS, "couldn't be reached: a private address"],
      [page(""), { url: "https://localhost/x" }, "isn't the address of a public web page"],
      [page(""), { url: URL_, every: "5m" }, "every 10 minutes at the closest"],
    ] as const) {
      const w = world(answer as Answer), said = await w.watch.check(fields as Record<string, unknown>).then(() => "made", (e: Error) => e.message);
      expect(said).toContain(why);
    }
  });
});

describe("a whole page", () => {
  test("its clock, its counter and its adverts wake nobody; a new line does", async () => {
    let n = 0;
    const at = (news: string) => () => `<h1>News</h1><p>It is ${10 + (n % 10)}:0${n % 10}</p><p>${++n} readers now</p><h2>Advert</h2><p>${["Buy shoes", "Fly away", "Eat well", "Sleep more"][n % 4]}</p><h2>Today</h2><p>${news}</p>`;
    const w = world(at("The bridge is closed"));
    w.watch.arm("r_1", { url: URL_ });
    await w.pass(3 * HOUR);
    expect(w.fired).toEqual([]);
    w.says(at("The bridge is open again"));
    await w.pass(3 * HOUR);
    expect(w.fired.map((f) => f.text.split("\n").slice(1))).toEqual([["Gone or different before:", "The bridge is closed", "New or different now:", "The bridge is open again"]]);
  });
});

describe("over time", () => {
  test("a restart keeps what it read: a change meanwhile is told, and one already told isn't", async () => {
    const w = world(page("Sold out"));
    w.watch.arm("r_1", FIELDS);
    await w.pass(HOUR);
    w.says(page("12 left"));
    w.again();
    w.watch.arm("r_1", FIELDS);
    await w.pass(HOUR);
    w.again();
    w.watch.arm("r_1", FIELDS);
    await w.pass(HOUR);
    expect(w.fired).toHaveLength(1);
  });

  test("paused, it doesn't look; going on, it compares with what it read before; with another page it begins anew", async () => {
    const w = world(page("Sold out"));
    w.watch.arm("r_1", FIELDS);
    await w.pass(HOUR);
    w.watch.disarm("r_1");
    const before = w.asked.length;
    await w.pass(5 * HOUR);
    expect(w.asked.length).toBe(before);
    w.says(page("12 left"));
    w.watch.arm("r_1", FIELDS);
    await w.pass(MIN);
    expect(w.fired).toHaveLength(1);
    w.says(page("Other"), "https://other.example/");
    w.watch.arm("r_1", { ...FIELDS, url: "https://other.example/" });
    await w.pass(HOUR);
    expect(w.fired).toHaveLength(1);
  });

  test("a page that can't be read wakes nobody for six hours, then once; back, only what is different is told", async () => {
    const w = world(page("Sold out"));
    w.watch.arm("r_1", FIELDS);
    await w.pass(HOUR);
    w.says({ status: 500 });
    await w.pass(5 * HOUR);
    expect(w.fired).toEqual([]);
    await w.pass(20 * HOUR);
    expect(w.fired.map((f) => f.text)).toEqual([expect.stringContaining("hasn't been readable since")]);
    expect(w.fired[0]!.text).toContain("tickets.example answered 500");
    w.says(page("Sold out"));
    await w.pass(3 * HOUR);
    expect(w.fired).toHaveLength(1);
    w.says(new Error("no network"));
    await w.pass(20 * HOUR);
    w.says(page("Sold out"));
    await w.pass(2 * HOUR);
    expect(w.fired).toHaveLength(1);
  });

  test("a site that asks for rest gets it, and one that can say \"not changed\" is asked so", async () => {
    const w = world({ status: 429, headers: { "retry-after": "7200" } });
    w.watch.arm("r_1", FIELDS);
    await w.pass(119 * MIN);
    expect(w.asked).toHaveLength(1);
    const e = world(page("Sold out"));
    e.watch.arm("r_1", { url: URL_ });
    e.pages.set(URL_, page("Sold out"));
    await e.pass(30_000);
    e.store()["r_1"]!.etag = "\"abc\""; e.again(); e.watch.arm("r_1", { url: URL_ });
    e.says({ status: 304 });
    await e.pass(HOUR);
    expect(e.asked.at(-1)!.headers["if-none-match"]).toBe("\"abc\"");
    expect(e.asked.length).toBeLessThan(8);
    expect(e.fired).toEqual([]);
  });

  test("a run that was refused is told again at the next look, not over and over", async () => {
    const w = world(page("Sold out"));
    w.watch.arm("r_1", FIELDS);
    await w.pass(HOUR);
    w.refuse(new Error("paused")); w.says(page("12 left"));
    const before = w.asked.length;
    await w.pass(HOUR);
    expect(w.asked.length - before).toBe(4);
    w.refuse(undefined);
    await w.pass(15 * MIN);
    expect(w.fired).toHaveLength(1);
  });

  test("two routines on one page share a look, and each hears of a change; no more than so many pages are watched", async () => {
    const w = world(page("Sold out"));
    w.watch.arm("r_1", FIELDS); w.watch.arm("r_2", { ...FIELDS, part: "How to get there" });
    await w.pass(HOUR);
    const looks = w.asked.length;
    expect(looks).toBe(5);
    w.says(page("12 left", " Tram 6 too."));
    await w.pass(15 * MIN);
    expect(w.fired.map((f) => f.routine).sort()).toEqual(["r_1", "r_2"]);
    const m = world("<p>x</p>");
    for (let i = 0; i < PAGES_MAX; i++) m.watch.arm(`r_${i}`, { url: `https://p${i}.example/` });
    expect(() => m.watch.arm("r_more", { url: "https://more.example/" })).toThrow("which is the most");
  });
});

test("an older long part and changes beyond it stay quiet across restarts", async () => {
  const prefix = "## Tickets\n" + "a".repeat(1988);
  const w = world(page("a".repeat(3000)), { kept: { one: { ...FIELDS, text: prefix + "…", at: 1 } } });
  w.watch.arm("one", FIELDS);
  await w.pass(16 * MIN);
  expect(w.fired).toEqual([]);
  w.again();
  w.says(page("a".repeat(4200)));
  w.watch.arm("one", FIELDS);
  await w.pass(16 * MIN);
  expect(w.fired).toEqual([]);
  w.says(page("b".repeat(3200)));
  await w.pass(16 * MIN);
  expect(w.fired).toHaveLength(1);
  expect(w.fired[0]!.text).toMatch(/Before: Tickets · a+ \[\d+ characters omitted\]\nNow: Tickets · b+ \[\d+ characters omitted\]/);
  expect(w.store().one!.text).not.toContain("characters omitted");
});
