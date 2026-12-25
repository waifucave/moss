// The person's message to a bot whose conversation runs on another computer: the sending computer relays it over the link
// (`linkBotRelay.sendUser`) and the computer running the bot takes it by the one door (`session.send`, sessions/kept-there.ts), or, an older
// MOSS, at the door `mountPeerUserMessageDoor` mounts: one handler. Rows are ordinary: "X arrives once", "Y is refused", "Z is read as such".
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { boot, ALPHA_FOLDER, pluginFromFolder, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { mountPeerUserMessageDoor, peerSessionMethods } from "../../bots/rpc";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { ContractError, isContractError } from "../../contracts/common";
import { linkBotRelay, mountSessionDelivery } from "../bot-relay";
import { mountMessageDoor } from "./message-door";
import { makeLinkCluster } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  removeTemps();
});

/** Studio's MOSS is an older one, which has no such door. */
let older = false;

/** Studio runs Alpha's conversation (`b_alpha`) and a coding session (`s_code`); Laptop is where the person types. */
async function setup(opts: { updateGate?: Parameters<typeof peerSessionMethods>[0]["updateGate"]; door?: boolean } = {}) {
  const c = await makeLinkCluster(["Studio", "Laptop"], { clock });
  stops.push(() => c.close());
  const studio = c.devices.get("Studio")!;
  const laptop = c.devices.get("Laptop")!;
  const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
  stops.push(() => b.shutdown());
  b.host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
  const methods = peerSessionMethods({ bots: b.bots, host: b.host, clock: b.clock, devices: studio.registry, ...(opts.updateGate ? { updateGate: opts.updateGate } : {}) });
  if (opts.door !== false) stops.push(mountPeerUserMessageDoor(studio.transport, studio.registry, methods));
  const came: string[] = [];
  if (opts.door !== false && older === false) stops.push(mountMessageDoor({ name: "Studio", host: b.host, methods, dev: studio, came }));
  const relay = linkBotRelay({ transport: laptop.transport, registry: laptop.registry, self: () => "Laptop" });
  const send = (session: string, message: { text: string; clientMessageId: string; images?: { n: number; path: string }[] }) => {
    const sentAt = b.clock.now();
    return relay.sendUser("Studio", session, { message: { ...message, sentAt }, device: laptop.id, sentAt });
  };
  const userInputs = (id: string) => b.host.history(id).filter((r) => r.type === "input" && r.input.from === "user");
  return { b, studio, laptop, relay, send, userInputs, c, came };
}

for (const way of ["by the one door", "to an older MOSS, at its own door"]) describe(`the person's message to a bot that runs on another environment, ${way}`, () => {
  beforeAll(() => { older = way !== "by the one door"; });

  test("it is taken once at the environment running the bot, and a resend with the same id lands nothing new", async () => {
    const t = await setup();
    const first = await t.send("b_alpha", { text: "ship it", clientMessageId: "m-ship" });
    expect(first.seq).toBeGreaterThanOrEqual(0);
    const again = await t.send("b_alpha", { text: "ship it", clientMessageId: "m-ship" });
    expect(again).toEqual(first);
    expect(t.came).toEqual(older ? [] : ["session.send", "session.send"]);
    expect(t.userInputs("b_alpha")).toHaveLength(1);
    expect(t.b.drivers.for("b_alpha").turns).toHaveLength(1);
    expect(t.userInputs("b_alpha")[0]).toMatchObject({ input: { text: "ship it", device: t.laptop.id, relayed: { by: t.laptop.id } } });
  });

  test("a coding session this environment runs takes it too, once; a side thread refuses it in its own words; an unknown session is not found", async () => {
    const t = await setup();
    const first = await t.send("s_code", { text: "hello", clientMessageId: "m-code" });
    expect((await t.send("s_code", { text: "hello", clientMessageId: "m-code" }))).toEqual(first);
    expect(t.userInputs("s_code")).toHaveLength(1);
    expect(t.userInputs("s_code")[0]).toMatchObject({ input: { text: "hello", relayed: { by: t.laptop.id } } });
    t.b.host.open({ id: "t_check01", kind: "side-thread", bot: "alpha", computer: "Studio", title: "Check" }, new FakeSessionDriver());
    const side = await t.send("t_check01", { text: "hello", clientMessageId: "m-side" }).catch((e: unknown) => e);
    expect(isContractError(side, "refused")).toBe(true);
    expect((side as ContractError).message).toContain("a side thread takes no messages from the user");
    expect(t.userInputs("t_check01")).toHaveLength(0);
    const missing = await t.send("b_nobody", { text: "hello", clientMessageId: "m-none" }).catch((e: unknown) => e);
    expect(isContractError(missing, "not_found")).toBe(true);
  });

  test("a message the receiver finds badly formed is refused as invalid (final), not as a failure that is tried again", async () => {
    const t = await setup();
    const err = await t.send("b_alpha", { text: "look", clientMessageId: "m-img", images: [{ n: 1, path: "/tmp/a.png" }] }).catch((e: unknown) => e);
    expect(isContractError(err, "invalid")).toBe(true);
    expect((err as ContractError).message).toContain("can't carry images");
    expect(t.userInputs("b_alpha")).toHaveLength(0);
  });

  test("while that environment restarts for an update it answers busy with its reason, and nothing is taken", async () => {
    const gate = {
      register: () => () => {}, onReopen: () => () => {},
      beforeTurn() { throw Object.assign(new Error("MOSS is restarting for an update"), { code: "daemon_shutting_down", reason: "update-restarting", retry: true }); },
    };
    const t = await setup({ updateGate: gate });
    const err = await t.send("b_alpha", { text: "now", clientMessageId: "m-upd" }).catch((e: unknown) => e);
    expect(isContractError(err, "busy")).toBe(true);
    expect((err as ContractError).detail).toMatchObject({ reason: "update-restarting" });
    expect(t.userInputs("b_alpha")).toHaveLength(0);
  });

  test("from a device that isn't registered, or was revoked, or runs no core, the door refuses and takes nothing", async () => {
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    stops.push(() => b.shutdown());
    const methods = peerSessionMethods({ bots: b.bots, host: b.host, clock: b.clock });
    let door: ((raw: unknown, from: string) => Promise<unknown>) | undefined;
    const transport = { handle: (_m: string, fn: (raw: unknown, from: string) => Promise<unknown>) => { door = fn; return () => {}; } };
    const records: Record<string, { revokedAt?: number; runsCore: boolean }> = {
      paired: { runsCore: true }, revoked: { runsCore: true, revokedAt: 5 }, phone: { runsCore: false },
    };
    mountPeerUserMessageDoor(transport as never, { get: (id: string) => records[id] as never }, methods);
    const raw = { id: "b_alpha", message: { text: "hi", clientMessageId: "m-door", sentAt: b.clock.now() }, device: "dev00000000000000", sentAt: b.clock.now() };
    for (const from of ["stranger", "revoked", "phone"]) {
      const err = await door!(raw, from).catch((e: unknown) => e);
      expect(isContractError(err, "refused")).toBe(true);
    }
    expect(b.host.history("b_alpha").some((r) => r.type === "input" && r.input.from === "user")).toBe(false);
    // The paired computer's own message is taken.
    expect(await door!(raw, "paired")).toMatchObject({ seq: expect.any(Number) });
    expect(b.host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "user")).toHaveLength(1);
  });

  test("an environment on an older MOSS (it has the delivery door, not this one) is read as older: refused in plain words, never asleep", async () => {
    const t = await setup({ door: false });
    stops.push(mountSessionDelivery(t.studio.transport, t.studio.registry, async () => ({ disposition: "folded", seq: 1 })));
    const err = await t.send("b_alpha", { text: "hi", clientMessageId: "m-old" }).catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as ContractError).message).toBe("Not delivered: Studio's MOSS is older and can't take a message from another environment; update MOSS on Studio, then send it again");
  });

  test("an environment with no doors up at all is still asleep, with the draft kept", async () => {
    const t = await setup({ door: false });
    const err = await t.send("b_alpha", { text: "hi", clientMessageId: "m-down" }).catch((e: unknown) => e);
    expect(isContractError(err, "bot_asleep")).toBe(true);
  });

  describe("the answer comes within the limit counted from the send's start", () => {
    const registry = { list: () => [{ id: "devstudio000000000", runsCore: true, computer: "Studio" }] } as unknown as Parameters<typeof linkBotRelay>[0]["registry"];
    const message = { text: "hi", clientMessageId: "m-limit", sentAt: 5 };
    function slow(o: { dialMs: number }) {
      const asked: number[] = [];
      const link = { request: (_m: string, _p: unknown, x?: { timeoutMs?: number }) => new Promise<never>((_r, reject) => { asked.push(x?.timeoutMs ?? -1); setTimeout(() => reject(new ContractError("timeout", "no answer")), x?.timeoutMs ?? 60_000); }) };
      const transport = { connect: async () => { await Bun.sleep(o.dialMs); return link; } } as unknown as Parameters<typeof linkBotRelay>[0]["transport"];
      return { asked, relay: linkBotRelay({ transport, registry, self: () => "Laptop", userAnswerMs: 500 }) };
    }

    test("a request that hangs is answered Not confirmed within the limit, never asleep", async () => {
      const t = slow({ dialMs: 100 });
      const at = Date.now();
      const err = await t.relay.sendUser("Studio", "b_alpha", { message, device: "devlaptop000000000", sentAt: 5 }).catch((e: unknown) => e);
      expect((err as Error).message).toBe("Not confirmed: Studio went off while it was sent; it may or may not have arrived");
      expect(isContractError(err, "computer_offline")).toBe(true);
      expect(Date.now() - at).toBeLessThan(1_200);
      expect(t.asked).toHaveLength(1);
      expect(t.asked[0]!).toBeLessThanOrEqual(400);
    });

    test("a dial that uses the whole limit is answered at once and nothing is sent", async () => {
      const t = slow({ dialMs: 650 });
      const at = Date.now();
      const err = await t.relay.sendUser("Studio", "b_alpha", { message, device: "devlaptop000000000", sentAt: 5 }).catch((e: unknown) => e);
      expect(isContractError(err, "bot_asleep")).toBe(true);
      expect(Date.now() - at).toBeLessThan(1_200);
      expect(t.asked).toEqual([]);
    });

    /** A computer that serves no door for the person's message, after `afterMs`; its delivery door (the older-MOSS probe) never answers. */
    function noDoor(o: { afterMs: number }) {
      const asked: { method: string; timeoutMs: number }[] = [];
      const link = {
        request: (method: string, _p: unknown, x?: { timeoutMs?: number }) => new Promise<never>((_r, reject) => {
          asked.push({ method, timeoutMs: x?.timeoutMs ?? -1 });
          if (method === "link.agent.place") reject(new ContractError("not_found", "this environment serves no `link.agent.place`"));
          else if (method === "peer.session.send") setTimeout(() => reject(new ContractError("not_found", "this environment serves no `peer.session.send`")), o.afterMs);
          else setTimeout(() => reject(new ContractError("timeout", "no answer")), x?.timeoutMs ?? 60_000);
        }),
      };
      const transport = { connect: async () => link } as unknown as Parameters<typeof linkBotRelay>[0]["transport"];
      return { asked, relay: linkBotRelay({ transport, registry, self: () => "Laptop", userAnswerMs: 500 }) };
    }

    test("the older-MOSS probe is held to what is left of the limit: a delivery door that never answers is read as asleep inside it", async () => {
      const t = noDoor({ afterMs: 100 });
      const at = Date.now();
      const err = await t.relay.sendUser("Studio", "b_alpha", { message, device: "devlaptop000000000", sentAt: 5 }).catch((e: unknown) => e);
      expect(isContractError(err, "bot_asleep")).toBe(true);
      expect(Date.now() - at).toBeLessThan(1_200);
      const probe = t.asked.find((a) => a.method === "link.session.deliver");
      expect(probe).toBeDefined();
      expect(probe!.timeoutMs).toBeLessThanOrEqual(400);
    });

    test("a limit already spent when the receiver says it serves no door is asleep in the usual words, and no probe is sent", async () => {
      const t = noDoor({ afterMs: 560 });
      const err = await t.relay.sendUser("Studio", "b_alpha", { message, device: "devlaptop000000000", sentAt: 5 }).catch((e: unknown) => e);
      expect(isContractError(err, "bot_asleep")).toBe(true);
      expect((err as Error).message).toBe("can't reach Studio, the environment running the bot");
      expect(t.asked.map((a) => a.method)).toEqual(["link.agent.place", "peer.session.send"]);
    });
  });
});
