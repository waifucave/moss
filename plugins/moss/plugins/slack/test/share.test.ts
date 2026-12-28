// Two of the person's environments that both wait for Slack: one holds the connection, the other is told where something came. Real lines, shares and watches over one
// made-up Slack, one clock and links of the test's own. Nothing is asked of Slack.
import { describe, expect, test } from "bun:test";
import { MessageWatch, type KeptWatch } from "@waifucave/moss-plugin-sdk/message-watch";
import { SlackLine, type LineSocket } from "../src/line";
import { SlackShare, type Others } from "../src/share";
import { meantFor, slackSource, type SlackFields, type SlackMark } from "../src/source";

const ANNA = "U0ANNA00001", BEN = "U0BEN000002", ME = "U0MYSELF003", GENERAL = "C0GENERAL01", OTHER = "C0OTHER0001", MINUTE = 60_000;
const NAMES: Record<string, string> = { [ANNA]: "Anna Example", [BEN]: "Ben Sample", [ME]: "Me Myself" };
interface Said { ts: string; user: string; text: string; channel: string }

function pair() {
  let now = Date.parse("2026-12-20T09:00:00Z"), timers: { at: number; fn: () => void }[] = [], n = 0, linked = true, older = false;
  const said: Said[] = [], open: { env: string; socket: LineSocket }[] = [], links = new Map<string, Parameters<Others["watch"]>[0]>();
  /** All that went from one environment to the other. */
  const told: { from: string; says: unknown }[] = [];
  const after = (ms: number, fn: () => void): (() => void) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; };
  const settle = async (): Promise<void> => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  const pass = async (ms: number): Promise<void> => {
    const end = now + ms;
    for (;;) {
      await settle();
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      timers = timers.filter((t) => t !== next);
      now = Math.max(now, next.at);
      next.fn();
    }
    now = end;
  };
  const env = (name: string, app = "123.456") => {
    const runs: { routine: string; text: string }[] = [], reads: string[] = [], searches: string[] = [];
    let kept: Record<string, KeptWatch<SlackMark>> = {}, since: number | undefined, share!: SlackShare, watch!: MessageWatch<SlackFields, SlackMark>;
    const other = (): string => (name === "Mac" ? "Mini" : "Mac");
    const line = new SlackLine({
      address: async () => ({ url: "wss://example.slack.com/link" }),
      open: async () => {
        const socket: LineSocket = { send: () => {}, close: () => { const i = open.findIndex((x) => x.socket === socket); if (i >= 0) open.splice(i, 1); } };
        open.push({ env: name, socket });
        after(10, () => socket.onmessage?.(JSON.stringify({ type: "hello", num_connections: open.length })));
        return socket;
      },
      now: () => now, after, heard: (x) => share.lineHeard(x), changed: () => share.lineChanged(),
    });
    share = new SlackShare({
      line, name, app: async () => app, now: () => now, after,
      others: {
        tell: async (says) => { if (!linked || older || !links.has(other())) return []; told.push({ from: name, says }); links.get(other())!({ from: name, says: JSON.parse(JSON.stringify(says)) as unknown }); return [other()]; },
        watch: (fn) => { links.set(name, fn); if (linked && links.has(other())) { fn({ from: other(), up: true }); links.get(other())!({ from: name, up: true }); } },
      },
      heard: (x) => watch.soon((f) => meantFor(f, x)),
      changed: () => { if (share.since !== undefined && share.since !== since) watch.soon(() => true); since = share.since; watch.again(); },
    });
    watch = new MessageWatch<SlackFields, SlackMark>({
      source: slackSource(share), now: () => now, after, wait: async () => {},
      read: async (tool, input) => {
        if (String(input["query"] ?? "").includes("after:")) { searches.push(String(input["query"])); return { ok: true, text: JSON.stringify({ results: "No messages found." }) }; }
        if (tool.startsWith("slack_search")) return { ok: true, text: JSON.stringify({ results: `## Messages (1 results)\nFrom: Me Myself (ID: ${ME})\nMessage_ts: 1765000000.000001\nText:\nhello` }) };
        const channel = String(input["channel_id"]);
        reads.push(channel);
        const all = said.filter((m) => m.channel === channel && Number(m.ts) > Number(input["oldest"] ?? 0)).reverse();
        return { ok: true, text: JSON.stringify({ messages: `Channel: #place (${channel})\n\n${all.map((m) => `=== Message from ${NAMES[m.user]} <a@example.com> (${m.user}) at 2026-12-20 10:00:00 CET === \nMessage TS: ${m.ts}\n${m.text}\n`).join("\n")}`, pagination_info: "End of results - No more pages available.\n" }) };
      },
      fire: async (routine, text) => { runs.push({ routine, text }); },
      kept: { read: () => kept, write: (all) => { kept = structuredClone(all); } },
    });
    const waits = (): void => share.waits(watch.summaries().map(({ fields: f }) => ({ ...(f.in === undefined ? {} : { in: f.in }), ...(f.from === undefined ? {} : { from: f.from }), ...(f.words === undefined ? {} : { words: f.words }) })));
    const arm = async (routine: string, fields: Record<string, unknown>): Promise<void> => { void share.want(true); await pass(10_000); await watch.check(fields); watch.arm(routine, fields); waits(); await pass(10_000); };
    const disarm = async (routine: string): Promise<void> => { watch.disarm(routine); waits(); void share.want(watch.size > 0); await pass(10_000); };
    return { name, line, share, get watch() { return watch; }, runs, reads, searches, arm, disarm };
  };
  /** The other environment's engine doesn't know the stream: it is there, and takes nothing. */
  const isOlder = (): void => { older = true; };
  /** Slack gives each message to one of the connections: the newest here, or the one of the environment that is named. */
  const say = (user: string, channel: string, text: string, to?: string): Said => {
    const m = { ts: `${Math.floor(now / 1000)}.${String(++n).padStart(6, "0")}`, user, channel, text };
    said.push(m);
    const c = open.filter((x) => to === undefined || x.env === to).at(-1);
    c?.socket.onmessage?.(JSON.stringify({ envelope_id: `e${n}`, type: "events_api", payload: { event_id: `Ev${n}`, event: { type: "message", channel, user, text, ts: m.ts, channel_type: channel.startsWith("D") ? "im" : "channel" } } }));
    return m;
  };
  /** The computers sleep: time goes on and nothing runs; what was open is dead without a word. */
  const sleep = async (ms: number): Promise<void> => { now += ms; for (const c of [...open]) delete c.socket.onmessage; open.length = 0; await pass(1); };
  const link = async (on: boolean): Promise<void> => { linked = on; for (const [name, fn] of links) fn({ from: name === "Mac" ? "Mini" : "Mac", up: on }); await pass(on ? 10_000 : 1); };
  return { env, say, isOlder, link, sleep, pass, open, told, holders: () => [...new Set(open.map((x) => x.env))] };
}

describe("two environments wait for Slack", () => {
  test("one holds the connection, and a person anywhere is told of where the routine is, within seconds and once", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    await mac.arm("r_mac", { from: ANNA });
    await mini.arm("r_mini", { from: BEN });
    expect(w.holders()).toEqual(["Mac"]);
    w.say(ANNA, GENERAL, "for the Mac's routine");
    w.say(BEN, OTHER, "for the mini's routine");
    await w.pass(10_000);
    expect(mac.runs.map((r) => r.routine)).toEqual(["r_mac"]);
    expect(mini.runs).toHaveLength(1);
    expect(mini.runs[0]!.text).toContain("for the mini's routine");
    expect(mini.runs[0]!.text).toContain("Ben Sample");
    expect([mac.share.state, mini.share.state]).toEqual(["tells", "tells"]);
    await w.pass(20 * MINUTE);
    expect([mac.runs.length, mini.runs.length]).toEqual([1, 1]);
  });

  test("both start at the same moment: one holds it in the end, and a message is told once", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    void mac.share.want(true);
    void mini.share.want(true);
    await w.pass(20_000);
    await mac.arm("r_mac", { from: ANNA });
    await mini.arm("r_mini", { from: BEN });
    // (Whichever was the first to be connected.)
    expect(w.open).toHaveLength(1);
    w.say(ANNA, GENERAL, "for the Mac");
    w.say(BEN, GENERAL, "for the mini");
    await w.pass(MINUTE);
    expect([mac.runs.length, mini.runs.length]).toEqual([1, 1]);
    expect([mac.share.state, mini.share.state]).toEqual(["tells", "tells"]);
  });

  test("the computers sleep and wake: the connection is opened again, a place is read from where it stood, anywhere is searched once, and nothing is told again", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    await mac.arm("r_mac", { in: GENERAL });
    await mini.arm("r_mini", { from: BEN });
    w.say(ANNA, GENERAL, "before the sleep");
    w.say(BEN, OTHER, "before it too");
    await w.pass(MINUTE);
    expect([mac.runs.length, mini.runs.length]).toEqual([1, 1]);
    await w.sleep(3 * 60 * MINUTE);
    w.say(ANNA, GENERAL, "while they slept");
    await w.pass(2 * MINUTE);
    // (Whichever was the first to be back.)
    expect(w.open).toHaveLength(1);
    expect(mac.runs.map((r) => r.text.includes("before the sleep"))).toEqual([true, false]);
    expect(mac.runs[1]!.text).toContain("while they slept");
    expect(mini.searches).toHaveLength(1);
    w.say(BEN, OTHER, "after it");
    await w.pass(MINUTE);
    expect(mini.runs).toHaveLength(2);
    expect(mini.runs[1]!.text).not.toContain("before it too");
    await w.pass(30 * MINUTE);
    expect([mac.runs.length, mini.runs.length]).toEqual([2, 2]);
  });

  test("the other environment's engine is older: Slack works here as without it, and nobody is told anything", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    w.isOlder();
    await mac.arm("r_mac", { from: ANNA });
    expect(w.holders()).toEqual(["Mac"]);
    w.say(ANNA, GENERAL, "hello");
    await w.pass(30 * MINUTE);
    expect(mac.runs).toHaveLength(1);
    expect(mac.runs[0]!.text).toContain("hello");
    expect(mac.share.state).toBe("tells");
    expect(mini.runs).toEqual([]);
  });

  test("only where it came goes from one to the other: never what was written or who wrote it", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    await mac.arm("r_mac", { in: OTHER });
    await mini.arm("r_mini", { words: "parcel" });
    const m = w.say(ANNA, GENERAL, "the parcel is at the neighbour's");
    w.say(ANNA, GENERAL, "nobody waits for this");
    await w.pass(10_000);
    expect(mini.runs).toHaveLength(1);
    const came = w.told.filter((t) => t.from === "Mac" && "came" in (t.says as object)).map((t) => t.says);
    expect(came).toEqual([{ app: "123.456", came: [[GENERAL, m.ts]] }]);
    expect(JSON.stringify(w.told)).not.toContain("neighbour");
  });

  test("the one that holds it goes: the other opens its own, and looks once for what came between", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    await mac.arm("r_mac", { from: ANNA });
    await mini.arm("r_mini", { from: BEN });
    await w.link(false);
    await w.pass(10_000);
    expect(w.holders().sort()).toEqual(["Mac", "Mini"]);
    expect(mini.share.connected).toBe(true);
    expect(mini.searches).toHaveLength(1);
    w.say(BEN, GENERAL, "to the mini itself", "Mini");
    await w.pass(10_000);
    expect(mini.runs).toHaveLength(1);
  });

  test("apart for a while, each hands the other what came for it, once; then one lets its connection go", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    await mac.arm("r_mac", { from: ANNA });
    await mini.arm("r_mini", { from: BEN });
    await w.link(false);
    await w.pass(10_000);
    w.say(BEN, GENERAL, "Slack gave it to the Mac", "Mac");
    w.say(ANNA, GENERAL, "Slack gave it to the mini", "Mini");
    await w.pass(10_000);
    expect([mac.runs.length, mini.runs.length]).toEqual([0, 0]);
    await w.link(true);
    await w.pass(MINUTE);
    expect([mac.runs.length, mini.runs.length]).toEqual([1, 1]);
    expect(w.holders()).toEqual(["Mac"]);
    await w.pass(30 * MINUTE);
    expect([mac.runs.length, mini.runs.length]).toEqual([1, 1]);
    expect(mac.share.state).toBe("tells");
  });

  test("the routine of the one that holds it is taken away: the other goes on by itself", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini");
    await mac.arm("r_mac", { from: ANNA });
    await mini.arm("r_mini", { from: BEN });
    await mac.disarm("r_mac");
    expect(w.holders()).toEqual(["Mini"]);
    w.say(BEN, GENERAL, "hello");
    await w.pass(10_000);
    expect(mini.runs).toHaveLength(1);
  });

  test("another Slack app is nobody else's: each holds its own", async () => {
    const w = pair(), mac = w.env("Mac"), mini = w.env("Mini", "789.000");
    await mac.arm("r_mac", { from: ANNA });
    await mini.arm("r_mini", { from: BEN });
    expect(w.holders().sort()).toEqual(["Mac", "Mini"]);
    w.say(BEN, GENERAL, "in the Mac's workspace", "Mac");
    await w.pass(MINUTE);
    expect(mini.runs).toEqual([]);
  });
});
