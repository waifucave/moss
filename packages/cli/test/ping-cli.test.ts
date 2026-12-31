// `moss ping` (src/ping-cli.ts): what it takes, what it says and its exit codes, over a stand-in for the engine.
import { expect, test } from "bun:test";
import { afterText, parsePingArgs, runCommand, runPing, type PingDeps } from "../src/ping-cli";
import { LOST, NOT_RUNNING } from "../src/command-failure";

const luna = { id: "b_luna", kind: "bot", name: "Luna", computer: "Studio" } as const;
function world(answer: (params: Record<string, unknown>, n: number) => unknown) {
  const asked: Record<string, unknown>[] = [], out: string[] = [], err: string[] = [];
  const d: PingDeps = { call: async (method, params) => { expect(method).toBe("session.ping"); asked.push(params as Record<string, unknown>); return answer(params as Record<string, unknown>, asked.length); }, out: (l) => out.push(l), err: (l) => err.push(l), sleep: async () => {} };
  return { asked, out, err, ping: (...argv: string[]) => runPing(argv, d), d };
}
const sent = (state: string) => () => ({ state, targets: [luna] });
const refused = (message: string) => { throw Object.assign(new Error(message), { code: -32000 }); };

test("what it takes", () => {
  expect(parsePingArgs(["luna", "The", "build", "is", "done"])).toEqual({ to: "luna", text: "The build is done", now: false, json: false });
  expect(parsePingArgs(["luna", "Hi", "--now", "--json"])).toEqual({ to: "luna", text: "Hi", now: true, json: true });
  // What stands after the two dashes is the command's, its flags too.
  expect(parsePingArgs(["luna", "--after", "--", "npm", "test", "--json"])).toEqual({ to: "luna", text: "", now: false, json: false, command: ["npm", "test", "--json"] });
  for (const wrong of [[], ["luna"], ["luna", "Hi", "--soon"], ["luna", "Hi", "--after"], ["luna", "Hi", "--after", "--"], ["luna", "Hi", "--", "ls"]]) expect(parsePingArgs(wrong)).toBeUndefined();
});

test("it says where it went, and what becomes of it", async () => {
  for (const [state, said] of [
    ["started", "Sent to Luna (b_luna) on Studio: it is working on it."], ["joined", "Sent to Luna (b_luna) on Studio: it joined the running turn."],
    ["queued", "Sent to Luna (b_luna) on Studio: it is read when the running turn ends."], ["waiting", "Studio can't be reached now. The ping to Luna (b_luna) on Studio waits and arrives when it is back."],
  ] as const) {
    const w = world(sent(state));
    expect([await w.ping("luna", "Hi"), w.out, w.err]).toEqual([0, [said], []]);
  }
});

test("--json answers a program", async () => {
  const w = world(sent("waiting"));
  expect(await w.ping("luna", "Hi", "--json")).toBe(0);
  expect(JSON.parse(w.out[0]!)).toEqual({ ok: true, state: "waiting", to: luna });
  const no = world(() => refused('No bot or session is called "x", here or on your other environments.'));
  expect(await no.ping("x", "Hi", "--json")).toBe(1);
  expect(JSON.parse(no.out[0]!)).toEqual({ ok: false, error: 'No bot or session is called "x", here or on your other environments.' });
});

test("a name that fits several lists them and sends nothing", async () => {
  const w = world(() => ({ state: "several", targets: [luna, { id: "c_1", kind: "session", name: "Luna site", computer: "Laptop" }] }));
  expect(await w.ping("lun", "Hi")).toBe(1);
  expect(w.err).toEqual(["“lun” fits more than one. Nothing was sent; use the whole name or the id:", "  Luna (b_luna) on Studio", "  Luna site (c_1) on Laptop"]);
});

test("an answer that got lost is asked for again under the same id; a refusal is final", async () => {
  const w = world((_p, n) => { if (n === 1) throw new Error(LOST); return sent("started")(); });
  expect(await w.ping("luna", "Hi")).toBe(0);
  expect(w.asked).toHaveLength(2);
  expect(w.asked[0]!["id"]).toBe(w.asked[1]!["id"]);
  const no = world(() => refused("no"));
  expect([await no.ping("luna", "Hi"), no.asked.length, no.err]).toEqual([1, 1, ["no"]]);
});

test("an engine that isn't running fails a plain ping at once, and is waited for after a command", async () => {
  const down = (n: number) => world((_p, i) => { if (i < n) throw new Error(NOT_RUNNING); return sent("started")(); });
  const w = down(3);
  expect([await w.ping("luna", "Hi"), w.asked.length]).toEqual([1, 1]);
  const after = down(3);
  after.d.run = async () => ({ code: 0, tail: "", tookMs: 0 });
  expect([await after.ping("luna", "--after", "--", "true"), after.asked.length]).toEqual([0, 3]);
});

test("--after pings with the exit code and the end of the output, and ends with the command's own code", async () => {
  const w = world(sent("started"));
  w.d.run = async (command) => { expect(command).toEqual(["make", "all"]); return { code: 2, tail: "one\n\u001b[31mfailed\u001b[0m\n", tookMs: 61_000 }; };
  expect(await w.ping("luna", "Nightly build", "--after", "--", "make", "all")).toBe(2);
  expect(w.asked[0]!["text"]).toBe("Nightly build\n\nThe command `make all` ended with exit code 2 after 1 min 1 s.\nIts output:\none\nfailed");
  // Beside the command's own output, on stderr.
  expect([w.out, w.err.length]).toEqual([[], 1]);
});

test("long output is cut to its end, and a command that can't be started is said so", async () => {
  const text = afterText("", ["x"], { code: 0, tail: "a".repeat(5_000) + "z", tookMs: 0 });
  expect(text).toContain("The end of its output:");
  expect(text).toEndWith("az");
  expect(text.length).toBeLessThan(4_200);
  const ran = await runCommand(["moss-no-such-program"], { toErr: true });
  expect(ran.code).toBe(127);
  expect(afterText("", ["moss-no-such-program"], ran)).toStartWith("The command `moss-no-such-program` couldn't be started:");
});

test("a real command's code and output come back", async () => {
  const ran = await runCommand([process.execPath, "-e", "console.log('hello'); process.exit(3)"], { toErr: true });
  expect([ran.code, ran.tail.trim()]).toEqual([3, "hello"]);
});
