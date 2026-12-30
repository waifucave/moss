// A computer's own sockets to the handshake (a pair's, the account's): one whose pings go unanswered is given up and opened again, and one that answers stays.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { FileDeviceRegistry } from "../../devices/registry";
import type { AccountDirectory } from "../account-directory";
import { DirectoryDriver } from "../directory-driver";
import type { HandshakeDirectory } from "../handshake-directory";
import { CLOSE_STALE, keepSocket } from "../kept-socket";

const PING = 20;
afterEach(() => { setSystemTime(); });

/** A socket that is open and answers its pings, or stays silent and never says that it closed. */
class FakeSocket extends EventTarget {
  static made: FakeSocket[] = [];
  static silent = (_n: number): boolean => false;
  readyState = 1;
  pings = 0;
  readonly closedWith: (number | undefined)[] = [];
  readonly #silent: boolean;
  constructor(readonly url: string) {
    super();
    this.#silent = FakeSocket.silent(FakeSocket.made.push(this));
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(text: string): void {
    if (text !== "ping") return;
    this.pings++;
    if (!this.#silent) queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: "pong" })));
  }
  close(code?: number): void { this.closedWith.push(code); }
}
const Socket = FakeSocket as unknown as typeof WebSocket;

async function until(cond: () => boolean, what: string): Promise<void> {
  for (const end = performance.now() + 10_000; !cond();) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("a socket whose pings go unanswered", () => {
  test("is given up once, as stale; one that answers stays for as long as it does", async () => {
    FakeSocket.made = [];
    FakeSocket.silent = (n) => n === 1;
    // The clock is the row's own: only what it moves makes a socket silent, however slow the machine is.
    const from = Date.now();
    setSystemTime(new Date(from));
    const closes: [string, number][] = [];
    const quiet = new Socket("wss://hs.test/quiet"), live = new Socket("wss://hs.test/live");
    const stops = [keepSocket(quiet, (c) => closes.push(["quiet", c]), PING), keepSocket(live, (c) => closes.push(["live", c]), PING)];
    const [q, l] = FakeSocket.made as [FakeSocket, FakeSocket];
    for (let n = 1; n <= 4; n++) {
      const had = l.pings;
      setSystemTime(new Date(from + n * PING));
      await until(() => l.pings > had, "a ping that is answered");
    }
    expect(closes).toEqual([["quiet", CLOSE_STALE]]);
    expect([q.closedWith, l.closedWith]).toEqual([[CLOSE_STALE], []]);
    // Its close comes late, or never: nobody hears of it twice.
    q.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    expect(closes).toHaveLength(1);
    for (const stop of stops) stop();
  });

  test("the account's socket and a pair's are opened again", async () => {
    FakeSocket.made = [];
    FakeSocket.silent = (n) => n === 1;
    const registry = {
      pairs: () => [{ pairId: "p", peer: "laptop", registeredAt: 1 }], pairWith: () => ({ pairId: "p", peer: "laptop", registeredAt: 1 }), get: () => ({}), watch: () => () => undefined,
    } as unknown as FileDeviceRegistry;
    let dials = 0;
    const pairs = {
      publish: async () => 0, poll: async () => [],
      connectSocket: async (_d: string, closed: (code: number) => void) => { if (++dials === 1) setTimeout(() => closed(CLOSE_STALE), 0); return () => undefined; },
    } as unknown as HandshakeDirectory;
    const account = { publish: async () => undefined, poll: async () => [], ticket: async () => "wss://hs.test/account", takeFrame: async () => undefined } as unknown as AccountDirectory;
    const d = new DirectoryDriver({ registry, pairs, account, signedIn: async () => true, refresh: async () => undefined, republishMs: 3_600_000, backoffMs: [1], WebSocket: Socket, pingMs: PING });
    d.start();
    await until(() => FakeSocket.made.length === 1, "the account's socket");
    setSystemTime(new Date(Date.now() + 10 * PING));
    await until(() => FakeSocket.made.length === 2 && dials === 2, "both to be opened again");
    expect(FakeSocket.made[0]!.closedWith).toEqual([CLOSE_STALE]);
    d.close();
  });
});
