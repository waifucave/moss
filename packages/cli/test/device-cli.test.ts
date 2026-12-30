// `moss device` (device-cli.ts) over a fake daemon connection: the words are typed where the code is shown, or nothing is confirmed.
import { describe, expect, test } from "bun:test";
import { PAIRING_NEW_KEY, PAIRING_OTHER_REMOVED, PAIRING_REMOVED_THERE } from "@waifucave/moss-protocol";
import { runDevice, typedWords, type DeviceConn } from "../src/device-cli";

const WORDS = ["amber", "river", "stone", "cloud"];

/** A daemon that answers as the engine does for the `cli` role, and says the pairing's steps as events. */
function fakeDaemon(o: { older?: boolean; joinEnd?: Record<string, unknown> | null; cancelled?: () => void; lostReply?: boolean; lateDone?: boolean; end?: "done" | "failed"; refuses?: string; mainHolder?: string; main?: string } = {}) {
  const calls: { method: string; params: unknown }[] = [];
  let listener: (ev: Record<string, unknown>) => void = () => {};
  const say = (ev: Record<string, unknown>) => queueMicrotask(() => listener(ev));
  const conn: DeviceConn & { closed: boolean } = {
    closed: false,
    onEvent: (fn) => { listener = fn; },
    close() { this.closed = true; },
    async request<T>(method: string, params?: unknown): Promise<T> {
      calls.push({ method, params });
      switch (method) {
        case "events.subscribe": return {} as T;
        case "device.pair.begin":
          if (o.refuses !== undefined) throw new Error(o.refuses);
          say({ type: "pairing_changed", pairingId: "p1", step: "words", words: WORDS, peerName: "Studio‮" });
          return { pairingId: "p1", code: "ABCD-EFGH", qr: "moss-pair:xyz" } as T;
        case "device.pair.join":
          if (o.older) return { pairingId: "p2", words: WORDS } as T;
          // Then the other environment's person answers there (`null`: they haven't yet).
          if (o.joinEnd !== null) say({ type: "pairing_changed", pairingId: "p2", ...(o.joinEnd ?? { step: "done" }) });
          return { pairingId: "p2", words: WORDS, peerName: "Studio\u202e" } as T;
        case "device.pair.confirm": {
          const id = (params as { pairingId: string }).pairingId;
          say({ type: "pairing_changed", pairingId: id, step: o.end ?? "done", ...(o.end === "failed" ? { reason: "refused" } : {}) });
          return { applied: true } as T;
        }
        case "device.pair.cancel":
          if (o.lateDone) setTimeout(() => listener({ type: "pairing_changed", pairingId: "p2", step: "done" }), 5);
          if (o.lostReply) throw new Error("no reply");
          if (o.cancelled) listener({ type: "pairing_changed", pairingId: (params as { pairingId: string }).pairingId, step: "done" });
          return { ok: true } as T;
        case "device.list": return { devices: [{ id: "d1", name: "Server", isThis: true, runsCore: true }, { id: "d2", name: "Laptop", runsCore: true }] } as T;
        case "device.relay.get": return { mode: "n0" } as T;
        case "device.relay.set": return params as T;
        case "device.rename":
        case "device.revoke": return { applied: true } as T;
        case "main.get": return { lease: { ...(o.main === undefined ? {} : { main: o.main }), holder: o.mainHolder === undefined ? null : o.mainHolder } } as T;
        // This computer from its own terminal: at once; another computer: its own sealed card there.
        case "main.set": return ((params as { device: string }).device === "d1" ? { applied: true } : { applied: false, card: "card_x" }) as T;
        case "computer.peerFolders": return { unchecked: [{ path: "C:\\Users\\me\\proj", why: "a\u202enote", at: 1 }], readable: true } as T;
        case "computer.peerFolders.clear": return { cleared: (params as { path: string }).path === "C:\\Users\\me\\proj" } as T;
        default: throw new Error(`unexpected ${method}`);
      }
    },
  };
  return { conn, calls, say };
}

const io = (answers: (string | undefined)[], printed: string[] = []) => ({
  printed,
  print: (l: string) => printed.push(l),
  ask: async () => answers.shift(),
  waitMs: 2_000,
});

describe("moss device pair", () => {
  test("begins, prints the code and the payload to join with, and confirms only with the words typed", async () => {
    const d = fakeDaemon();
    const out = io(["Amber river, STONE-cloud"]);
    const r = await runDevice(["pair"], d.conn, out);
    expect(r).toEqual({ code: 0, output: "paired" });
    expect(out.printed.join("\n")).toContain("Pairing code: ABCD-EFGH");
    // The payload is printed to paste after `moss device pair --join`, never as an argument (argv is seen by ps and kept in history).
    expect(out.printed.join("\n")).toContain("On the other environment run: moss device pair --join, then paste this:\nmoss-pair:xyz");
    expect(out.printed.join("\n")).not.toContain("--join '");
    expect(out.printed.join("\n")).toContain(`these four words: ${WORDS.join(" ")}`);
    // The other device's own name is shown plain: the bidi control is gone.
    expect(out.printed.join("\n")).not.toContain("‮");
    expect(d.calls.find((c) => c.method === "device.pair.confirm")?.params).toEqual({ pairingId: "p1", words: WORDS });
    expect(d.conn.closed).toBe(true);
  });

  test("an environment that was removed says what happens next, whole, and nothing is confirmed", async () => {
    for (const said of [PAIRING_NEW_KEY, PAIRING_REMOVED_THERE, PAIRING_OTHER_REMOVED]) {
      const d = fakeDaemon({ refuses: said });
      expect(await runDevice(["pair"], d.conn, io([]))).toEqual({ code: 1, output: said });
      expect(d.calls.some((c) => c.method === "device.pair.confirm")).toBe(false);
    }
  });

  test("a wrong word cancels the pairing; nothing is confirmed", async () => {
    const d = fakeDaemon();
    const r = await runDevice(["pair"], d.conn, io(["amber river stone rain"]));
    expect(r.code).toBe(1);
    expect(r.output).toContain("didn't match");
    expect(d.calls.map((c) => c.method)).toContain("device.pair.cancel");
    expect(d.calls.map((c) => c.method)).not.toContain("device.pair.confirm");
  });

  test("a yes is not the words; an empty line isn't either", async () => {
    for (const said of ["y", "yes", "", undefined]) {
      const d = fakeDaemon();
      const r = await runDevice(["pair"], d.conn, io([said]));
      expect([said, r.code]).toEqual([said, 1]);
      expect(d.calls.map((c) => c.method)).not.toContain("device.pair.confirm");
    }
  });

  test("with no terminal to type in, nothing is begun", async () => {
    const d = fakeDaemon();
    const r = await runDevice(["pair"], d.conn, { print: () => {} });
    expect(r.code).toBe(1);
    expect(d.calls).toEqual([]);
  });

  test("--join asks for the code (never from argv) and nothing else: it says which environment it joins, shows the words and waits for the confirm there", async () => {
    const d = fakeDaemon();
    const asked: string[] = [];
    const out = io([]);
    const r = await runDevice(["pair", "--join"], d.conn, { ...out, ask: async (q) => { asked.push(q); return " ABCD-EFGH "; } });
    expect(r).toEqual({ code: 0, output: "paired" });
    expect(asked).toEqual(["Paste the other environment's pairing code or line: "]);
    expect(out.printed).toEqual(["Joining Studio.", `The four words: ${WORDS.join(" ")}`, "Compare them on Studio and confirm there. Waiting for it… (Ctrl+C cancels)"]);
    expect(d.calls.map((c) => c.method)).toEqual(["events.subscribe", "device.pair.join"]);
    expect(d.calls[1]!.params).toEqual({ code: "ABCD-EFGH" });
    // The code isn't said back.
    expect(JSON.stringify([out.printed, r])).not.toContain("ABCD");
  });

  test("--join says plainly how it ended when it wasn't confirmed there", async () => {
    const run = async (joinEnd: Record<string, unknown>) => runDevice(["pair", "--join"], fakeDaemon({ joinEnd }).conn, io(["ABCD-EFGH"]));
    expect(await run({ step: "expired" })).toEqual({ code: 1, output: "the pairing expired" });
    expect(await run({ step: "failed", reason: "the other device did not approve the pairing" })).toEqual({ code: 1, output: "the pairing ended: the other device did not approve the pairing" });
  });

  test("--join never confirmed there ends by itself and is taken back in the engine", async () => {
    const d = fakeDaemon({ joinEnd: null });
    expect(await runDevice(["pair", "--join"], d.conn, { ...io(["ABCD-EFGH"]), waitMs: 30 })).toEqual({ code: 1, output: "the other device didn't answer in time" });
    expect(d.calls.at(-1)).toEqual({ method: "device.pair.cancel", params: { pairingId: "p2" } });
  });

  test("--join stopped by the person (Ctrl+C) cancels it, also while it still dials; confirmed in that same moment it says paired", async () => {
    for (const [when, cancelled, output] of [["waiting", undefined, "cancelled: nothing was paired"], ["dialling", undefined, "cancelled: nothing was paired"], ["waiting", () => {}, "Paired before cancellation. To remove it, run moss device revoke <name>."]] as const) {
      const d = fakeDaemon({ joinEnd: null, ...(cancelled ? { cancelled } : {}) });
      let off = 0;
      const out = io(["ABCD-EFGH"]);
      const r = await runDevice(["pair", "--join"], d.conn, { ...out, onStop: (stop) => { if (when === "dialling") stop(); else setTimeout(stop, 20); return () => { off++; }; } });
      expect(out.printed.at(-1)).toContain("Cancelling pairing");
      if (when === "dialling") expect(out.printed).toHaveLength(1);
      expect([when, r.output, r.code]).toEqual([when, output, cancelled ? 0 : 1]);
      expect(d.calls.at(-1)).toEqual({ method: "device.pair.cancel", params: { pairingId: "p2" } });
      expect(off).toBe(1);
    }
  });

  test("a slow final answer after Ctrl+C says paired, and a lost answer directs the person to the list", async () => {
    for (const lateDone of [true, false]) {
      const d = fakeDaemon({ joinEnd: null, lostReply: true, lateDone });
      const r = await runDevice(["pair", "--join"], d.conn, { ...io(["ABCD-EFGH"]), waitMs: 200, onStop: (stop) => { setTimeout(stop, 1); return () => {}; } });
      expect(r.code).toBe(lateDone ? 0 : 1);
      expect(r.output).toContain(lateDone ? "Paired before cancellation" : "moss device list");
      expect(r.output).toContain("moss device revoke");
    }
  });

  test("--join ends an older engine's pending request and asks for a restart", async () => {
    const d = fakeDaemon({ older: true });
    const result = await runDevice(["pair", "--join"], d.conn, { ...io(["ABCD-EFGH"]), waitMs: 200 });
    expect(result.code).toBe(1);
    expect(result.output).toContain("Restart MOSS");
    expect(d.calls.map((c) => c.method)).toEqual(["events.subscribe", "device.pair.join", "device.pair.cancel"]);
  });

  test("a closed engine or second interrupt ends even a pending cancellation", async () => {
    for (const disconnect of [true, false]) {
      const d = fakeDaemon({ joinEnd: null });
      const gone = Promise.withResolvers<void>();
      let interrupt = () => {};
      const conn: DeviceConn = { ...d.conn, disconnected: gone.promise, request: async <T>(method: string, params?: unknown) => {
        if (method === "device.pair.cancel") {
          if (disconnect) gone.resolve(); else interrupt();
          return new Promise<T>(() => {});
        }
        return d.conn.request<T>(method, params);
      } };
      const r = await runDevice(["pair", "--join"], conn, { ...io(["code"]), waitMs: 60_000, onStop: (stop) => { interrupt = stop; setTimeout(stop, 1); return () => {}; } });
      expect(r.output).toContain("moss device list");
    }
  });

  test("Ctrl+C while the engine is still dialling closes the owning socket immediately", async () => {
    const d = fakeDaemon(), out = io(["code"]);
    let interrupt = () => {};
    const request = d.conn.request;
    d.conn.request = async <T>(method: string, params?: unknown) => {
      if (method === "device.pair.join") { interrupt(); return new Promise<T>(() => {}); }
      return request<T>(method, params);
    };
    const r = await runDevice(["pair", "--join"], d.conn, { ...out, onStop: (stop) => { interrupt = stop; return () => {}; } });
    expect(r.code).toBe(1);
    expect(d.conn.closed).toBe(true);
    expect(out.printed[0]).toContain("Cancelling pairing");
  });

  test("a terminal hosting a code stops showing the words when the other side cancels", async () => {
    const d = fakeDaemon();
    const result = await runDevice(["pair"], d.conn, { print() {}, ask: async () => {
      d.say({ type: "pairing_changed", pairingId: "p1", step: "failed", reason: "the other device cancelled" });
      return new Promise<string>(() => {});
    } });
    expect(result.output).toContain("the other device cancelled");
    expect(d.calls.some((c) => c.method === "device.pair.confirm")).toBe(false);
  });

  test("the terminal hosting the code withdraws it on Ctrl+C", async () => {
    const d = fakeDaemon();
    let interrupt = () => {};
    const r = await runDevice(["pair"], d.conn, { print() {}, onStop(stop) { interrupt = stop; return () => {}; }, ask: async () => {
      interrupt();
      return new Promise<string>(() => {});
    } });
    expect(r.code).toBe(1);
    expect(d.calls.at(-1)).toEqual({ method: "device.pair.cancel", params: { pairingId: "p1" } });
  });

  test("typed words followed by a card direct the person to the window", async () => {
    const d = fakeDaemon(), out = io([WORDS.join(" ")]);
    const request = d.conn.request;
    d.conn.request = async <T>(method: string, params?: unknown) => {
      if (method !== "device.pair.confirm") return request<T>(method, params);
      setTimeout(() => d.say({ type: "pairing_changed", pairingId: "p1", step: "done" }), 1);
      return { applied: false, card: "card_x" } as T;
    };
    expect((await runDevice(["pair"], d.conn, out)).code).toBe(0);
    expect(out.printed.at(-1)).toContain("MOSS or MOSS Code");
  });

  test("--join with no terminal to paste the code in joins nothing", async () => {
    const d = fakeDaemon();
    expect((await runDevice(["pair", "--join"], d.conn, { print: () => {} })).output).toContain("run it in a terminal");
    expect(d.calls).toEqual([]);
  });

  test("an ending other than done is said, and a bad argument is the usage; there is no flag that skips the words", async () => {
    expect((await runDevice(["pair"], fakeDaemon({ end: "failed" }).conn, io(["amber river stone cloud"]))).output).toContain("the pairing ended: refused");
    // A code on the command line is the usage too: it would put the pairing's secret in argv.
    for (const args of [["pair", "--yes"], ["pair", "--join", "ABCD-EFGH"], ["pair", "--join", "x", "--yes"], ["pair", "--no-words"]]) {
      expect((await runDevice(args, fakeDaemon().conn, io(["amber river stone cloud"]))).code).toBe(2);
    }
  });
});

describe("moss device main (lane XC 5c: the person's way back after a main environment restarts with its peer off)", () => {
  test("says which environment is the main one, or that none is", async () => {
    expect((await runDevice(["main"], fakeDaemon().conn, io([]))).output).toContain("no environment is the main one now");
    expect((await runDevice(["main"], fakeDaemon({ mainHolder: "d1" }).conn, io([]))).output).toBe("Server (this environment) is the main environment");
    expect((await runDevice(["main"], fakeDaemon({ mainHolder: "d2" }).conn, io([]))).output).toBe("Laptop is the main environment");
  });

  test("a chosen main that can't be confirmed is named; another environment holding the lease is said in one clause", async () => {
    expect((await runDevice(["main"], fakeDaemon({ main: "d2" }).conn, io([]))).output).toBe("Laptop is the main environment, but it can't be reached right now");
    expect((await runDevice(["main"], fakeDaemon({ main: "d1" }).conn, io([]))).output).toBe("Server (this environment) is the main environment, but it can't be confirmed right now");
    expect((await runDevice(["main"], fakeDaemon({ main: "d2", mainHolder: "d1" }).conn, io([]))).output).toBe("Laptop is the main environment; Server (this environment) runs your bots for now");
    expect((await runDevice(["main"], fakeDaemon({ main: "d2", mainHolder: "d2" }).conn, io([]))).output).toBe("Laptop is the main environment");
  });

  test("main set asks y/N; this environment is made the main at once, another waits for its own card; nothing on a no", async () => {
    const no = fakeDaemon();
    expect((await runDevice(["main", "set", "Server"], no.conn, io(["n"]))).output).toBe("not changed");
    expect(no.calls.map((c) => c.method)).not.toContain("main.set");
    const here = fakeDaemon();
    expect((await runDevice(["main", "set", "Server"], here.conn, io(["y"]))).output).toBe("Server is the main environment now");
    expect(here.calls.find((c) => c.method === "main.set")?.params).toEqual({ device: "d1" });
    const there = fakeDaemon();
    expect((await runDevice(["main", "set", "Laptop"], there.conn, io(["yes"]))).output).toContain("waits for your OK on its card");
    // With no terminal to answer in, nothing is changed.
    const silent = fakeDaemon();
    expect((await runDevice(["main", "set", "Server"], silent.conn, { print: () => {} })).output).toBe("not changed");
    expect(silent.calls.map((c) => c.method)).not.toContain("main.set");
  });

  test("main set prints the engine's sentence when the main environment can't move there, and says nothing changed", async () => {
    const sentence = "Your bots are paused: this environment can't reach your other environments, or the MOSS service that says which environment runs them. They start again as soon as it reaches either.";
    const d = fakeDaemon();
    const conn: DeviceConn = { ...d.conn, request: async <T>(method: string, params?: unknown): Promise<T> => {
      if (method === "main.set") throw Object.assign(new Error(sentence), { code: -32600 });
      return d.conn.request<T>(method, params);
    } };
    const run = await runDevice(["main", "set", "Server"], conn, io(["y"]));
    expect(run).toEqual({ code: 1, output: sentence });
  });

  test("main set refuses a device that doesn't run the engine, an unknown name, two of one name, and a bad form", async () => {
    const phone = fakeDaemon();
    const list = phone.conn.request.bind(phone.conn);
    phone.conn.request = (async (method: string, params?: unknown) => method === "device.list"
      ? { devices: [{ id: "d1", name: "Server", isThis: true, runsCore: true }, { id: "d3", name: "iPhone", runsCore: false }, { id: "d4", name: "Twin", runsCore: true }, { id: "d5", name: "Twin", runsCore: true }] }
      : list(method, params)) as typeof phone.conn.request;
    expect((await runDevice(["main", "set", "iPhone"], phone.conn, io(["y"]))).output).toContain("can't run bots");
    expect((await runDevice(["main", "set", "Twin"], phone.conn, io(["y"]))).output).toContain("2 devices are named Twin");
    expect((await runDevice(["main", "set", "Nope"], phone.conn, io(["y"]))).code).toBe(1);
    expect(phone.calls.map((c) => c.method)).not.toContain("main.set");
    expect((await runDevice(["main", "pick", "Server"], fakeDaemon().conn, io(["y"]))).code).toBe(2);
    expect((await runDevice(["main", "set"], fakeDaemon().conn, io(["y"]))).code).toBe(2);
  });
});

describe("moss device list and revoke", () => {
  test("lists the devices, this one marked; revoke asks y/N and removes only after a yes; never this environment", async () => {
    expect((await runDevice(["list"], fakeDaemon().conn, io([]))).output).toBe("Server (this environment)\nLaptop");
    const no = fakeDaemon();
    expect((await runDevice(["revoke", "Laptop"], no.conn, io(["n"]))).output).toBe("not removed");
    expect(no.calls.map((c) => c.method)).not.toContain("device.revoke");
    const yes = fakeDaemon();
    expect((await runDevice(["revoke", "Laptop"], yes.conn, io(["y"]))).output).toBe("removed Laptop");
    expect(yes.calls.find((c) => c.method === "device.revoke")?.params).toEqual({ id: "d2" });
    expect((await runDevice(["revoke", "Server"], fakeDaemon().conn, io(["y"]))).output).toBe("that is this environment");
    expect((await runDevice(["revoke", "Nope"], fakeDaemon().conn, io(["y"]))).code).toBe(1);
    // One that was off: what becomes of its copies, and what to do if it is lost.
    const away = fakeDaemon();
    const real = away.conn.request.bind(away.conn);
    away.conn.request = (async (method: string, params?: unknown) => method === "device.list"
      ? { devices: [{ id: "d2", name: "Laptop", runsCore: true, online: false }] } : real(method, params)) as typeof away.conn.request;
    expect((await runDevice(["revoke", "Laptop"], away.conn, io(["y"]))).output).toBe("removed Laptop\nIt was off: it deletes its copies of your keys when it is next online. If you lost it, change your keys at their providers.");
    // Two devices of one name: neither is removed, both are listed.
    const twin = fakeDaemon();
    const list = twin.conn.request.bind(twin.conn);
    twin.conn.request = (async (method: string, params?: unknown) => method === "device.list"
      ? { devices: [{ id: "d2", name: "Laptop", kind: "desktop" }, { id: "d9", name: "Laptop", kind: "phone" }] }
      : list(method, params)) as typeof twin.conn.request;
    const both = await runDevice(["revoke", "Laptop"], twin.conn, io(["y"]));
    expect(both.code).toBe(1);
    expect(both.output).toContain("2 devices are named Laptop");
    expect(twin.calls.map((c) => c.method)).not.toContain("device.revoke");
  });

  test("leave asks y/N and says the others hear of it later; add-back brings back one this environment alone had removed, said in the list", async () => {
    const no = fakeDaemon();
    expect((await runDevice(["leave"], no.conn, io(["n"]))).output).toBe("nothing changed");
    expect(no.calls.map((c) => c.method)).not.toContain("device.leave");
    const d = fakeDaemon();
    const list = d.conn.request.bind(d.conn);
    d.conn.request = (async (method: string, params?: unknown) => method === "device.list"
      ? { devices: [{ id: "d1", name: "Server", isThis: true, isMain: true }], removedHere: [{ id: "d7", name: "Old laptop", kind: "desktop" }] }
      : method === "device.leave" || method === "device.addBack" ? (d.calls.push({ method, params }), { applied: true }) : list(method, params)) as typeof d.conn.request;
    expect((await runDevice(["list"], d.conn, io([]))).output).toBe("Server (this environment)  main\nOld laptop  desktop  removed here");
    expect((await runDevice(["leave"], d.conn, io(["y"]))).output).toBe("this environment left your devices");
    expect((await runDevice(["add-back", "Old laptop"], d.conn, io(["y"]))).output).toBe("added Old laptop back");
    expect(d.calls.filter((c) => c.method === "device.addBack").map((c) => c.params)).toEqual([{ id: "d7" }]);
    expect((await runDevice(["add-back", "Nope"], d.conn, io(["y"]))).code).toBe(1);
  });

  test("a device the engine never confirmed is said in the list, and revoke takes it out", async () => {
    const d = fakeDaemon();
    d.conn.request = (async (method: string, params?: unknown) => method === "device.list"
      ? { devices: [{ id: "d1", name: "Server", isThis: true }], unconfirmed: [{ id: "d8", name: "Laptop", kind: "desktop" }] }
      : (d.calls.push({ method, params }), { applied: true })) as typeof d.conn.request;
    expect((await runDevice(["list"], d.conn, io([]))).output).toBe("Server (this environment)\nLaptop  desktop  not confirmed, so it isn't let in: pair it again, or `moss device revoke`");
    expect((await runDevice(["revoke", "Laptop"], d.conn, io(["y"]))).output).toBe("removed Laptop");
    expect(d.calls).toEqual([{ method: "device.revoke", params: { id: "d8" } }]);
  });

  test("an error from the engine is shown plain (control and bidi characters folded)", async () => {
    const d = fakeDaemon();
    d.conn.request = (async () => { throw new Error("bad\u202e\u0007thing"); }) as typeof d.conn.request;
    const r = await runDevice(["list"], d.conn, io([]));
    expect(r.output).toBe("bad thing");
  });

  test("typed words fold spaces, commas, dashes and case", () => {
    expect(typedWords("  Amber,river - STONE  cloud ")).toEqual(WORDS);
  });
});

describe("moss device key reset (lane XC, xc-6b)", () => {
  const answering = (answer: Record<string, unknown>) => {
    const calls: { method: string; params: unknown }[] = [];
    const conn: DeviceConn = {
      onEvent: () => {},
      close: () => {},
      async request<T>(method: string, params?: unknown): Promise<T> {
        calls.push({ method, params });
        return answer as T;
      },
    };
    return { conn, calls };
  };
  const quiet = { print: () => {} };

  test("asks the engine for that program, and says what it did: opened, accepted, a card to answer, or no key yet", async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ opened: true }, /MOSS can register a new key in the next 10 minutes: open MOSS now/],
      [{ accepted: true }, /MOSS's new key is accepted on this environment/],
      [{ card: "card_1" }, /MOSS's new key waits for your OK on its card: answer it in MOSS, or on another of your devices/],
      [{}, /waits for your OK on its card/],
      [{ none: true }, /MOSS holds no key on this environment yet/],
    ];
    for (const [answer, says] of cases) {
      const d = answering(answer);
      const r = await runDevice(["key", "reset", "moss"], d.conn, quiet);
      expect(r.code).toBe(0);
      expect(r.output).toMatch(says);
      expect(d.calls).toEqual([{ method: "device.programKey.reset", params: { program: "moss" } }]);
    }
  });

  test("an unknown program or verb is the usage, and nothing is asked", async () => {
    for (const args of [["key", "reset", "plugin"], ["key", "wipe", "moss"], ["key", "reset"], ["key", "reset", "moss", "extra"]]) {
      const d = answering({ opened: true });
      expect((await runDevice(args, d.conn, quiet)).code).toBe(2);
      expect(d.calls).toEqual([]);
    }
  });
});

describe("moss device folders (lane PW)", () => {
  test("lists the unchecked folders with why (control characters made plain); clears one only after a typed yes", async () => {
    const d = fakeDaemon();
    const listed = await runDevice(["folders"], d.conn, io([]));
    expect(listed.code).toBe(0);
    expect(listed.output).toContain("C:\\Users\\me\\proj");
    expect(listed.output).not.toContain("\u202e");
    const no = fakeDaemon();
    expect((await runDevice(["folders", "clear", "C:\\Users\\me\\proj"], no.conn, io(["n"]))).output).toBe("not cleared");
    expect(no.calls.map((c) => c.method)).not.toContain("computer.peerFolders.clear");
    const yes = fakeDaemon();
    const r = await runDevice(["folders", "clear", "C:\\Users\\me\\proj"], yes.conn, io(["y"]));
    expect(r).toEqual({ code: 0, output: "C:\\Users\\me\\proj is cleared: commands from your other environments may write it again" });
    const silent = fakeDaemon();
    expect((await runDevice(["folders", "clear", "C:\\x"], silent.conn, { print: () => {} })).output).toBe("not cleared");
    expect((await runDevice(["folders", "clear"], fakeDaemon().conn, io([]))).code).toBe(2);
  });
});

test("rename resolves the device name before applying the new name", async () => {
  const d = fakeDaemon();
  expect((await runDevice(["rename", "Server", "Studio"], d.conn, io([]))).code).toBe(0);
  expect(d.calls.at(-1)).toEqual({ method: "device.rename", params: { id: "d1", name: "Studio" } });
});

test("relay reads the current choice and only sends complete changes", async () => {
  expect((await runDevice(["relay", "get"], fakeDaemon().conn, io([]))).output).toBe("n0");
  const d = fakeDaemon();
  await runDevice(["relay", "set", "custom", "https://relay.example"], d.conn, io([]));
  expect(d.calls).toEqual([{ method: "device.relay.set", params: { mode: "custom", url: "https://relay.example" } }]);
  const bad = fakeDaemon();
  expect((await runDevice(["relay", "set", "custom"], bad.conn, io([]))).code).toBe(2);
  expect(bad.calls).toEqual([]);
});
