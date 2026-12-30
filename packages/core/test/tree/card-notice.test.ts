// The card notice: when a holder's card for a call goes UP (shown to the user on the calling computer) and when it comes DOWN
// (answered, refused or dropped), told to one hook with the call id, the state and the computer whose card it is, and nothing
// else. The calling computer raises the holder's card itself (R1: the holder answers "needs your answer" with the card and the
// caller shows it), so the notice is made there and crosses no link: an older holder has nothing to send, and an older caller
// nothing to ignore. Ordinary rows: up then down; none without a card; down on every way a card ends; only the notice's fields;
// nothing of it on the wire; through the door with a real holder's card.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { botPathsJudge } from "../../src/approvals/bot-check";
import { BotSessionDriver, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { ContractError } from "../../src/contracts/common";
import { askContextOf, askWithNotice, needsAnswer, withAnswer, type CardNoticeInfo } from "../../src/tree/judge";
import { viaPeer } from "../../src/tree/remote";
import { answersFor, makePhone, renderCard, type Phone } from "./answer-support";
import { Cluster, type TestComputer } from "./cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

const need = () => {
  const e = needsAnswer("Beta", "tool.run", { tool: "Bash" }, renderCard, "Beta asks");
  return e;
};
const ASKER = { as: { kind: "core" } } as const;

describe("a card going up and down, as the calling environment knows it", () => {
  test("up before the user is asked, down after the answer, with the environment whose card it is and nothing else", async () => {
    const events: (CardNoticeInfo | "asked")[] = [];
    let runs = 0;
    const out = await withAnswer(async (n) => { events.push("asked"); return { id: "a1", computer: n.computer } as never; }, { ...ASKER, cardNotice: (n) => events.push(n) }, async () => {
      if (runs++ === 0) throw need();
      return "done";
    });
    expect(out).toBe("done");
    expect(events).toEqual([{ state: "up", computer: "Beta" }, "asked", { state: "down", computer: "Beta" }]);
    // Only the state and the computer: no card text, no file names, no tool input.
    for (const e of events) if (e !== "asked") expect(Object.keys(e).sort()).toEqual(["computer", "state"]);
  });

  test("down on every way a card ends: answered, refused (no answer), the ask throwing, the signal dropping it", async () => {
    for (const how of ["answered", "refused", "throws", "dropped"] as const) {
      const states: string[] = [];
      const ac = new AbortController();
      const ask = async () => {
        if (how === "throws") throw new Error("the broker went away");
        if (how === "dropped") { ac.abort(); throw new ContractError("cancelled", "the card was withdrawn"); }
        return how === "answered" ? ({ id: "a" } as never) : null;
      };
      let runs = 0;
      const run = withAnswer(ask, { ...ASKER, signal: ac.signal, cardNotice: (n) => states.push(n.state) }, async () => { if (runs++ === 0) throw need(); return "ok"; });
      if (how === "answered") expect(await run).toBe("ok");
      else await expect(run).rejects.toBeDefined();
      expect([how, states]).toEqual([how, ["up", "down"]]);
    }
  });

  test("no card, no notice: a call that needs no answer, and one that fails some other way", async () => {
    const states: string[] = [];
    const notice = { ...ASKER, cardNotice: (n: CardNoticeInfo) => states.push(n.state) };
    expect(await withAnswer(async () => null, notice, async () => "fine")).toBe("fine");
    await expect(withAnswer(async () => null, notice, async () => { throw new ContractError("not_found", "no such file"); })).rejects.toBeDefined();
    // A holder that refuses outright (nothing an answer lifts) asks nobody.
    await expect(withAnswer(async () => null, notice, async () => { throw new ContractError("refused", "read-only"); })).rejects.toBeDefined();
    // No asker at all: the refusal comes back and nobody is shown anything.
    await expect(withAnswer(undefined, notice, async () => { throw need(); })).rejects.toBeDefined();
    expect(states).toEqual([]);
  });

  test("a notice that throws never fails the call, and the ask context carries the notice as given", async () => {
    let runs = 0;
    const out = await withAnswer(async () => ({ id: "a" }) as never, { ...ASKER, cardNotice: () => { throw new Error("a listener broke"); } }, async () => { if (runs++ === 0) throw need(); return "kept going"; });
    expect(out).toBe("kept going");
    const notice = () => {};
    expect(askContextOf({ as: { kind: "core" }, cardNotice: notice }).cardNotice).toBe(notice);
    expect("cardNotice" in askContextOf({ as: { kind: "core" } })).toBe(false);
    expect(await askWithNotice(async () => null, need().detail as never, { ...ASKER })).toBeNull();
  });
});

describe("nothing of it goes over a link", () => {
  test("a call's in-process notice is never among what a peer is sent (the older holder and the older caller see today's call)", () => {
    const call = { as: { kind: "session", sessionId: "s_1", sessionKind: "bot", bot: "luna" }, level: "ask-risky", cardNotice: () => {} } as never;
    const sent = viaPeer(call);
    expect(Object.keys(sent).sort()).toEqual(["actor", "level", "session"]);
    expect(sent.actor).toBe("bot");
    expect(JSON.stringify(sent)).not.toContain("cardNotice");
    // The same call without a notice is sent as it always was.
    expect(viaPeer({ ...(call as object), cardNotice: undefined } as never)).toEqual(sent);
  });
});

// ---- through the door, with a real holder's card -------------------------------------------------------------------------

async function pair(phone: Phone) {
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", { answers: () => answersFor(phone), askUser: () => phone.ask });
  alpha.bots.push("luna");
  await cluster.join();
  return { alpha, beta };
}

function driverOn(c: TestComputer, onCard: (n: { callId: string; state: "up" | "down"; computer: string }) => void) {
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: c.name, paths: botPaths(c.mossHome, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const n = c.node;
  return new BotSessionDriver(ctx, {
    home: c.mossHome, spawn: (() => { throw new Error("no runtime in this test"); }) as never, canUseTool: allow, sandbox: () => ({}), log: () => {},
    tree: {
      shell: "by-folder",
      directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
      tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc) },
      judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
      onCard,
    },
  });
}

describe("through the door", () => {
  test("a write on Beta that Beta's level asks about: up when its card is shown, down when answered; a read that asks nothing sends nothing; a no also ends in down", async () => {
    if (process.platform === "win32") return;
    const phone = await makePhone();
    const { alpha, beta } = await pair(phone);
    writeFileSync(join(beta.home, "there.txt"), "kept on Beta\n");
    const seen: { callId: string; state: string; computer: string }[] = [];
    const driver = driverOn(alpha, (n) => seen.push(n));
    const sig = new AbortController().signal;
    try {
      const yes = await driver.dispatchRoutedCall({ name: "Write", input: { file_path: "home/Beta/approved.md", content: "yes" }, callId: "call-1" }, sig);
      expect(yes).toMatchObject({ kind: "answered", isError: false });
      expect(readFileSync(join(beta.home, "approved.md"), "utf8")).toBe("yes");
      expect(phone.shown.map((s) => s.computer)).toEqual(["Beta"]);
      expect(seen).toEqual([{ callId: "call-1", state: "up", computer: "Beta" }, { callId: "call-1", state: "down", computer: "Beta" }]);
      // No card, no notice.
      const read = await driver.dispatchRoutedCall({ name: "Read", input: { file_path: "home/Beta/there.txt" }, callId: "call-2" }, sig);
      expect(read).toMatchObject({ kind: "answered", isError: false });
      expect(seen).toHaveLength(2);
      // A no: the card still comes down, and nothing was written.
      phone.deny = true;
      const no = await driver.dispatchRoutedCall({ name: "Write", input: { file_path: "home/Beta/denied.md", content: "no" }, callId: "call-3" }, sig);
      expect(no.kind === "answered" ? no.isError : true).toBe(true);
      expect(existsSync(join(beta.home, "denied.md"))).toBe(false);
      expect(seen.slice(2)).toEqual([{ callId: "call-3", state: "up", computer: "Beta" }, { callId: "call-3", state: "down", computer: "Beta" }]);
      // Only the three fields, in every notice.
      for (const n of seen) expect(Object.keys(n).sort()).toEqual(["callId", "computer", "state"]);
    } finally {
      await driver.stop();
    }
  }, 60_000);

  test("an environment whose level asks nothing: the call goes as today and nothing is told", async () => {
    if (process.platform === "win32") return;
    const phone = await makePhone();
    const { alpha, beta } = await pair(phone);
    await beta.node.registry.setLevel("Beta", "automatic", { via: "terminal" });
    await alpha.node.registry.setLevel("Alpha", "automatic", { via: "terminal" });
    for (let i = 0; i < 100 && alpha.node.registry.get("Beta")?.level !== "automatic"; i++) await Bun.sleep(20);
    const seen: unknown[] = [];
    const driver = driverOn(alpha, (n) => seen.push(n));
    try {
      const out = await driver.dispatchRoutedCall({ name: "Write", input: { file_path: "home/Beta/free.md", content: "free" }, callId: "call-4" }, new AbortController().signal);
      expect(out).toMatchObject({ kind: "answered", isError: false });
      expect(readFileSync(join(beta.home, "free.md"), "utf8")).toBe("free");
      expect(phone.shown).toEqual([]);
      expect(seen).toEqual([]);
    } finally {
      await driver.stop();
    }
  }, 60_000);
});
