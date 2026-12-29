// The cards of a coding session on the person's other environments: Laptop runs the session and judges its cards; Studio shows them and hands on
// the answer its own app signed. Both sides are the real ones: the brokers, the card methods, the door between environments and the keys' check.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";
import { cardAnswerSigningInput, cardHashInput, programAnswerKeyStatement, programCardAnswerSigningInput, type Caller, type Card, type MossRole, type SessionView } from "@waifucave/moss-protocol";
import { approvalCoreEvents, cardReachEvents } from "../../src/approvals/core-events";
import { cardMethods } from "../../src/approvals/card-methods";
import { CardsEverywhere } from "../../src/approvals/cards-there";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { deviceProofVerifier, type ApprovalRequest } from "../../src/contracts/approval-broker";
import { ContractError } from "../../src/contracts/common";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeDeviceRegistry, makeFakeDevice, makeFakePhone, type FakeDevice } from "../../src/contracts/fakes/device-registry";
import { toBase64 } from "../../src/identity/bytes";
import { generateEd25519 } from "../../src/identity/keys";
import { deviceOfConn, sendCoreEvent } from "../../src/ipc/core-events";
import { personMethods, type MossConn } from "../../src/ipc/moss";
import { peerCall } from "../../src/links/peer-call";
import { actHere } from "../../src/sessions/kept-there";
import { ProgramKeyTable } from "../../src/surfaces/program-keys";

const S = "agent_abcdefghijkl", BOTS = "agent_mnopqrstuvwx";
type Got = { type: string; card?: Card; id?: string; outcome?: string; option?: string; device?: string };
const conn = (role: MossRole, caller: Caller): MossConn & { got: Got[] } => {
  const got: Got[] = [];
  return { role, caller, areas: new Set(["approvals"]), notify: (_m: string, p: { event?: Got } & Got) => void got.push(p.event ?? p), got } as unknown as MossConn & { got: Got[] };
};
const soon = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1)); };

const ask = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  kind: "tool", session: S, origin: "user", computers: ["Laptop"], effect: "delete", tool: "Bash",
  fields: { title: { type: "text", text: "Delete the old build?" }, command: { type: "code", code: "rm -r build" } }, ...over,
} as ApprovalRequest);

/** The sessions of one environment, as its host has them. */
class Host {
  views = new Map<string, SessionView>();
  #fns = new Set<(v: SessionView) => void>();
  constructor(readonly name: string) {}
  put(id: string, computer = "Laptop", more: Partial<SessionView> = {}): void { const v = { id, kind: "coding", computer, status: "prompting", ...more } as unknown as SessionView; this.views.set(id, v); for (const fn of this.#fns) fn(v); }
  get(id: string) { return this.views.get(id); }
  keptHere(id: string): boolean { return this.views.get(id)?.computer === this.name; }
  watch(fn: (v: SessionView) => void) { this.#fns.add(fn); return () => void this.#fns.delete(fn); }
}

/** Laptop's MOSS is older: it is asked by `peer.call`. */
let older = false;
/** Laptop's MOSS is newer: its cards say more than this one knows, under their own hash. */
let newer = false;
/** Studio's MOSS is older: it keeps of a card only what it knows, so the words of now are gone and the hash stays. */
let drops = false;
const saysLess = (r: unknown): unknown => ({ cards: (r as { cards: Card[] }).cards.map((c) => { const { title: _t, line: _l, acts: _a, words: _w, ...say } = c.say!; return { ...c, say }; }) });
const saysMore = (r: unknown): unknown => ({ cards: (r as { cards: Card[] }).cards.map((c) => { const card = { ...c, say: { ...c.say!, someday: "more" }, later: 1 } as Card; return { ...card, hash: createHash("sha256").update(cardHashInput(card)).digest("hex") }; }) });

async function two(o: { listed?: boolean; beforeList?: () => Promise<void> } = {}) {
  const clock = new FakeClock({ start: Date.now() });
  /** A phone paired with Studio alone. */
  const stranger = "phone-of-studio-only";
  const { registry: devices } = await FakeDeviceRegistry.create({ clock, name: "Laptop", computer: "Laptop" });
  const studio = await makeFakeDevice(), phone = await makeFakePhone(), code = await makeFakeDevice();
  await devices.add({ id: studio.id, name: "Studio", kind: "desktop", runsCore: true, computer: "Studio", publicKey: studio.publicKey, answerKey: { publicKey: code.publicKey, held: "none" } }, { via: "code" } as never);
  await devices.add({ id: phone.id, name: "Phone", kind: "phone", runsCore: false, publicKey: phone.publicKey, answerKey: phone.answerKey }, { via: "code" } as never);
  const programs = new ProgramKeyTable(), moss = generateEd25519();
  const mossSigns = (s: string) => toBase64(moss.sign(new TextEncoder().encode(s)));
  const registration = { device: studio.id, program: "moss" as const, publicKey: toBase64(moss.publicKey), held: "none" as const };
  await programs.register({ ...registration, signature: mossSigns(programAnswerKeyStatement(registration)) });

  const laptop = { host: new Host("Laptop"), broker: new MossApprovalBroker({ clock, verify: deviceProofVerifier(devices, programs), deviceKind: (id) => devices.get(id)?.kind }) };
  const here = { host: new Host("Studio"), broker: new MossApprovalBroker({ clock, localDevice: studio.id }) };
  laptop.host.put(S); laptop.host.put(BOTS, "Laptop", { bot: "mia" } as never);
  if (o.listed !== false) here.host.put(S);
  here.host.put(BOTS, "Laptop", { bot: "mia" } as never);
  const there = new CardsEverywhere({ broker: laptop.broker }), shown = new CardsEverywhere({ broker: here.broker });
  const link = { up: true, paired: true, phonesAnswer: true, bots: new Set(["mia"]), calls: [] as string[] };
  const doors = cardMethods(() => there);
  const over = async <T>(run: () => T | Promise<T>): Promise<T> => { if (!link.up) throw new ContractError("offline", "the link is down"); return run(); };
  there.join({ host: laptop.host as never, device: "laptop", up: () => (link.up ? ["Studio"] : []), paired: () => true, bot: () => true, phones: () => [phone.id, stranger].filter((id) => devices.get(id)?.revokedAt === undefined && devices.get(id) !== undefined), tell: (_c, what) => over(() => shown.heard("Laptop", what)), call: () => Promise.reject(new Error("Studio keeps nothing")) });
  const laptops = (method: string, params: Record<string, unknown>) => over(async () => {
      link.calls.push(method);
      if (method === "card.list") await o.beforeList?.();
      if (!older) return actHere({ host: laptop.host as never, method: personMethods(doors), self: () => ({ name: "Laptop", level: "ask" }), record: (id) => devices.get(id) }, { method, params }, studio.id);
      return (await peerCall({ computer: () => "Laptop", devices: devices as never, ledger: { claim: () => true }, render: () => undefined, clock, dispatch: async (m, p, caller, role) => doors[m]!(conn(role, caller), p) },
        { method, params, as: { kind: "user", client: "app" }, role: "remote" }, studio.id)).result;
    });
  shown.join({
    host: here.host as never, device: studio.id, up: () => (link.up ? ["Laptop"] : []), paired: () => link.paired, bot: (id) => link.bots.has(id), phonesAnswer: () => link.phonesAnswer, tell: async () => ({}),
    // The door between environments itself, with Laptop's own check of what may be called and by whom.
    call: async (_c, method, params) => { const r = await laptops(method, params); return method !== "card.list" ? r : newer ? saysMore(r) : drops ? saysLess(r) : r; },
  });
  const app = conn("app", { kind: "user", client: "app" }), itsPhone = conn("remote", { kind: "user", client: "ios", device: phone.id }), onlyHere = conn("remote", { kind: "user", client: "ios", device: stranger });
  approvalCoreEvents(shown, (event, opts) => sendCoreEvent({ connections: () => [app, itsPhone, onlyHere][Symbol.iterator](), now: () => 1 }, event, opts), () => 1);
  cardReachEvents(shown, (event, opts) => sendCoreEvent({ connections: () => [app, itsPhone, onlyHere][Symbol.iterator](), now: () => 1 }, event, opts), () => 1);
  const methods = cardMethods(() => shown);
  const call = (c: MossConn, method: string, params: unknown) => methods[method]!(c, params) as Promise<never>;
  const signed = async (card: Card, option: string, who: FakeDevice = code, device = studio.id) => {
    const at = clock.now();
    return { id: card.id, hash: card.hash, option, proof: { via: "device" as const, device, at, signature: toBase64(await who.sign(new TextEncoder().encode(cardAnswerSigningInput({ id: card.id, hash: card.hash, option, at })))) } };
  };
  const byMoss = (card: Card, option: string) => { const at = clock.now(); return { id: card.id, hash: card.hash, option, proof: { via: "device" as const, program: "moss" as const, device: studio.id, at, signature: mossSigns(programCardAnswerSigningInput({ program: "moss", id: card.id, hash: card.hash, option, at, children: [] })) } }; };
  const raise = async (req: ApprovalRequest) => { const decided = laptop.broker.request(req); await soon(); return { card: laptop.broker.cards().at(-1)!, decided }; };
  const list = async (c: MossConn = app) => ((await call(c, "card.list", {})) as { cards: Card[] }).cards.map((c) => c.id);
  const yes = (card: Card) => card.options.find((x) => x.kind === "approve")!.id, no = (card: Card) => card.options.find((x) => x.kind === "deny")!.id;
  return { over: laptops, clock, devices, studio, phone, code, laptop, here, there, shown, link, app, itsPhone, onlyHere, call, signed, byMoss, raise, list, yes, no };
}

for (const way of ["by the one door", "that one's MOSS older"] as const) describe(`a coding session's card on the person's other environment, ${way}`, () => {
  beforeEach(() => { older = way !== "by the one door"; });
  test("is shown there in its app, word for word, and closes there when it is answered where it was raised", async () => {
    const w = await two();
    const { card, decided } = await w.raise(ask());
    expect(await w.list()).toEqual([card.id]);
    expect(w.app.got.map((e) => [e.type, e.card])).toEqual([["card_requested", card]]);
    expect(await w.laptop.broker.answer(card.id, { ...(await w.signed(card, w.no(card))), optionId: w.no(card) }, { role: "remote", device: w.studio.id })).toBe("accepted");
    await soon();
    expect(await decided).toMatchObject({ allowed: false });
    expect(await w.list()).toEqual([]);
    expect(w.app.got.at(-1)).toMatchObject({ type: "card_resolved", id: card.id, outcome: "denied", option: w.no(card) });
    expect(await w.call(w.app, "card.get", { id: card.id })).toMatchObject({ card: { id: card.id }, outcome: "denied" });
  });

  test("a plugin hears which session it is of only where that session is", async () => {
    const w = await two();
    const { card } = await w.raise(ask({ session: BOTS, bot: "mia" }));
    expect(w.shown.meta(card)).toMatchObject({ id: card.id, session: BOTS });
    w.here.host.views.delete(BOTS);
    expect(w.shown.meta(card)).not.toHaveProperty("session");
    expect(w.shown.cards()[0]!.session).toBe(BOTS);
  });

  test("a newer MOSS's card is handed on as it came, with what this one doesn't know, so its hash still holds", async () => {
    newer = true;
    try {
      const w = await two();
      await w.raise(ask());
      const [card] = ((await w.call(w.itsPhone, "card.list", {})) as { cards: Card[] }).cards;
      expect(card).toMatchObject({ later: 1, say: { someday: "more" } });
      expect(createHash("sha256").update(cardHashInput(card!)).digest("hex")).toBe(card!.hash);
    } finally { newer = false; }
  });

  test("an older MOSS that drops a card's new words still answers it from its own app: the hash it signs is the one the card came with", async () => {
    drops = true;
    try {
      const w = await two();
      const { card, decided } = await w.raise(ask());
      const [shown] = ((await w.call(w.app, "card.list", {})) as { cards: Card[] }).cards;
      expect(shown!.say!.title).toBeUndefined();
      expect(shown!.hash).toBe(card.hash);
      expect(await w.call(w.app, "card.answer", await w.signed(shown!, w.yes(shown!)))).toEqual({ accepted: true } as never);
      expect(await decided).toMatchObject({ allowed: true, by: "card" });
    } finally { drops = false; }
  });

  for (const program of ["MOSS Code", "MOSS"] as const) {
    test(`is answered from ${program} there: the environment that runs the session takes it, and the first answer closes it on both`, async () => {
      const w = await two();
      const { card, decided } = await w.raise(ask());
      const answer = program === "MOSS" ? w.byMoss(card, w.yes(card)) : await w.signed(card, w.yes(card));
      expect(await w.call(w.app, "card.answer", answer)).toEqual({ accepted: true } as never);
      expect(await decided).toMatchObject({ allowed: true, by: "card" });
      await soon();
      expect([await w.list(), w.laptop.broker.cards()]).toEqual([[], []]);
      expect(w.app.got.at(-1)).toMatchObject({ type: "card_resolved", id: card.id, outcome: "approved", device: w.studio.id });
      expect(await w.call(w.app, "card.answer", await w.signed(card, w.no(card)))).toMatchObject({ accepted: false, reason: "the card was already answered, or its time ran out" });
    });
  }

  test("phone and desktop answering together see the same end and time, whichever presses first", async () => {
    for (const phoneFirst of [true, false]) {
      const w = await two();
      w.link.up = false;
      const { card, decided } = await w.raise(ask());
      w.link.up = true;
      w.there.up("Studio");
      await soon();
      const devices = phoneFirst ? [w.itsPhone, w.app] : [w.app, w.itsPhone];
      for (const device of devices) expect(await w.list(device)).toEqual([card.id]);
      w.clock.advance(500);
      const phone = await w.signed(card, w.no(card), w.phone, w.phone.id);
      const desktop = await w.signed(card, w.yes(card));
      const replies = await Promise.all(devices.map((c) => w.call(c, "card.answer", c === w.app ? desktop : phone))) as { accepted: boolean }[];
      expect(replies.filter((r) => r.accepted)).toHaveLength(1);
      const result = await decided;
      await soon();
      const original = w.laptop.broker.get(card.id)!;
      expect(result.allowed).toBe(original.outcome === "approved");
      for (const device of devices) {
        expect(await w.list(device)).toEqual([]);
        expect(device.got.filter((e) => e.type === "card_resolved")).toHaveLength(1);
        const got = await w.call(device, "card.get", { id: card.id }) as { outcome: string; device?: string; resolvedAt?: number };
        expect([got.outcome, got.device, got.resolvedAt]).toEqual([original.outcome!, original.device, original.resolvedAt]);
      }
    }
  });

  test("a late phone press after expiry, interruption or shutdown never changes the end shown on both devices", async () => {
    const w = await two();
    for (const outcome of ["expired", "withdrawn", "cancelled"] as const) {
      const { card, decided } = await w.raise(ask({ origin: "routine" }));
      const press = await w.signed(card, w.yes(card), w.phone, w.phone.id);
      if (outcome === "expired") w.clock.advance(card.expiresAt! - w.clock.now());
      else if (outcome === "withdrawn") w.laptop.broker.withdrawSession(S);
      else w.laptop.broker.close();
      expect(await decided).toMatchObject({ allowed: false, by: outcome });
      await soon();
      expect(await w.call(w.itsPhone, "card.answer", press)).toMatchObject({ accepted: false });
      for (const device of [w.app, w.itsPhone]) {
        expect(await w.list(device)).toEqual([]);
        expect(device.got.filter((e) => e.type === "card_resolved" && e.id === card.id).map((e) => e.outcome)).toEqual([outcome]);
        expect(await w.call(device, "card.get", { id: card.id })).toMatchObject({ outcome, resolvedAt: w.clock.now() });
      }
    }
  });

  test("a refresh after a lost connection still runs when the previous list fails late", async () => {
    let fail!: (e: Error) => void, reads = 0;
    const pending = new Promise<void>((_, reject) => { fail = reject; });
    const w = await two({ beforeList: async () => { if (++reads === 1) await pending; } });
    const { card, decided } = await w.raise(ask());
    expect(reads).toBe(1);
    w.link.up = false;
    w.shown.down("Laptop");
    w.link.up = true;
    w.there.up("Studio");
    await soon();
    fail(new Error("the previous connection ended"));
    await soon();
    expect(await w.list()).toEqual([card.id]);
    expect(await w.list(w.itsPhone)).toEqual([card.id]);
    expect(w.app.got.map((e) => e.type)).toEqual(["card_requested"]);
    w.laptop.broker.withdrawSession(S);
    expect(await decided).toMatchObject({ by: "withdrawn" });
    await soon();
    expect(await w.list()).toEqual([]);
  });

  test("a card raised before the session is listed there, or before the link, is shown once both are there", async () => {
    const w = await two({ listed: false });
    w.link.up = false;
    const { card } = await w.raise(ask());
    w.link.up = true;
    w.there.up("Studio");
    await soon();
    expect(await w.list()).toEqual([]);
    w.here.host.put(S);
    expect(await w.list()).toEqual([card.id]);
  });

  test("with its environment away it stays, an answer says so, and what happened meanwhile shows when the link is back", async () => {
    const w = await two();
    const { card, decided } = await w.raise(ask());
    // On the card itself, before anyone presses: for the apps with the card, for the parts that place it with its ids alone.
    const said = async () => [((await w.call(w.app, "card.list", {})) as { cards: Card[] }).cards[0]!.away, w.app.got.at(-1)!.card?.away];
    expect(await said()).toEqual([undefined, undefined]);
    w.link.up = false;
    w.shown.down("Laptop");
    expect(await said()).toEqual(["Laptop", "Laptop"]);
    expect([w.app, w.itsPhone, w.onlyHere].map((c) => c.got.map((e) => e.type))).toEqual([["card_requested", "card_requested"], ["card_requested", "card_requested"], []]);
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toEqual({ accepted: false, reason: "Laptop can't be reached now, and this is answered there. Try again when it is back." } as never);
    w.link.paired = false;
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toEqual({ accepted: false, reason: "Laptop isn't one of your environments any more, and this is answered there." } as never);
    w.link.paired = true;
    expect(await w.list()).toEqual([card.id]);
    // Back before anything happened there: it can be answered again, and says nothing any more.
    w.link.up = true;
    w.shown.up("Laptop");
    expect(await said()).toEqual([undefined, undefined]);
    w.link.up = false;
    w.shown.down("Laptop");
    w.laptop.broker.withdrawSession(S);
    expect(await decided).toMatchObject({ allowed: false });
    w.link.up = true;
    w.there.up("Studio");
    await soon();
    expect(await w.list()).toEqual([]);
    expect(w.app.got.at(-1)).toMatchObject({ type: "card_resolved", outcome: "withdrawn" });
    // A phone shows only a card that its hash fits: with the word or without it.
    const got = w.itsPhone.got.flatMap((e) => (e.type === "card_requested" ? [e.card!] : []));
    expect(got.map((c) => createHash("sha256").update(cardHashInput(c)).digest("hex") === c.hash)).toEqual(got.map(() => true));
    expect(got.some((c) => c.away === "Laptop")).toBe(true);
  });

  test("a card answered only where it runs isn't shown there, and an answer from there is refused", async () => {
    const w = await two();
    const { card } = await w.raise(ask({ computersOnly: { thisOnly: true } }));
    expect(await w.list()).toEqual([]);
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toMatchObject({ accepted: false });
    expect(w.laptop.broker.cards().length).toBe(1);
  });

  test("a phone linked there that is paired with the environment that runs the session too sees it there and answers it with its own key", async () => {
    const w = await two();
    const { card, decided } = await w.raise(ask());
    expect([await w.list(w.itsPhone), w.itsPhone.got.map((e) => e.type)]).toEqual([[card.id], ["card_requested"]]);
    expect(await w.call(w.itsPhone, "card.get", { id: card.id })).toMatchObject({ card: { id: card.id, hash: card.hash } });
    expect(await w.call(w.itsPhone, "card.answer", await w.signed(card, w.yes(card), w.phone, w.phone.id))).toEqual({ accepted: true } as never);
    expect(await decided).toMatchObject({ allowed: true });
    await soon();
    expect([await w.list(), await w.list(w.itsPhone)]).toEqual([[], []]);
    expect(w.itsPhone.got.at(-1)).toMatchObject({ type: "card_resolved", outcome: "approved", device: w.phone.id });
  });

  test("a phone paired there alone has none of it: not listed, not read, not answered; and none does where the person keeps cards off phones", async () => {
    const w = await two();
    const { card } = await w.raise(ask());
    expect([await w.list(w.onlyHere), w.onlyHere.got]).toEqual([[], []]);
    await expect(w.call(w.onlyHere, "card.get", { id: card.id })).rejects.toThrow(`no card ${card.id}`);
    expect(await w.call(w.onlyHere, "card.answer", await w.signed(card, w.yes(card), w.phone, w.phone.id))).toMatchObject({ accepted: false });
    w.link.phonesAnswer = false;
    expect(await w.list(w.itsPhone)).toEqual([]);
    expect(await w.call(w.itsPhone, "card.answer", await w.signed(card, w.yes(card), w.phone, w.phone.id))).toMatchObject({ accepted: false, reason: "the answer can't come from here" });
    expect(w.laptop.broker.cards().length).toBe(1);
  });

  test("a phone removed from the environment that runs the session meanwhile counts for nothing", async () => {
    const w = await two();
    const { card } = await w.raise(ask());
    await w.devices.revoke(w.phone.id);
    expect(await w.call(w.itsPhone, "card.answer", await w.signed(card, w.yes(card), w.phone, w.phone.id))).toMatchObject({ accepted: false, reason: "the answer's signature didn't check out" });
    expect(w.laptop.broker.cards().length).toBe(1);
  });

  test("a card for computers is shown and answered on the other computer, and is on no phone there", async () => {
    const w = await two();
    const { card, decided } = await w.raise(ask({ computersOnly: {} }));
    expect([await w.list(), await w.list(w.itsPhone), w.itsPhone.got]).toEqual([[card.id], [], []]);
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toEqual({ accepted: true } as never);
    expect(await decided).toMatchObject({ allowed: true });
  });

  test("what comes from the other environment is that environment's, never this one's own app: a press in a window here is refused from there", async () => {
    const w = await two();
    const { card } = await w.raise(ask());
    const frame = w.laptop.broker.frameChannel(card.id)!;
    expect(await w.over("card.answer", { id: card.id, hash: card.hash, option: w.yes(card), proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } })).toMatchObject({ accepted: false });
    // And of a card that only a computer named may answer, nothing is said there.
    const { card: own } = await w.raise(ask({ computersOnly: { thisOnly: true } }));
    expect((await w.over("card.list", {}) as { cards: Card[] }).cards.map((c) => c.id)).toEqual([card.id]);
    await expect(w.over("card.get", { id: own.id })).rejects.toThrow(`no card ${own.id}`);
    expect(w.laptop.broker.cards().length).toBe(2);
  });

  test("a device removed meanwhile counts for nothing", async () => {
    const w = await two();
    const { card } = await w.raise(ask());
    await w.devices.revoke(w.studio.id);
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toMatchObject({ accepted: false, reason: "the answer's signature didn't check out" });
    expect(await w.call(w.app, "card.answer", w.byMoss(card, w.yes(card)))).toMatchObject({ accepted: false });
    expect(w.laptop.broker.cards().length).toBe(1);
    w.link.paired = false;
    w.shown.refresh();
    expect(await w.list()).toEqual([]);
  });

  test("only this environment's own app answers, with its own key", async () => {
    const w = await two();
    const { card } = await w.raise(ask());
    const good = await w.signed(card, w.yes(card));
    for (const [who, c] of [["a phone paired there alone", w.onlyHere], ["a terminal", conn("cli", { kind: "user", client: "cli" })], ["a bot's session", conn("cli", { kind: "session", sessionId: S } as never)]] as const) {
      expect([who, await w.call(c, "card.answer", good)]).toEqual([who, { accepted: false, reason: "the answer can't come from here" }] as never);
    }
    const calls = w.link.calls.length;
    expect(await w.call(w.app, "card.answer", { ...good, proof: { via: "sealed-frame", frame: "frame_1", input: "click", at: w.clock.now() } })).toMatchObject({ accepted: false });
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card), w.phone, w.phone.id))).toMatchObject({ accepted: false });
    expect(w.link.calls.length).toBe(calls);
    // Signed with another key, or for another option than the one sent: the environment that runs the session refuses it.
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card), w.phone))).toMatchObject({ accepted: false, reason: "the answer's signature didn't check out" });
    expect(await w.call(w.app, "card.answer", { ...good, option: w.no(card) })).toMatchObject({ accepted: false });
    expect(await w.list()).toEqual([card.id]);
  });

  for (const [what, over] of [["its conversation", { session: "b_mia", bot: "mia" }], ["a routine's run, whose own conversation isn't there", { session: "s_run", bot: "mia", origin: "routine" }],
    ["an agent of its own", { session: BOTS, bot: "mia" }], ["a routine's raised level, of no session", { session: undefined, bot: "mia" }]] as const) {
    test(`a bot's card from ${what} is shown there too, answered with that app's own key, and closed on both`, async () => {
      const w = await two();
      const { card, decided } = await w.raise(ask(over as never));
      expect([await w.list(), w.app.got.map((e) => e.type)]).toEqual([[card.id], ["card_requested"]]);
      expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toEqual({ accepted: true } as never);
      expect(await decided).toMatchObject({ allowed: true });
      await soon();
      expect([await w.list(), w.laptop.broker.cards()]).toEqual([[], []]);
    });
  }

  test("a bot's card says so while its environment is away, and is refused there for a device that was removed", async () => {
    const w = await two();
    const { card } = await w.raise(ask({ session: "s_run", bot: "mia" } as never));
    w.link.up = false;
    w.shown.down("Laptop");
    expect(((await w.call(w.app, "card.list", {})) as { cards: Card[] }).cards[0]!.away).toBe("Laptop");
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toMatchObject({ accepted: false, reason: "Laptop can't be reached now, and this is answered there. Try again when it is back." });
    w.link.up = true;
    w.shown.up("Laptop");
    await w.devices.revoke(w.studio.id);
    expect(await w.call(w.app, "card.answer", await w.signed(card, w.yes(card)))).toMatchObject({ accepted: false });
    expect(w.laptop.broker.cards().length).toBe(1);
  });

  test("a card of a bot that isn't there, and one of no session and no bot, isn't shown elsewhere; the bot's comes with the bot", async () => {
    const w = await two();
    w.link.bots.clear();
    const { card } = await w.raise(ask({ session: "b_mia", bot: "mia" } as never));
    await w.raise(ask({ session: undefined } as never));
    expect([w.laptop.broker.cards().length, await w.list(), w.app.got]).toEqual([2, [], []]);
    w.link.bots.add("mia");
    w.shown.refresh();
    expect(await w.list()).toEqual([card.id]);
  });

  test("this environment's own cards are shown and answered as before", async () => {
    const w = await two();
    const decided = w.here.broker.request(ask({ computers: ["Studio"], session: "agent_owncdefghijk" } as never));
    await soon();
    const card = w.here.broker.cards()[0]!;
    expect([await w.list(), await w.list(w.itsPhone)]).toEqual([[card.id], [card.id]]);
    const { channel } = (await w.call(w.app, "card.frame", { id: card.id })) as unknown as { channel: string };
    expect(await w.call(w.app, "card.answer", { id: card.id, hash: card.hash, option: w.no(card), proof: { via: "sealed-frame", frame: channel, input: "click", at: 1 } })).toEqual({ accepted: true } as never);
    expect(await decided).toMatchObject({ allowed: false });
  });
});
