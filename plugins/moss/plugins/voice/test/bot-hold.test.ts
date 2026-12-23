// What a hold of MOSS's own microphone records: for the bot it names, from the microphone's opening to the release, and the microphone is closed at every end.
import { expect, test } from "bun:test";
import { BotHold } from "../src/bot-hold";
import type { PcmSink } from "../src/recorder";

const settle = () => new Promise((r) => setTimeout(r, 5));
function rig(o: { opens?: Promise<void>; refuses?: Error; limitMs?: number } = {}) {
  const log: string[] = [];
  let sink: PcmSink | undefined;
  const hold = new BotHold({
    source: async (s) => { await o.opens; if (o.refuses !== undefined) throw o.refuses; sink = s; log.push("mic open"); return { stop: () => { log.push("mic closed"); } }; },
    take: async (bot) => { log.push(`turn for ${bot}`); return { done: () => { log.push("turn done"); } }; },
    open: async (id, bot) => { log.push(`stream ${id} ${bot}`); return { write: async (p) => { log.push(`${p.length} bytes`); }, close: async () => { log.push("sent"); }, abort: async () => { log.push("thrown away"); } }; },
    opened: (id) => { log.push(`${id} is open`); },
    failed: (id, why, denied) => { log.push(`${id}: ${why}${denied ? " by the system" : ""}`); },
    words: { refused: "refused", denied: "denied", cut: "cut", tooLong: "too long", stopped: "stopped" }, limitMs: o.limitMs ?? 1_000,
  });
  return { hold, log, say: (n: number) => sink!.chunk(new Uint8Array(n)) };
}

test("held and let go: what was said goes out whole, the microphone and its turn are let go", async () => {
  const r = rig();
  r.hold.down("h1", "luna");
  await settle();
  r.say(320);
  r.hold.up("h1");
  await settle();
  expect(r.log).toEqual(["turn for luna", "stream h1 luna", "mic open", "h1 is open", "320 bytes", "mic closed", "sent", "turn done"]);
  expect(r.hold.recording).toBe(false);
});

test("cancelled, or taken over by another hold: thrown away; another hold's release ends nothing", async () => {
  const r = rig();
  r.hold.down("h1", "luna");
  await settle();
  r.hold.up("h0");
  expect(r.hold.recording).toBe(true);
  r.hold.down("h2", "ada");
  await settle();
  r.hold.cancel("h2");
  await settle();
  expect(r.log.filter((l) => l === "thrown away").length).toBe(2);
  expect(r.log).not.toContain("sent");
  expect(r.log.filter((l) => l === "mic open").length).toBe(r.log.filter((l) => l === "mic closed").length);
});

test("let go while the system still asks for the microphone: it is closed as soon as it opens, and that it opened, or that he refused it, is said", async () => {
  let yes!: () => void;
  const r = rig({ opens: new Promise<void>((done) => { yes = done; }) });
  r.hold.down("h1", "luna");
  await settle();
  r.hold.up("h1");
  await settle();
  yes();
  await settle();
  expect(r.log.slice(-3)).toEqual(["mic open", "mic closed", "h1 is open"]);
  let no!: () => void;
  const refused = rig({ opens: new Promise<void>((done) => { no = done; }), refuses: Object.assign(new Error("no"), { name: "NotAllowedError" }) });
  refused.hold.down("h1", "luna");
  await settle();
  refused.hold.cancel("h1");
  await settle();
  no();
  await settle();
  expect(refused.log.at(-1)).toBe("h1: denied by the system");
});

test("a microphone he didn't allow, one that doesn't open and a hold past the limit each say why", async () => {
  const denied = rig({ refuses: Object.assign(new Error("no"), { name: "NotAllowedError" }) });
  denied.hold.down("h1", "luna");
  const broken = rig({ refuses: new Error("no device") });
  broken.hold.down("h1", "luna");
  const long = rig({ limitMs: 10 });
  long.hold.down("h1", "luna");
  await new Promise((r) => setTimeout(r, 40));
  expect([denied, broken, long].map((r) => r.log.find((l) => l.startsWith("h1: ")))).toEqual(["h1: denied by the system", "h1: refused", "h1: too long"]);
  expect(long.log).toContain("mic closed");
});
