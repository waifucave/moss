// What a computer set aside for the computer running a bot's conversation stays in the person's view while it waits to be
// copied (lane G3): lane D's real `DurableSessionHost` on two computers, lane H's sync between them over the in-memory
// links, read as the person's clients read it (`conversationPage`, the page `session.history` and `bot.conversation`
// serve, and the live feed `session.attach` sends). The laptop ran the bot; the lease moved to the studio while they were
// apart, and both wrote. The rows: the set-aside records are shown on the laptop before, during and after delivery,
// never twice, and found by a search of the conversation; they are shown even when the runner keeps refusing them (an
// older MOSS), they land on a runner whose conversation isn't open, and a new bot's greeting alone is no conversation.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { ContractError } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { hostForSync } from "../../daemon-session-sync";
import { makeLinkCluster } from "../../links/testing";
import { conversationPage } from "../../sessions/conversation-page";
import { DurableSessionHost } from "../../sessions/durable-host";
import { logFlushForTests } from "../../sessions/event-log";
import { projectRecord, type WireEvent } from "../../sessions/wire";
import { SessionRecordSync } from "../session-records";

let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});
const temp = () => {
  const h = mkdtempSync(join(tmpdir(), "moss-g3-earlier-"));
  stops.push(() => rmSync(h, { recursive: true, force: true }));
  return h;
};

async function waitFor(what: string, cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

const user = (text: string, device: string, sentAt: number) => ({ text, device, sentAt, clientMessageId: `m-${text}` });
/** One event as a person reads it: a message's text, a note's label, a reply's text. */
const said = (e: WireEvent): string | undefined =>
  e.type === "user_message" ? String(e.text) : e.type === "note" ? `note:${String(e.label)}` : e.type === "assistant_message" ? `bot:${String(e.text)}` : undefined;
/** The conversation as `session.history` / `bot.conversation` serve it, read back page by page from the newest. */
function conversation(host: DurableSessionHost, limit = 3): string[] {
  const out: WireEvent[] = [];
  let before: number | undefined;
  for (let i = 0; i < 100; i++) {
    const page = conversationPage(host, "b_alpha", { ...(before === undefined ? {} : { before }), limit }, { kind: "bot" }, 200);
    out.unshift(...page.events);
    if (!page.hasMore || page.events.length === 0) break;
    before = page.events[0]!.seq;
  }
  return out.flatMap((e) => said(e) ?? []);
}
/** A search of the conversation, over what a client reads of it. */
const search = (host: DurableSessionHost, q: string) => conversation(host, 500).filter((t) => t.includes(q));

/** A client as the app is: the first page, then the live feed, each message once by its id (`sessionId:seq`). */
function client(host: DurableSessionHost) {
  const shown = new Map<string, string>();
  const add = (e: WireEvent | undefined) => {
    const t = e === undefined ? undefined : said(e);
    if (e === undefined || t === undefined) return;
    const id = `${e.sessionId}:${e.seq}`;
    if (!shown.has(id)) shown.set(id, t);
  };
  for (const e of conversationPage(host, "b_alpha", { limit: 500 }, { kind: "bot" }, 200).events) add(e);
  const off = host.subscribe("b_alpha", (r) => add(projectRecord(host.shownAs?.("b_alpha", r) ?? r, { kind: "bot" })));
  stops.push(off);
  return { texts: () => [...shown.values()] };
}

/** Two computers with the real host and the sync; the laptop runs the bot and has written its first turn, which the
 *  studio holds. `olderStudio`: the studio answers set-aside records as an older MOSS does when it hasn't opened the
 *  conversation (refused), however often it is asked. */
async function together(opts: { olderStudio?: boolean; laptopGreetingOnly?: boolean } = {}) {
  const c = await makeLinkCluster(["Laptop", "Studio"], { clock: new SystemClock() });
  stops.push(() => c.close());
  const laptopDev = c.devices.get("Laptop")!;
  const studioDev = c.devices.get("Studio")!;
  const clock = new FakeClock();
  const runs = { Laptop: true, Studio: false };
  let holder = laptopDev.id;
  const logs: string[] = [];
  const homes = { Laptop: temp(), Studio: temp() };
  const drivers = new Map<string, FakeSessionDriver>();
  const syncs = new Map<string, SessionRecordSync>();
  const hosts = new Map<string, DurableSessionHost>();
  const start = (name: "Laptop" | "Studio", open: boolean) => {
    const dev = c.devices.get(name)!;
    const host = new DurableSessionHost({ home: homes[name], clock, computer: name, runsHere: () => runs[name], mayStart: () => runs[name] });
    hosts.set(name, host);
    const base = hostForSync(host);
    const forSync = name === "Studio" && opts.olderStudio
      ? { ...base, appendLate: () => { throw new ContractError("refused", "this environment doesn't run session b_alpha; another environment's earlier records go to the one that does"); } }
      : base;
    const sync = new SessionRecordSync({
      self: dev.id, computer: () => name, transport: dev.transport, registry: dev.registry, host: forSync,
      holder: () => holder, lateRetryMs: 50, log: (l) => void logs.push(`${name} ${l}`),
    });
    syncs.set(name, sync);
    stops.push(() => sync.close());
    if (open) {
      const driver = new FakeSessionDriver({ canFold: true });
      drivers.set(name, driver);
      host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Laptop" }, driver);
    }
    return host;
  };
  start("Laptop", true);
  start("Studio", true);
  const host = (n: "Laptop" | "Studio") => hosts.get(n)!;
  await laptopDev.transport.connect(studioDev.id);
  const turn = async (name: "Laptop" | "Studio", text: string, sentAt: number) => {
    await host(name).sendUser("b_alpha", user(text, name.toLowerCase(), sentAt));
    await flush();
    drivers.get(name)!.end({ text: `reply ${text}` });
    await flush();
  };
  await turn("Laptop", "one", 1);
  await waitFor("the studio's copy", () => host("Studio").head("b_alpha") === host("Laptop").head("b_alpha"));
  const hear = () => {
    holder = studioDev.id;
    runs.Laptop = false;
    host("Laptop").update("b_alpha", { computer: "Studio" });
  };
  return {
    c, logs, runs, clock, host, turn, drivers, syncs, homes,
    /** Apart: the lease moves to the studio; the laptop writes on, then hears the lease moved. */
    fork: async (laptopWrites: () => Promise<void>, o: { hearLater?: boolean } = {}) => {
      c.net.partition(laptopDev.key.publicKey, studioDev.key.publicKey);
      await waitFor("the link down", () => !laptopDev.transport.links().some((l) => l.peer === studioDev.id && l.up));
      runs.Studio = true;
      host("Studio").update("b_alpha", { computer: "Studio" });
      host("Studio").resume();
      clock.advance(1_000);
      await laptopWrites();
      clock.advance(1_000);
      await turn("Studio", "three", 3);
      if (!o.hearLater) hear();
    },
    /** The laptop hears the lease moved to the studio (the bot side moves the conversation's runner). */
    hear: () => hear(),
    meet: async () => {
      c.net.heal(laptopDev.key.publicKey, studioDev.key.publicKey);
      for (let i = 0; ; i++) {
        try {
          await laptopDev.transport.connect(studioDev.id);
          return;
        } catch (e) {
          if (i > 100) throw e;
          await Bun.sleep(50);
        }
      }
    },
    /** A computer stops (its sync and host go) and starts again on its home, with its conversation not open. */
    restart: (name: "Laptop" | "Studio") => {
      syncs.get(name)!.close();
      return start(name, false);
    },
  };
}

const laptopTwo = (w: Awaited<ReturnType<typeof together>>) => async () => {
  await w.host("Laptop").sendUser("b_alpha", user("two", "laptop", 2));
  await flush();
  w.drivers.get("Laptop")!.end({ text: "reply two" });
  await flush();
};

describe("what an environment set aside stays in the person's view until it is copied back (lane G3)", () => {
  test("a runner that keeps refusing them (an older MOSS): the laptop shows its own records, late, after the others and without a line (the owner, 2026-12-27), and search finds them; nothing is lost", async () => {
    const w = await together({ olderStudio: true });
    await w.fork(laptopTwo(w));
    const before = conversation(w.host("Laptop"));
    expect(before).toEqual(["one", "two"]);
    await w.meet();
    await waitFor("the laptop's copy of the studio's turn", () => conversation(w.host("Laptop")).includes("three"));
    await waitFor("a refusal said with why", () => w.logs.some((l) => l.startsWith("Laptop") && /didn't take what this environment set aside \(refused\); trying again: .+; kept and shown here meanwhile/.test(l)));
    // The cut log holds only the studio's; the person's conversation holds both, theirs after a note, each once.
    expect(conversation(w.host("Laptop"))).toEqual(["one", "three", "two"]);
    expect(conversation(w.host("Laptop"), 1)).toEqual(conversation(w.host("Laptop"), 500));
    expect(search(w.host("Laptop"), "two")).toEqual(["two"]);
    expect(w.host("Laptop").earlier("b_alpha")[0]?.delivered).toBeUndefined();
    // The studio never took them.
    expect(conversation(w.host("Studio"))).toEqual(["one", "three", ]);
  }, 30_000);

  test("a set-aside run's file is read once, however many records the log gains after it", async () => {
    const w = await together({ olderStudio: true });
    await w.fork(laptopTwo(w));
    await w.meet();
    await waitFor("set aside and shown", () => conversation(w.host("Laptop")).includes("three") && conversation(w.host("Laptop")).includes("two"));
    const laptop = w.host("Laptop");
    // The studio's next turns stream in: each record the laptop copies is read live (`shownAs`) and the page is read again.
    const live = client(laptop);
    for (let i = 0; i < 20; i++) {
      await w.turn("Studio", `more ${i}`, 10 + i);
      await waitFor(`more ${i} copied`, () => conversation(laptop).includes(`more ${i}`));
    }
    expect(live.texts().filter((t) => t === "more 19")).toEqual(["more 19"]);
    expect(conversation(laptop).slice(-1)).toEqual(["two"]);
    expect(laptop.earlierFileReads).toBe(1);
  }, 30_000);

  test("the same runner announced again (5 times without a link drop, then 5 reconnects): the runner watch starts no catch-up; each reconnect keeps its one link-up catch-up", async () => {
    const w = await together();
    await w.fork(laptopTwo(w));
    await w.meet();
    await waitFor("delivered", () => w.host("Laptop").earlier("b_alpha").every((e) => e.delivered !== undefined) && conversation(w.host("Studio")).includes("two"));
    const sync = w.syncs.get("Laptop")!;
    const real = sync.catchUpFrom.bind(sync);
    let calls = 0;
    sync.catchUpFrom = (peer: string) => { calls++; return real(peer); };
    const laptop = w.c.devices.get("Laptop")!;
    const studio = w.c.devices.get("Studio")!;
    for (let i = 0; i < 5; i++) w.host("Laptop").update("b_alpha", { computer: "Studio" });
    await Bun.sleep(200);
    expect(calls).toBe(0);
    // Each time the link comes up is counted as the watch hears it: on a machine that stands still for seconds a link can drop once more by itself.
    let ups = 0;
    let isUp = true;
    laptop.transport.watch((v) => { if (v.peer !== studio.id) return; if (v.up && !isUp) ups++; isUp = v.up; });
    for (let i = 0; i < 5; i++) {
      w.c.net.partition(laptop.key.publicKey, studio.key.publicKey);
      await waitFor("the link down", () => !laptop.transport.links().some((l) => l.peer === studio.id && l.up));
      await w.meet();
      await waitFor("the link up", () => laptop.transport.links().some((l) => l.peer === studio.id && l.up));
      w.host("Laptop").update("b_alpha", { computer: "Studio" });
    }
    await Bun.sleep(200);
    expect(ups).toBeGreaterThanOrEqual(5);
    expect(calls).toBe(ups);
  }, 30_000);

  test("a link that goes while both ask each other what they have: the one whose question it cut starts nothing more until the link is back, and then one catch-up", async () => {
    const w = await together();
    const laptop = w.c.devices.get("Laptop")!, studio = w.c.devices.get("Studio")!, sync = w.syncs.get("Laptop")!, other = w.syncs.get("Studio")!;
    const cut = async () => {
      w.c.net.partition(laptop.key.publicKey, studio.key.publicKey);
      await waitFor("the link down", () => ![laptop, studio].some((d) => d.transport.links().some((l) => l.up)));
    };
    await cut();
    // The laptop's question waits here until the link has gone again; the studio's is answered.
    const connect = laptop.transport.connect.bind(laptop.transport), gate = Promise.withResolvers<void>();
    laptop.transport.connect = async (...a: Parameters<typeof connect>) => {
      const link = await connect(...a), request = link.request.bind(link);
      link.request = (async (method: string, ...rest: [unknown]) => { if (method === "sync.heads") await gate.promise; return request(method, ...rest); }) as typeof link.request;
      return link;
    };
    const own = sync.catchUpFrom.bind(sync), its = other.catchUpFrom.bind(other);
    let calls = 0, answered = false;
    sync.catchUpFrom = (peer) => { calls++; return own(peer); };
    other.catchUpFrom = (peer) => { const p = its(peer); p.then(() => { answered = true; }, () => {}); return p; };
    await w.meet();
    await waitFor("the studio's question answered", () => answered);
    expect(calls).toBe(1);
    await cut();
    gate.resolve();
    await waitFor("the laptop's own question failed", () => w.logs.some((l) => l.startsWith("Laptop [sync] catching up from")));
    await Bun.sleep(50);
    expect(calls).toBe(1);
    laptop.transport.connect = connect;
    await w.meet();
    await w.turn("Laptop", "two", 2);
    await waitFor("the studio's copy", () => conversation(w.host("Studio")).includes("two"));
    expect(calls).toBe(2);
  }, 30_000);

  test("a clean hand-over: the old runner's last record, written as it hears the studio runs the bot now, reaches the studio in order, with nothing set aside", async () => {
    const w = await together();
    // The laptop still runs the bot and writes; in the same moment it hears the lease moved (the studio not switched yet).
    w.host("Laptop").recordCore("b_alpha", { type: "assistant_message", threadId: "b_alpha", text: "last" });
    w.runs.Laptop = false;
    w.host("Laptop").update("b_alpha", { computer: "Studio" });
    await waitFor("the studio's copy of the last record", () => w.host("Studio").head("b_alpha") === w.host("Laptop").head("b_alpha"));
    w.runs.Studio = true;
    w.host("Studio").update("b_alpha", { computer: "Studio" });
    await Bun.sleep(300);
    expect(w.host("Laptop").earlier("b_alpha")).toEqual([]);
    expect(w.logs.filter((l) => l.includes("parted"))).toEqual([]);
    expect(conversation(w.host("Studio"))).toEqual(["one", "bot:last"]);
    expect(conversation(w.host("Laptop"))).toEqual(["one", "bot:last"]);
  }, 30_000);

  test("a catch-up asked while one to the same environment runs waits for it, then runs once more; more asks join that one", async () => {
    const w = await together();
    const sync = w.syncs.get("Laptop")!;
    const studio = w.c.devices.get("Studio")!;
    const heads: number[] = [];
    const t = w.c.devices.get("Laptop")!.transport;
    const realConnect = t.connect.bind(t);
    let open = 0;
    let most = 0;
    t.connect = (async (peer: string) => {
      const link = await realConnect(peer);
      return new Proxy(link, { get: (o, k) => k !== "request" ? Reflect.get(o, k) : async (m: string, params: unknown) => {
        if (m !== "sync.heads") return o.request(m as never, params as never);
        open++; most = Math.max(most, open); heads.push(open);
        try { await Bun.sleep(50); return await o.request(m as never, params as never); } finally { open--; }
      } });
    }) as typeof t.connect;
    await Promise.all([sync.catchUpFrom(studio.id), sync.catchUpFrom(studio.id), sync.catchUpFrom(studio.id), sync.catchUpFrom(studio.id)]);
    t.connect = realConnect;
    expect(most).toBe(1);
    expect(heads).toHaveLength(2);
  }, 30_000);

  test("the lease moves after they meet, with no record written since: the logs are compared then, and the laptop's records are set aside and delivered with no message sent", async () => {
    const w = await together();
    await w.fork(laptopTwo(w), { hearLater: true });
    await w.meet();
    // Linked, each naming itself as running the bot: neither takes the other's records.
    await Bun.sleep(300);
    expect(w.host("Laptop").earlier("b_alpha")).toEqual([]);
    expect(conversation(w.host("Laptop"))).toEqual(["one", "two"]);
    // The laptop hears the lease moved; nothing is written on either computer after it.
    w.hear();
    await waitFor("the laptop's records at the end of the studio's log", () => conversation(w.host("Studio")).includes("two"));
    await waitFor("one log on both", () => w.host("Laptop").head("b_alpha") === w.host("Studio").head("b_alpha"));
    // (Each shows a record once its drive holds it, a moment after the log has it: the row on the laptop's drive below looks at that moment.)
    await Promise.all((["Laptop", "Studio"] as const).map((n) => w.host(n).settled("b_alpha")));
    expect(conversation(w.host("Studio"))).toEqual(["one", "three", "two"]);
    expect(conversation(w.host("Laptop"))).toEqual(["one", "three", "two"]);
  }, 30_000);

  test("delivered: shown on the laptop before, during and after; the late copies replace what was shown, never twice, in the page and in a live client", async () => {
    const w = await together();
    await w.fork(laptopTwo(w));
    // The studio is in a turn of its own when they meet: it says busy, so the laptop's records wait there a while.
    await w.host("Studio").sendUser("b_alpha", user("four", "studio", 4));
    await flush();
    expect(conversation(w.host("Laptop"))).toEqual(["one", "two"]);
    await w.meet();
    await waitFor("a busy refusal", () => w.logs.some((l) => l.startsWith("Laptop") && /didn't take what this environment set aside \(busy\); trying again: a turn/.test(l)));
    // During: the laptop's log is the studio's now, and its own records are still in the conversation, late, after a note.
    const during = ["one", "three", "four", "two"];
    await waitFor("the laptop's copy of the studio's turn", () => conversation(w.host("Laptop")).includes("four"));
    expect(conversation(w.host("Laptop"))).toEqual(during);
    expect(search(w.host("Laptop"), "two")).toEqual(["two"]);
    // A client opened now follows it live.
    const live = client(w.host("Laptop"));
    w.drivers.get("Studio")!.end({ text: "reply four" });
    await flush();
    await waitFor("the laptop's records at the end of the studio's log", () => conversation(w.host("Studio")).includes("two"));
    await waitFor("one log on both", () => w.host("Laptop").head("b_alpha") === w.host("Studio").head("b_alpha"));
    // After: the late copies, once, where the conversation shows them (until the laptop's drive holds them, what waited is shown in their
    // place: the row below looks at every moment of that).
    await w.host("Laptop").settled("b_alpha");
    expect(conversation(w.host("Studio"))).toEqual(during);
    expect(conversation(w.host("Laptop"))).toEqual(during);
    expect(w.host("Laptop").shownEarlier?.("b_alpha") ?? []).toEqual([]);
    expect(search(w.host("Laptop"), "two")).toEqual(["two"]);
    // The live client saw each once: what it was shown while they waited is what the late copies came as.
    expect(live.texts()).toEqual(during);
  }, 30_000);

  test("the late copies have come and the laptop's drive is still taking them: what waited is shown as before, and the copies take its place at once", async () => {
    const w = await together();
    await w.fork(laptopTwo(w));
    await w.host("Studio").sendUser("b_alpha", user("four", "studio", 4));
    await flush();
    await w.meet();
    const during = ["one", "three", "four", "two"];
    await waitFor("the laptop's copy of the studio's turn", () => conversation(w.host("Laptop")).join() === during.join());
    const live = client(w.host("Laptop"));
    // Looked at in every turn of the engine from here to the end, and a client opened in each: always all of it, each once.
    const looks = new Set<string>(), opened: ReturnType<typeof client>[] = [];
    let looking = true;
    const looked = (async () => {
      while (looking) {
        looks.add(conversation(w.host("Laptop"), 500).join());
        if (opened.length < 400) opened.push(client(w.host("Laptop")));
        await new Promise((next) => setImmediate(next));
      }
    })();
    const drive = Promise.withResolvers<void>();
    stops.push(() => logFlushForTests(), () => drive.resolve());
    logFlushForTests(async (_fd, path) => { if (path.startsWith(w.homes.Laptop)) await drive.promise; });
    w.drivers.get("Studio")!.end({ text: "reply four" });
    await waitFor("the late copies written on the laptop", () => conversation(w.host("Studio")).includes("two") && w.host("Laptop").head("b_alpha") === w.host("Studio").head("b_alpha"));
    expect(w.host("Laptop").length("b_alpha")).toBeLessThan(w.host("Laptop").head("b_alpha"));
    expect(conversation(w.host("Laptop"))).toEqual(during);
    opened.push(...[1, 2, 3].map(() => client(w.host("Laptop"))));
    opened.splice(0, Math.max(0, opened.length - 200));
    drive.resolve();
    await w.host("Laptop").settled("b_alpha");
    for (let i = 0; i < 5; i++) { opened.push(client(w.host("Laptop"))); await new Promise((next) => setImmediate(next)); }
    looking = false;
    await looked;
    expect([...looks]).toEqual([during.join()]);
    expect(new Set(opened.map((c) => c.texts().join()))).toEqual(new Set([during.join()]));
    expect(w.host("Laptop").shownEarlier("b_alpha")).toEqual([]);
    expect(conversation(w.host("Laptop"))).toEqual(during);
    expect(live.texts()).toEqual(during);
  }, 30_000);

  test("the runner's conversation isn't open (it restarted): the records land there with no message sent first", async () => {
    const w = await together();
    await w.fork(laptopTwo(w));
    // The studio restarts and its bot side hasn't opened the conversation: no driver there.
    w.restart("Studio");
    await w.meet();
    await waitFor("the laptop's records on the studio", () => conversation(w.host("Studio")).includes("two"), 15_000);
    expect(conversation(w.host("Studio"))).toEqual(["one", "three", "two"]);
    await waitFor("the run marked delivered", () => w.host("Laptop").earlier("b_alpha")[0]?.delivered !== undefined);
  }, 30_000);

  test("the laptop restarts between setting them aside and delivery: shown after the restart, delivered once, never twice", async () => {
    const w = await together({ olderStudio: true });
    await w.fork(laptopTwo(w));
    await w.meet();
    await waitFor("set aside", () => w.host("Laptop").earlier("b_alpha").length === 1 && conversation(w.host("Laptop")).includes("three"));
    const laptop = w.restart("Laptop");
    expect(conversation(laptop)).toEqual(["one", "three", "two"]);
    expect(search(laptop, "two")).toEqual(["two"]);
  }, 30_000);

  test("a new bot's greeting alone is no conversation: nothing set before the person as 'Earlier on Laptop', on either environment", async () => {
    const w = await together();
    await w.fork(async () => {
      w.host("Laptop").recordCore("b_alpha", { type: "assistant_message", threadId: "b_alpha", text: "Hi, I'm MOSS.", greeting: true });
      await flush();
    });
    await w.meet();
    await waitFor("the laptop's copy", () => conversation(w.host("Laptop")).includes("three") && w.host("Laptop").head("b_alpha") === w.host("Studio").head("b_alpha"));
    await waitFor("the run marked done", () => w.host("Laptop").earlier("b_alpha")[0]?.delivered !== undefined);
    for (const n of ["Laptop", "Studio"] as const) {
      expect(conversation(w.host(n)).some((t) => t.startsWith("note:Earlier on"))).toBe(false);
      expect(w.host(n).history("b_alpha").some((r) => (r as { late?: boolean }).late === true)).toBe(false);
    }
    expect(w.host("Laptop").shownEarlier?.("b_alpha") ?? []).toEqual([]);
  }, 30_000);

  test("an older environment sends a greeting-only run: the runner drops it with no note", async () => {
    const w = await together();
    await w.fork(async () => {});
    const n = w.host("Studio").appendLate("b_alpha", [
      { type: "driver", event: { type: "assistant_message", threadId: "b_alpha", text: "Hi.", greeting: true }, seq: 2, sessionId: "b_alpha", ts: 5 },
      { type: "status", status: "idle", seq: 3, sessionId: "b_alpha", ts: 6 },
    ], { from: "old-device", computer: "Old" });
    expect(n).toBe(0);
    expect(conversation(w.host("Studio")).some((t) => t.startsWith("note:"))).toBe(false);
  }, 30_000);
});
