// A card about a paired device (the "Revoke this device?" card, a removal's cosign) never reaches that device and can't be answered by it:
// not listed, not read, not sent as an event (nor replayed to a connection that subscribes late), and refused at the engine by the answering
// device's id. Another device sees and answers it as before.
import { describe, expect, test } from "bun:test";
import { programAnswerKeyStatement, programCardAnswerSigningInput, type Caller, type MossRole } from "@waifucave/moss-protocol";
import { approvalCoreEvents } from "../../src/approvals/core-events";
import { cardMethods } from "../../src/approvals/card-methods";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { deviceProofVerifier, type ApprovalRequest } from "../../src/contracts/approval-broker";
import { FakeDeviceRegistry } from "../../src/contracts/fakes/device-registry";
import { toBase64 } from "../../src/identity/bytes";
import { generateEd25519 } from "../../src/identity/keys";
import { ProgramKeyTable } from "../../src/surfaces/program-keys";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { deviceOfConn, sendCoreEvent } from "../../src/ipc/core-events";
import type { MossConn } from "../../src/ipc/moss";

const LOST = "lost-phone-device-01";
const MINE = "mine-phone-device-01";

const revoke = (about?: string): ApprovalRequest => ({
  kind: "change", origin: "user", computers: [], effect: "other", change: "device-revoke", ...(about === undefined ? {} : { aboutDevice: about }),
  fields: { title: { type: "text", text: "Revoke this device?" } },
});
const conn = (role: MossRole, caller: Caller, areas = ["approvals"]): MossConn & { got: unknown[] } => {
  const got: unknown[] = [];
  return { role, caller, areas: new Set(areas), notify: (_m: string, p: unknown) => void got.push(p), got } as unknown as MossConn & { got: unknown[] };
};
const phone = (device: string) => conn("remote", { kind: "user", client: "ios", device });

async function raised(broker: MossApprovalBroker, req: ApprovalRequest) {
  const decided = broker.request(req);
  await Promise.resolve();
  return { card: broker.cards().at(-1)!, decided };
}

describe("a card about a device", () => {
  test("only the local app's signed answer on its own connection approves an add card", async () => {
    const clock = new FakeClock({ start: Date.now() });
    const { registry, device } = await FakeDeviceRegistry.create({ clock });
    const keys = new ProgramKeyTable();
    const key = generateEd25519();
    const sign = (s: string) => toBase64(key.sign(new TextEncoder().encode(s)));
    const registration = { device: device.id, program: "moss" as const, publicKey: toBase64(key.publicKey), held: "none" as const };
    await keys.register({ ...registration, signature: sign(programAnswerKeyStatement(registration)) });
    const broker = new MossApprovalBroker({ clock, localDevice: device.id, verify: deviceProofVerifier(registry, keys) });
    const logs: string[] = [];
    const methods = cardMethods(() => broker, undefined, { log: (line) => logs.push(line) });
    const app = Object.assign(conn("app", { kind: "user", client: "app" }), { program: "moss" as const });
    const { card, decided } = await raised(broker, {
      kind: "change", origin: "user", computers: [], effect: "other", change: "device-add", computersOnly: { thisOnly: true },
      fields: { title: { type: "text", text: "Add this device?" } },
    });
    const at = clock.now(), option = card.options[0]!.id;
    const signature = sign(programCardAnswerSigningInput({ program: "moss", id: card.id, hash: card.hash, option, at, children: [] }));
    const proof = { via: "device" as const, program: "moss" as const, device: device.id, at, signature };
    const answer = { id: card.id, hash: card.hash, option, proof };
    const send = methods["card.answer"]!;
    expect(await broker.answer(card.id, { hash: card.hash, optionId: option, proof }, { role: "remote", device: MINE })).toBe("bad-origin");
    expect(await send(phone(MINE), answer)).toMatchObject({ accepted: false });
    expect(await send(app, { ...answer, proof: { ...proof, device: MINE } })).toMatchObject({ accepted: false });
    expect(await send(app, { ...answer, proof: { ...proof, signature: sign("another answer") } })).toMatchObject({ accepted: false });
    expect(logs).toEqual(["bad-origin", "bad-origin", "bad-proof"].map((why) => `card ${card.id} answer refused: ${why}`));
    expect(await send(app, answer)).toEqual({ accepted: true });
    await expect(decided).resolves.toMatchObject({ allowed: true });
  });

  test("with approvals kept off the phones, a card is on no phone, and on a computer as before", async () => {
    let phones = true;
    const broker = new MossApprovalBroker({ clock: new FakeClock(), deviceKind: (id) => (id === MINE ? "phone" : "desktop"), phonesAnswer: () => phones });
    const mine = phone(MINE), laptop = phone("laptop-device-0001"), app = conn("app", { kind: "user", client: "app" });
    approvalCoreEvents(broker, (event, opts) => sendCoreEvent({ connections: () => [mine, laptop, app][Symbol.iterator](), now: () => 1 }, event, opts), () => 1);
    const list = async (c: MossConn) => ((await cardMethods(() => broker)["card.list"]!(c, {})) as { cards: unknown[] }).cards.length;
    phones = false;
    const { card } = await raised(broker, revoke());
    expect([mine.got.length, laptop.got.length, app.got.length]).toEqual([0, 1, 1]);
    expect([await list(mine), await list(laptop), await list(app)]).toEqual([0, 1, 1]);
    const proof = { via: "device" as const, device: MINE, at: 1, signature: "" };
    expect(await broker.answer(card.id, { hash: card.hash, optionId: card.options[0]!.id, proof }, { role: "remote", device: MINE })).toBe("bad-origin");
    phones = true;
    expect(await list(mine)).toBe(1);
  });

  test("the events go to every connection but that device's, resolved too; the replay to a late subscriber leaves it out", async () => {
    const broker = new MossApprovalBroker({ clock: new FakeClock() });
    const lost = phone(LOST), mine = phone(MINE), app = conn("app", { kind: "user", client: "app" });
    const r = { connections: () => [lost, mine, app][Symbol.iterator](), now: () => 1 };
    const off = approvalCoreEvents(broker, (event, opts) => sendCoreEvent(r, event, opts), () => 1);
    const { card } = await raised(broker, revoke(LOST));
    expect(lost.got).toEqual([]);
    expect(mine.got.map((e) => (e as { type: string }).type)).toEqual(["card_requested"]);
    expect(app.got.map((e) => (e as { type: string }).type)).toEqual(["card_requested"]);
    // Answered by another device: the lost phone isn't told that either.
    await broker.answer(card.id, { optionId: card.options[0]!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
    expect(lost.got).toEqual([]);
    expect(mine.got.map((e) => (e as { type: string }).type)).toEqual(["card_requested", "card_resolved"]);
    // A card about no device goes to all.
    await raised(broker, revoke());
    expect(lost.got.map((e) => (e as { type: string }).type)).toEqual(["card_requested"]);
    off();
    expect(deviceOfConn(lost)).toBe(LOST);
    expect(deviceOfConn(app)).toBeUndefined();
  });

  test("card.list and card.get hide it from that device, card.answer refuses it by its id; another device sees and answers it", async () => {
    const clock = new FakeClock();
    const broker = new MossApprovalBroker({ clock, verify: () => true });
    const methods = cardMethods(() => broker);
    const { card, decided } = await raised(broker, revoke(LOST));
    const lost = phone(LOST), mine = phone(MINE);
    expect(((await methods["card.list"]!(lost, {})) as { cards: unknown[] }).cards).toEqual([]);
    expect(((await methods["card.list"]!(mine, {})) as { cards: { id: string }[] }).cards.map((c) => c.id)).toEqual([card.id]);
    await expect(methods["card.get"]!(lost, { id: card.id }) as Promise<unknown>).rejects.toThrow(/no card/);
    expect(((await methods["card.get"]!(mine, { id: card.id })) as { card: { id: string } }).card.id).toBe(card.id);
    const proof = (device: string) => ({ via: "device" as const, device, at: clock.now(), signature: "AAAA" });
    // The verifier here says yes to everything: it is the engine's own id check that refuses.
    expect(await methods["card.answer"]!(lost, { id: card.id, hash: card.hash, option: "deny", proof: proof(LOST) })).toMatchObject({ accepted: false });
    expect(broker.cards().map((c) => c.id)).toEqual([card.id]);
    expect(await methods["card.answer"]!(mine, { id: card.id, hash: card.hash, option: card.options[0]!.id, proof: proof(MINE) })).toEqual({ accepted: true });
    await expect(decided).resolves.toMatchObject({ allowed: true });
    // Read after it resolved: still not the lost phone's.
    await expect(methods["card.get"]!(lost, { id: card.id }) as Promise<unknown>).rejects.toThrow(/no card/);
  });

  test("a card only an environment answers: no phone is sent, listed or shown it (the named one, its other app, another phone), an environment and this environment's app are; the asking phone is", async () => {
    const kinds: Record<string, string> = { [LOST]: "phone", [MINE]: "phone", "second-phone-device-01": "phone", "laptop-desktop-device-01": "desktop" };
    const broker = new MossApprovalBroker({ clock: new FakeClock(), verify: () => true, deviceKind: (id) => kinds[id] });
    const methods = cardMethods(() => broker);
    const lost = phone(LOST), mine = phone(MINE), second = phone("second-phone-device-01");
    const laptop = conn("remote", { kind: "user", client: "app", device: "laptop-desktop-device-01" }), app = conn("app", { kind: "user", client: "app" });
    const r = { connections: () => [lost, mine, second, laptop, app][Symbol.iterator](), now: () => 1 };
    const off = approvalCoreEvents(broker, (event, opts) => sendCoreEvent(r, event, opts), () => 1);
    const { card, decided } = await raised(broker, { ...revoke(LOST), computersOnly: {} });
    const types = (c: { got: unknown[] }) => c.got.map((e) => (e as { type: string }).type);
    for (const c of [lost, mine, second]) expect(c.got).toEqual([]);
    expect(types(laptop)).toEqual(["card_requested"]);
    expect(types(app)).toEqual(["card_requested"]);
    for (const c of [lost, mine, second]) {
      expect(((await methods["card.list"]!(c, {})) as { cards: unknown[] }).cards).toEqual([]);
      await expect(methods["card.get"]!(c, { id: card.id }) as Promise<unknown>).rejects.toThrow(/no card/);
    }
    expect(((await methods["card.list"]!(laptop, {})) as { cards: { id: string }[] }).cards.map((c) => c.id)).toEqual([card.id]);
    const proof = (device: string) => ({ via: "device" as const, device, at: 0, signature: "AAAA" });
    // The other app of the same phone answers on its own link: refused, though the verifier says yes to everything.
    expect(await methods["card.answer"]!(mine, { id: card.id, hash: card.hash, option: "deny", proof: proof(MINE) })).toMatchObject({ accepted: false });
    expect(broker.cards().map((c) => c.id)).toEqual([card.id]);
    // The computer's own app answers; not one phone heard it resolved either.
    await broker.answer(card.id, { optionId: card.options[0]!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
    await expect(decided).resolves.toMatchObject({ allowed: true });
    for (const c of [lost, mine, second]) expect(c.got).toEqual([]);
    expect(types(laptop)).toEqual(["card_requested", "card_resolved"]);
    // A card a phone's own request raised is that phone's too.
    const own = await raised(broker, { ...revoke(LOST), computersOnly: { askedBy: MINE } });
    expect(types(mine)).toEqual(["card_requested"]);
    expect(((await methods["card.list"]!(mine, {})) as { cards: { id: string }[] }).cards.map((c) => c.id)).toEqual([own.card.id]);
    expect(((await methods["card.list"]!(second, {})) as { cards: unknown[] }).cards).toEqual([]);
    off();
  });
  test("a device's add card (this environment only): no phone and no second environment is sent, listed or shown it and none can answer it; this environment's app is and does", async () => {
    const kinds: Record<string, string> = { [LOST]: "phone", [MINE]: "phone", "laptop-desktop-device-01": "desktop" };
    const broker = new MossApprovalBroker({ clock: new FakeClock(), verify: () => true, deviceKind: (id) => kinds[id] });
    const methods = cardMethods(() => broker);
    const lost = phone(LOST), mine = phone(MINE);
    const laptop = conn("remote", { kind: "user", client: "app", device: "laptop-desktop-device-01" }), app = conn("app", { kind: "user", client: "app" });
    const r = { connections: () => [lost, mine, laptop, app][Symbol.iterator](), now: () => 1 };
    const off = approvalCoreEvents(broker, (event, opts) => sendCoreEvent(r, event, opts), () => 1);
    const add: ApprovalRequest = { kind: "change", origin: "user", computers: [], effect: "other", change: "device-add", computersOnly: { thisOnly: true }, fields: { title: { type: "text", text: "Add this device?" } } };
    const { card, decided } = await raised(broker, add);
    const types = (c: { got: unknown[] }) => c.got.map((e) => (e as { type: string }).type);
    for (const c of [lost, mine, laptop]) {
      expect(c.got).toEqual([]);
      expect(((await methods["card.list"]!(c, {})) as { cards: unknown[] }).cards).toEqual([]);
      await expect(methods["card.get"]!(c, { id: card.id }) as Promise<unknown>).rejects.toThrow(/no card/);
    }
    expect(types(app)).toEqual(["card_requested"]);
    const proof = (device: string) => ({ via: "device" as const, device, at: 0, signature: "AAAA" });
    expect(await methods["card.answer"]!(laptop, { id: card.id, hash: card.hash, option: card.options[0]!.id, proof: proof("laptop-desktop-device-01") })).toMatchObject({ accepted: false });
    expect(await methods["card.answer"]!(mine, { id: card.id, hash: card.hash, option: card.options[0]!.id, proof: proof(MINE) })).toMatchObject({ accepted: false });
    expect(broker.cards().map((c) => c.id)).toEqual([card.id]);
    await broker.answer(card.id, { optionId: card.options[0]!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
    await expect(decided).resolves.toMatchObject({ allowed: true });
    for (const c of [lost, mine, laptop]) expect(c.got).toEqual([]);
    off();
  });
});
