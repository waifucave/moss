// The card methods over lane C's broker as the daemon mounts them (a getter read at each call), and lane K's agent.*
// methods the same way: refused until the parts are up, answered from the one broker and the one set of agents.
import { describe, expect, test } from "bun:test";
import { APPROVALS_METHODS, MOSS_ERR, ERR, peerCallVerdict, type Caller, type Card, type MossRole } from "@waifucave/moss-protocol";
import { gateMossRequest } from "../../src/auth/moss-caller";
import { isContractError } from "../../src/contracts/common";
import { peerCall, type PeerCallDeps } from "../../src/links/peer-call";
import type { AgentManager } from "../../src/agents/manager";
import { lateAgentMethods, type RunningAgents } from "../../src/agents/rpc";
import { cardMethods } from "../../src/approvals/card-methods";
import { MossApprovalBroker } from "../../src/approvals/broker";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { MossConn } from "../../src/ipc/moss";

const bash = (): ApprovalRequest => ({
  kind: "tool", session: "s1", bot: "luna", origin: "user", computers: ["Studio"], effect: "execute", ruleKey: "Bash(git push)",
  fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "git push", language: "sh" } },
});

const conn = (role: MossRole, caller: Caller): MossConn => ({ role, caller }) as unknown as MossConn;
const APP = conn("app", { kind: "user", client: "app" });
const REMOTE = conn("remote", { kind: "user", client: "ios", device: "phone-device-0001" });

async function errorOf(p: unknown): Promise<{ code: number; message: string }> {
  try {
    await p;
  } catch (err) {
    return err as { code: number; message: string };
  }
  throw new Error("didn't fail");
}

/** Raises one card and hands it back with the decision's promise. */
async function raise(broker: MossApprovalBroker): Promise<{ card: Card; decided: Promise<unknown> }> {
  const shown = new Promise<Card>((resolve) => {
    const off = broker.watch((e) => {
      if (e.type === "requested") {
        off();
        resolve(e.card);
      }
    });
  });
  const decided = broker.request(bash());
  return { card: await shown, decided };
}

describe("the person's terminal", () => {
  const terminal = (caller: Caller, ...follows: string[]) => ({ role: "cli", caller, follows: new Map(follows.map((id) => [id, () => {}])) }) as unknown as MossConn;
  const PERSON: Caller = { kind: "user", client: "cli" };

  test("reads the cards of the conversation it follows, and no other", async () => {
    const broker = new MossApprovalBroker({ clock: new FakeClock() }), m = cardMethods(() => broker);
    const { card } = await raise(broker);
    expect(await m["card.list"]!(terminal(PERSON, "s1"), {})).toEqual({ cards: [card] });
    expect(await m["card.list"]!(terminal(PERSON, "s2"), {})).toEqual({ cards: [] });
    expect(await m["card.list"]!(terminal(PERSON), {})).toEqual({ cards: [] });
  });

  test("a terminal that a session started reads none, and no terminal may answer one", async () => {
    const broker = new MossApprovalBroker({ clock: new FakeClock() }), m = cardMethods(() => broker);
    await raise(broker);
    expect(await errorOf(m["card.list"]!(terminal({ kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } as Caller, "s1"), {}))).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    expect(APPROVALS_METHODS.cardList.roles).toContain("cli");
    for (const spec of [APPROVALS_METHODS.cardGet, APPROVALS_METHODS.cardFrame, APPROVALS_METHODS.cardAnswer]) expect(spec.roles as readonly string[]).not.toContain("cli");
  });
});

describe("the card methods", () => {
  test("are refused while the broker isn't up, and answer from it once it is, through the getter", async () => {
    let broker: MossApprovalBroker | undefined;
    const m = cardMethods(() => broker);
    for (const [name, params] of [["card.list", {}], ["card.get", { id: "c1" }], ["card.frame", { id: "c1" }]] as const) {
      expect(await errorOf(m[name]!(APP, params))).toMatchObject({ code: ERR.RETRY, message: expect.stringContaining("isn't running on this environment") });
    }

    broker = new MossApprovalBroker({ clock: new FakeClock() });
    const { card, decided } = await raise(broker);
    expect(await m["card.list"]!(APP, {})).toEqual({ cards: [card] });
    expect(await m["card.get"]!(APP, { id: card.id })).toEqual({ card });
    expect(await errorOf(m["card.get"]!(APP, { id: "nope" }))).toMatchObject({ code: ERR.NOT_FOUND });

    // A sealed frame's answer counts through the app only: from a remote link it is refused, the card stays pending.
    const { channel } = (await m["card.frame"]!(APP, { id: card.id })) as { channel: string };
    const frame = { via: "sealed-frame", frame: channel, input: "click", at: 1 };
    expect(await m["card.answer"]!(REMOTE, { id: card.id, hash: card.hash, option: "approve", proof: frame })).toEqual({ accepted: false, reason: expect.any(String) });
    expect(await m["card.answer"]!(APP, { id: card.id, hash: "0".repeat(64), option: "approve", proof: frame })).toMatchObject({ accepted: false });
    expect(await m["card.answer"]!(APP, { id: card.id, hash: card.hash, option: "approve", proof: frame })).toEqual({ accepted: true });
    expect(await decided).toMatchObject({ allowed: true, by: "card" });

    // Resolved: card.get still draws it, with how it ended; card.frame and card.list no longer have it.
    expect(await m["card.get"]!(APP, { id: card.id })).toEqual({ card, outcome: "approved", option: "approve", resolvedAt: expect.any(Number) });
    expect(await m["card.list"]!(APP, {})).toEqual({ cards: [] });
    expect(await errorOf(m["card.frame"]!(APP, { id: card.id }))).toMatchObject({ code: ERR.NOT_FOUND });
    expect(await m["card.answer"]!(APP, { id: card.id, hash: card.hash, option: "deny", proof: frame })).toMatchObject({ accepted: false });

    // The parts stopped: refused again.
    broker = undefined;
    expect(await errorOf(m["card.list"]!(APP, {}))).toMatchObject({ code: ERR.RETRY });
  });

  test("a user's own device answers only for itself; a paired environment relays another device's signed answer", async () => {
    const seen: { role: string; device?: string }[] = [];
    const clock = new FakeClock();
    const broker = new MossApprovalBroker({ clock, verify: (_card, _a, from) => (seen.push(from), false) });
    const m = cardMethods(() => broker);
    const { card } = await raise(broker);
    const proof = (device: string) => ({ via: "device", device, at: clock.now(), signature: "AAAA" });
    // The phone's own link is phone-device-0001: a proof naming another device is refused before any signature check.
    expect(await m["card.answer"]!(REMOTE, { id: card.id, hash: card.hash, option: "approve", proof: proof("someone-elses-dev") })).toEqual({ accepted: false, reason: "the answer can't come from here" });
    expect(seen).toEqual([]);
    await m["card.answer"]!(REMOTE, { id: card.id, hash: card.hash, option: "approve", proof: proof("phone-device-0001") });
    expect(seen).toEqual([{ role: "remote", device: "phone-device-0001" }]);

    // The laptop relays the phone's signed answer the only way a paired computer can: peer.call, role remote, as a
    // peer caller. It reaches the signature check (the signature binds the phone end to end).
    const deps = peerDeps(m);
    await peerCall(deps, { method: "card.answer", params: { id: card.id, hash: card.hash, option: "approve", proof: proof("a1b2c3d4e5f60718") }, as: { kind: "user", client: "ios", device: "a1b2c3d4e5f60718" }, role: "remote" }, "laptopdevice0001");
    expect(seen).toEqual([{ role: "remote", device: "phone-device-0001" }, { role: "remote", device: "laptopdevice0001" }]);
    await m["card.answer"]!(APP, { id: card.id, hash: card.hash, option: "approve", proof: proof("phone-device-0001") });
    expect(seen.at(-1)).toEqual({ role: "app" });
  });

  test("card.list and card.get are read for the user alone: the spec, the gate, peer.call and the handler", async () => {
    expect(APPROVALS_METHODS.cardList.noSessions).toBe(true);
    expect(APPROVALS_METHODS.cardGet.noSessions).toBe(true);
    const broker = new MossApprovalBroker({ clock: new FakeClock() });
    const m = cardMethods(() => broker);
    const { card } = await raise(broker);
    const phone: Caller = { kind: "user", client: "ios", device: "phone-device-0001" };
    const laptopForUser: Caller = { kind: "peer", device: "laptopdevice0001", asKind: "user" };
    const refusedCallers: Caller[] = [
      { kind: "peer", device: "laptopdevice0001", sessionId: "s_bot", bot: "luna", asKind: "session" },
      { kind: "peer", device: "laptopdevice0001", asKind: "plugin" },
      { kind: "peer", device: "laptopdevice0001", asKind: "core" },
      { kind: "peer", device: "laptopdevice0001" },
    ];
    const bot: Caller = { kind: "session", sessionId: "s_bot", sessionKind: "bot", bot: "luna" };
    for (const method of ["card.list", "card.get"]) {
      expect(gateMossRequest("remote", phone, method)).toBeNull();
      expect(gateMossRequest("remote", laptopForUser, method)).toBeNull();
      for (const c of refusedCallers) expect(gateMossRequest("remote", c, method)).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
      expect(gateMossRequest("app", bot, method)).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
      for (const kind of ["session", "plugin", "core", "peer"]) expect(peerCallVerdict(method, "remote", { kind })).toBe("refused");
      expect(peerCallVerdict(method, "remote", { kind: "user" })).toBe("allowed");
    }
    // The handler checks too.
    for (const c of refusedCallers) {
      expect(await errorOf(m["card.list"]!(conn("remote", c), {}))).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
      expect(await errorOf(m["card.get"]!(conn("remote", c), { id: card.id }))).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    }

    // Over the link's door: a paired computer's session, plugin or core is refused before dispatch; its user lists.
    const deps = peerDeps(m);
    const asLabels: Caller[] = [bot, { kind: "plugin", pluginId: "acme" }, { kind: "core" }];
    for (const as of asLabels) {
      const e = await peerCall(deps, { method: "card.list", params: {}, as, role: "remote" }, "laptopdevice0001").catch((x: unknown) => x);
      expect(isContractError(e, "refused")).toBe(true);
    }
    expect(deps.dispatched).toEqual([]);
    const asUser = await peerCall(deps, { method: "card.list", params: {}, as: { kind: "user", client: "ios", device: "a1b2c3d4e5f60718" }, role: "remote" }, "laptopdevice0001");
    expect(asUser).toEqual({ result: { cards: [card] } });
    expect(deps.dispatched).toEqual([{ kind: "peer", device: "laptopdevice0001", asKind: "user" }]);
    expect(await m["card.list"]!(REMOTE, {})).toEqual({ cards: [card] });
  });
});

/** The link's door over these card methods, with the server's gate in front, as the daemon mounts it. */
function peerDeps(m: Record<string, (conn: MossConn, params: unknown) => unknown>): PeerCallDeps & { dispatched: Caller[] } {
  const dispatched: Caller[] = [];
  return {
    dispatched,
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => Date.now() },
    dispatch: async (method: string, params: unknown, caller: Extract<Caller, { kind: "peer" }>, role: "remote" | "web") => {
      dispatched.push(caller);
      const refused = gateMossRequest(role, caller, method);
      if (refused) throw new Error(refused.message);
      return m[method]!(conn(role, caller), params);
    },
  } as unknown as PeerCallDeps & { dispatched: Caller[] };
}

describe("the agent methods, mounted late", () => {
  test("are refused while no agents run; a contract's failure becomes its JSON-RPC code", async () => {
    let agents: RunningAgents | undefined;
    const m = lateAgentMethods(() => agents, { localDevice: () => "a".repeat(32), definitions: () => [{ id: "reviewer", name: "Reviewer", pluginId: "acme", backend: "fake" }] });
    expect(Object.keys(m).sort()).toEqual(["agent.adoptOutside", "agent.backends", "agent.definitions", "agent.finishProject", "agent.listOutside", "agent.start", "projects.create"]);
    const user = { caller: { kind: "user", client: "app" } as Caller };
    expect(await errorOf(m["agent.definitions"]!({}, user))).toMatchObject({ code: ERR.RETRY, message: expect.stringContaining("aren't running on this environment") });

    agents = { manager: {} as AgentManager, backends: () => [], computer: "Studio" };
    expect(await m["agent.definitions"]!({}, user)).toEqual({ definitions: [{ id: "reviewer", name: "Reviewer", pluginId: "acme", backend: "fake" }] });
    expect(await m["agent.backends"]!({}, user)).toEqual({ backends: [] });
    const refused = await errorOf(m["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/p" }, { caller: { kind: "peer", device: "laptop-device-01" } }));
    expect(refused).toMatchObject({ code: ERR.INVALID_REQUEST, message: "only the user starts a coding session" });
    expect(typeof refused.code).toBe("number");
    expect((await errorOf(m["agent.start"]!({ backend: 7 }, user))).code).toBe(ERR.INVALID_PARAMS);

    agents = undefined;
    expect((await errorOf(m["agent.backends"]!({}, user))).code).toBe(ERR.RETRY);
  });
});

describe("card.pending, the layer's own list of what waits", () => {
  const layer = (pluginId: string) => conn("layer", { kind: "plugin", pluginId });
  test("a plugin sees its own bot's cards as meta only, the bundled tree sees all, another plugin none", async () => {
    const broker = new MossApprovalBroker({ clock: new FakeClock() });
    const m = cardMethods(() => broker, (id) => (id === "moss/island" || id === "mirror-island" ? ["approvals", "approvals.all"] : ["approvals"]));
    const { card } = await raise(broker); // bot "luna"
    const mine = await m["card.pending"]!(layer("luna"), {}) as { cards: { id: string; fields?: unknown }[] };
    expect(mine.cards.map((c) => c.id)).toEqual([card.id]);
    expect(mine.cards[0]!.fields).toBeUndefined();
    expect((await m["card.pending"]!(layer("luna/extra"), {}) as { cards: unknown[] }).cards).toHaveLength(1);
    expect((await m["card.pending"]!(layer("moss/island"), {}) as { cards: unknown[] }).cards).toHaveLength(1);
    // approvals.all without approvals sees nothing of another bot's.
    const alone = cardMethods(() => broker, () => ["approvals.all"]);
    expect(await alone["card.pending"]!(layer("sol"), {})).toEqual({ cards: [] });
    // Any plugin with approvals.all sees them all, whatever its id; the tree's name without it sees none of another bot's.
    expect((await m["card.pending"]!(layer("mirror-island"), {}) as { cards: unknown[] }).cards).toHaveLength(1);
    expect(await m["card.pending"]!(layer("moss/other"), {})).toEqual({ cards: [] });
    expect(await m["card.pending"]!(layer("sol"), {})).toEqual({ cards: [] });
    expect(await m["card.pending"]!(APP, {})).toEqual({ cards: [] });
  });
  test("is refused while the broker isn't up", async () => {
    const m = cardMethods(() => undefined);
    expect(await errorOf(m["card.pending"]!(layer("luna"), {}))).toMatchObject({ code: ERR.RETRY });
  });
});
