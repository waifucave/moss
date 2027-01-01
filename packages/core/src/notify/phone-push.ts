import { createCipheriv, randomBytes } from "node:crypto";
import { appForPush, type PhonePush, type PhoneApp } from "@waifucave/moss-protocol";
import { toldOf } from "@waifucave/moss-plugin-sdk/told";
import { isSyncComputer } from "../sync/record-stream";
import type { LinkTransport } from "../contracts/link-transport";
import type { DeviceRegistry } from "../contracts/device-registry";
import { WAIFUCAVE_DEVICE_SERVICES } from "../devices/account-devices";
import { mintedTokenSource, type KeyedTokenSource, type SecretStore } from "../contracts/secret-store";
import type { AccountClient } from "../identity/account";
import type { CoreNoticeSink, PhoneHow } from "./core-updates";
import type { DeskLevel } from "./desk-notices";
import type { PhoneStanding } from "./note";
import { notifyLine } from "./service";

type Notice = Parameters<CoreNoticeSink["core"]>[0];
type Pair = { account: string; app: PhoneApp; kid: string; key: string };
const gateway = WAIFUCAVE_DEVICE_SERVICES.push;
const prefix = "phone-push:";
const ref = (id: string) => ({ owner: { kind: "device" as const }, name: prefix + id });
const path = (id: string) => "/v1/targets/phone/" + id;

/** The most things a quiet push or an answer names: past it the phone hears the number alone and leaves its notifications as they are. */
const WAITS_MAX = 40;
const about = (n: Notice): string => n.bot ?? n.session ?? (n.card === undefined ? "" : `card:${n.card}`);

/** What waits for the person in one app: how many things, and what they are about (a bot's id, else a session's, else `card:` and a card's). */
interface Stand { badge: number; waits?: string[] }

function sealed(pair: Pair, content: object) {
  const data = JSON.stringify(content);
  if (Buffer.byteLength(data) > 2200) return undefined;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(pair.key, "base64url"), nonce);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  return { kid: pair.kid, nonce: nonce.toString("base64url"), ciphertext };
}

/** The desktop's words for the same thing (`desk-notices.ts`, the notifications plugin). */
const WORDS: Partial<Record<Notice["kind"], string>> = { message: "Sent you a message", card: "Needs your OK", question: "Has a question for you", "agent-finished": "Is done" };

function alertOf(pair: Pair, notice: Notice, preview: string, by = "") {
  const title = notifyLine(by, 120) || (pair.app === "moss" ? "MOSS" : "MOSS Code");
  const fallback = notice.failed === true ? (notice.kind === "message" ? "Couldn't answer" : "Failed") : WORDS[notice.kind] ?? "Has something for you";
  const own = Array.from(preview.trim()).slice(0, 240).join(""), told = own === "" ? toldOf(fallback, "alert") : undefined;
  // Words of ours go with their key: the phone says them in its language, on the lock screen too.
  return { title, body: own || fallback, bot: notice.bot, session: notice.session, ...(notice.card === undefined ? {} : { card: notice.card }), ...(told === undefined ? {} : { told }) };
}

interface Options {
  account: () => Pick<AccountClient, "accountId" | "mint"> | undefined;
  device: () => string;
  registry: () => Pick<DeviceRegistry, "get" | "list"> | undefined;
  store: SecretStore;
  front: (app: PhoneApp) => boolean;
  fetch?: (request: Request) => Promise<Response>;
  now?: () => number;
  preferences?: () => Record<string, boolean>;
  changed?: () => void;
  /** What this computer's desktop tells the person of while they are at it (`DeskNotices.telling`), for the other environments. */
  desk?: () => Promise<DeskLevel | undefined>;
  /** Whether it tells them of their bots too, while they are at it. */
  bots?: () => Promise<boolean>;
  /** Everything that waits for the person now, one entry for each thing (`CoreNotices.waiting`); undefined until the sessions are known. */
  waiting?: () => readonly Notice[] | undefined;
  /** Whether a paired phone may be told of a card that is no bot's and no session's (`LooseCards.tells`). */
  mayTell?: (card: string, phone: string) => boolean;
  /** How long several things that end together are taken as one. */
  settleMs?: number;
}

export class PhoneAlerts {
  private credentials?: { account: string; source: KeyedTokenSource };
  private readonly withdrawals = new Set<string>();
  private readonly active = new Set<PhoneApp>();
  private readonly leftAt = new Map<PhoneApp, number>();
  private readonly registered = new Set<string>();
  private readonly peers = new Map<string, { moss: boolean; code: boolean; until: number; desk?: DeskLevel; bots?: boolean; phones?: readonly string[] }>();
  /** What each phone last heard of what waits, so it hears it again only when it changed. */
  private readonly told = new Map<string, string>();
  private settling: ReturnType<typeof setTimeout> | undefined;
  private desk: DeskLevel | undefined;
  private bots = false;
  private publish?: () => void;
  ready() { return this.registered.size > 0; }

  // Only live paired environments. A report contains local presence only, never
  // a forwarded report (which could keep itself alive after the window closed).
  share(transport: LinkTransport) {
    const method = "presence.apps.v1";
    const environment = (id: string) => isSyncComputer(this.o.registry()?.get(id));
    const off = transport.onNotify(method, (raw, from) => {
      if (!environment(from) || !raw || typeof raw !== "object") return;
      const { moss, code, desk, bots, phones } = raw as Record<string, unknown>;
      if (typeof moss === "boolean" && typeof code === "boolean") {
        this.peers.set(from, { moss, code, until: this.now() + 20_000, ...(desk === "all" || desk === "needs" ? { desk } : {}), ...(bots === true ? { bots } : {}),
          ...(Array.isArray(phones) ? { phones: phones.filter((p): p is string => typeof p === "string").slice(0, 100) } : {}) });
        this.trackFront();
      }
    });
    const publish = () => {
      // (As it was known a moment ago: the next report has what is asked for now.)
      const state = { moss: this.local("moss"), code: this.local("code"), ...(this.desk === undefined ? {} : { desk: this.desk }), ...(this.bots ? { bots: true } : {}), phones: [...this.registered] };
      if (transport.links().some(({ peer, up }) => up && environment(peer))) {
        void this.o.desk?.().then(desk => { this.desk = desk; }, () => { this.desk = undefined; });
        void this.o.bots?.().then(bots => { this.bots = bots; }, () => { this.bots = false; });
      }
      for (const { peer, up } of transport.links()) if (up && environment(peer)) {
        void transport.connect(peer).then(link => {
          if (this.publish === publish && environment(peer)) link.notify(method, state);
        }).catch(() => {});
      }
    };
    this.publish = publish;
    const watch = transport.watch(view => { if (!view.up) this.peers.delete(view.peer); else if (environment(view.peer)) publish(); });
    const pulse = setInterval(publish, 10_000);
    const retry = setInterval(() => {
      for (const id of this.withdrawals) {
        if (!this.pending.has(id)) void this.remove(id, true).catch(() => {});
      }
    }, 60_000);
    publish();
    return () => { this.publish = undefined; clearInterval(pulse); clearInterval(retry); watch(); off(); this.peers.clear(); };
  }

  private trackFront() {
    for (const app of ["moss", "code"] as const) {
      if (this.inFront(app)) this.active.add(app);
      else if (this.active.delete(app)) this.leftAt.set(app, this.now());
    }
  }

  presenceChanged() { this.trackFront(); this.publish?.(); }

  private readonly fronts = new Map<string, number>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly now: () => number;
  constructor(private readonly o: Options) { this.now = o.now ?? Date.now; }

  private paired(id: string) {
    const d = this.o.registry()?.get(id);
    return d?.kind === "phone" && d.revokedAt === undefined ? d : undefined;
  }

  private async request(account: string, method: string, endpoint: string, body?: unknown) {
    const client = this.o.account();
    if (!client || await client.accountId() !== account) return false;
    // A cached service token belongs to exactly one signed-in account.
    if (this.credentials?.account !== account) {
      this.credentials = { account, source: mintedTokenSource(async audience => {
        if (await client.accountId() !== account) return null;
        const minted = await client.mint(audience);
        return await client.accountId() === account ? minted : null;
      }, { now: this.now }) };
    }
    const token = await this.credentials.source.current(gateway.audience);
    if (!token || await client.accountId() !== account) return false;
    const result = await (this.o.fetch ?? fetch)(new Request(gateway.url + endpoint, {
      method, redirect: "error", signal: AbortSignal.timeout(12_000),
      headers: { authorization: "Bearer " + token.value.reveal(), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    return result.ok;
  }

  // Registration and removal for one pairing cannot overtake one another.
  private async serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.pending.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.pending.set(id, next);
    try { return await next; } finally { if (this.pending.get(id) === next) this.pending.delete(id); }
  }

  private async read(id: string): Promise<Pair | undefined> {
    const stored = await this.o.store.get(ref(id));
    return stored ? JSON.parse(stored.value.reveal()) as Pair : undefined;
  }

  /** The app says whether it is in front. It clears its number as it opens; the answer says what still waits, for its number and its notifications. */
  async state(id: string, input: PhonePush) {
    const answer = await this.#state(id, input);
    const app = this.paired(id)?.app;
    if (input.front === undefined || input.off === true || app === undefined || answer.status === "off" || this.o.waiting?.() === undefined) return answer;
    const stand = this.stand(app);
    this.told.set(id, JSON.stringify(stand));
    return { ...answer, ...stand };
  }

  async #state(id: string, input: PhonePush): Promise<{ v: 1; status: "off" | "setup" | "ready" | "registered"; account?: string; device?: string; phone?: string; kid?: string; key?: string }> {
    if (!this.paired(id) || input.v !== 1) return { v: 1, status: "off" };
    if (input.front !== undefined) {
      this.fronts.set(id, this.now() + (input.front ? 20_000 : 0));
      this.presenceChanged();
    }
    if (input.off) {
      await this.remove(id);
      return { v: 1, status: "off" };
    }
    const account = await this.o.account()?.accountId();
    if (!account) return { v: 1, status: "setup" };
    const r = input.registration;
    if (!r) return { v: 1, status: "ready", account, device: this.o.device(), phone: id };
    return this.serial(id, async () => {
      const d = this.paired(id);
      // Android pairing records from phone-core omit the OS. The app and
      // device identity still come from the authenticated pairing transcript.
      if (!d || d.app !== r.app || (r.env === "fcm" ? d.os !== undefined && d.os !== "android" : d.os !== "ios")) return { v: 1, status: "off" };
      const previous = await this.read(id);
      const pair = previous?.account === account && previous.app === r.app ? previous :
        { account, app: r.app, key: randomBytes(32).toString("base64url"), kid: randomBytes(16).toString("base64url") };
      if (!await this.request(account, "PUT", path(id), r)) {
        if (this.registered.delete(id)) this.o.changed?.();
        return { v: 1, status: "setup" };
      }
      this.withdrawals.delete(id);
      await this.o.store.set(ref(id), JSON.stringify(pair), { synced: false });
      if (!this.paired(id) || await this.o.account()?.accountId() !== account) return { v: 1, status: "off" };
      if (!this.registered.has(id)) { this.registered.add(id); this.o.changed?.(); }
      return { v: 1, status: "registered", kid: pair.kid, key: pair.key };
    });
  }

  async remove(id: string, retry = false) {
    this.told.delete(id);
    if (!retry) {
      this.fronts.delete(id);
      this.presenceChanged();
    }
    await this.serial(id, async () => {
      const pair = await this.read(id);
      if (!pair || (retry && pair.key)) { this.withdrawals.delete(id); return; }
      this.withdrawals.add(id);
      if (this.registered.delete(id)) this.o.changed?.();
      // Leave only a deletion receipt while offline. No key survives a revoke.
      if (pair.key) await this.o.store.set(ref(id), JSON.stringify({ account: pair.account }), { synced: false });
      if (await this.request(pair.account, "DELETE", path(id))) {
        await this.o.store.delete(ref(id));
        this.withdrawals.delete(id);
      }
    });
  }

  async sweep() {
    const account = await this.o.account()?.accountId();
    this.credentials = undefined;
    this.registered.clear();
    for (const { ref: item } of await this.o.store.list({ kind: "device" })) {
      if (!item.name.startsWith(prefix)) continue;
      const id = item.name.slice(prefix.length);
      const pair = await this.read(id);
      if (!this.paired(id) || !pair?.key) await this.remove(id, !!this.paired(id)).catch(() => {});
      else if (pair.account === account) this.registered.add(id);
    }
    this.o.changed?.();
    // (What waited when the engine ended may be over: the phones hear it once at a start.)
    this.settle();
  }

  inFront(app: PhoneApp) {
    for (const [peer, report] of this.peers) {
      if (report.until <= this.now() || !isSyncComputer(this.o.registry()?.get(peer))) this.peers.delete(peer);
      else if (report[app]) return true;
    }
    return this.local(app);
  }

  /** What the person's other environments said a moment ago. */
  private live() {
    return [...this.peers].filter(([peer, report]) => report.until > this.now() && isSyncComputer(this.o.registry()?.get(peer))).map(([, report]) => report);
  }

  /** Whether another of the person's environments tells them of their bots, while they are at it. */
  botsElsewhere(): boolean { return this.live().some((report) => report.bots === true); }

  /** What another of the person's environments tells them of, while they are at it. */
  deskElsewhere(): DeskLevel | undefined {
    const live = this.live().map((report) => report.desk);
    return live.includes("all") ? "all" : live.includes("needs") ? "needs" : undefined;
  }

  /** The app a notice goes to. A card that belongs to no conversation shows itself in both; it is pushed to MOSS, and to MOSS Code where the person has
   *  no MOSS on a phone. */
  private appOf(notice: Notice): PhoneApp | undefined {
    const app = appForPush(notice);
    if (app !== undefined || notice.card === undefined) return app;
    return [...this.registered].some((id) => this.paired(id)?.app === "moss") ? "moss" : "code";
  }

  /** Whether the person has the app in front that would show `notice`. */
  private seenNow(notice: Notice, app: PhoneApp): boolean {
    return this.inFront(app) || (notice.card !== undefined && this.inFront(app === "moss" ? "code" : "moss"));
  }

  private local(app: PhoneApp) {
    if (this.o.front(app)) return true;
    for (const [id, until] of this.fronts) if (until > this.now() && this.paired(id)?.app === app) return true;
    return false;
  }

  /** The person's switches: this kind's, this bot's, this session's. */
  private wanted(notice: Notice) {
    const prefs = this.o.preferences?.() ?? {};
    const kind = notice.kind === "card" || notice.kind === "question" ? "attention" : notice.kind;
    return !(prefs.enabled === false || prefs[kind] === false || (notice.kind === "card" && prefs.approvals === false) || (notice.bot && prefs["bot." + notice.bot] === false) || (notice.session && prefs["session." + notice.session] === false));
  }

  /** Whether `notice` would reach a phone now, by the same rules `notify` sends by. */
  standing(notice: Notice): PhoneStanding {
    if (!this.wanted(notice)) return "off";
    const app = this.appOf(notice);
    if (app && this.seenNow(notice, app)) return "front";
    return [...this.registered].some((id) => this.paired(id)?.app === app) ? "ready" : "none";
  }

  /** What waits in `app` now, less what the person's switches keep quiet; `also`: what is being told of just now. */
  private stand(app: PhoneApp, also?: Notice): Stand {
    const items = (this.o.waiting?.() ?? []).filter((n) => this.appOf(n) === app && this.wanted(n));
    if (also !== undefined && !items.some((n) => about(n) === about(also))) items.push(also);
    const waits = [...new Set(items.map(about))].filter((x) => x !== "");
    return { badge: items.length, ...(waits.length > WAITS_MAX ? {} : { waits }) };
  }

  /** Something is over: it was answered or read, here or on another device, or it was deleted. The phones that aren't in front hear the new number, and
   *  take away the notifications of what doesn't wait any more: a quiet push, with no words in it. */
  settle(): void {
    if (this.registered.size === 0 || this.settling !== undefined) return;
    this.settling = setTimeout(() => { this.settling = undefined; void this.quiet().catch(() => {}); }, this.o.settleMs ?? 1_500);
    this.settling.unref?.();
  }

  private async quiet(): Promise<void> {
    const account = await this.o.account()?.accountId();
    if (!account || this.o.waiting?.() === undefined) return;
    for (const app of ["moss", "code"] as const) {
      const stand = this.stand(app), said = JSON.stringify(stand);
      const blobs = await this.sealedFor(account, app, (pair) => ({ waits: stand.waits }), (id) => this.told.get(id) !== said && !((this.fronts.get(id) ?? 0) > this.now()));
      const ids = Object.keys(blobs);
      // (An address of its own: a push service that doesn't know it refuses it, where the one for alerts would show it.)
      if (ids.length > 0 && await this.request(account, "POST", "/v1/quiet", { badge: stand.badge, sealed: blobs })) for (const id of ids) this.told.set(id, said);
    }
  }

  /** One sealed content for each phone of `app` that is registered with this account. */
  private async sealedFor(account: string, app: PhoneApp, content: (pair: Pair) => object, take: (id: string) => boolean = () => true): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const { id } of this.o.registry()?.list().filter((d) => d.kind === "phone" && d.app === app) ?? []) {
      if (!this.registered.has(id) || !take(id)) continue;
      const pair = await this.read(id);
      if (!pair?.key || pair.account !== account || pair.app !== app || !this.paired(id)) continue;
      const value = sealed(pair, content(pair));
      if (value) out[id] = value;
    }
    for (const id of Object.keys(out)) if (!this.paired(id) || !this.registered.has(id)) delete out[id];
    return out;
  }

  /** `title`: whose it is (a bot's name, a session's); the app's name without it. `copied`: another environment ran it and tells the phones it
   *  reaches, so it goes only to one that none of the others does. */
  async notify(notice: Notice, preview = "", { title, copied }: Pick<PhoneHow, "title" | "copied"> = {}): Promise<void> {
    if (!this.wanted(notice)) return;
    const app = this.appOf(notice);
    if (!app || this.seenNow(notice, app)) return;
    // A quick switch away and back should not wake the phone. Recheck
    // presence after the grace so a person who really left gets the reply.
    const left = this.leftAt.get(app);
    if (notice.kind === "message" && left !== undefined) {
      const ms = left + 5_000 - this.now();
      if (ms > 0) {
        await new Promise(resolve => setTimeout(resolve, ms));
        this.leftAt.delete(app);
        return this.notify(notice, preview, { ...(title === undefined ? {} : { title }), ...(copied === true ? { copied } : {}) });
      }
    }
    const account = await this.o.account()?.accountId();
    if (!account) return;
    const blobs = await this.sealedFor(account, app, (pair) => alertOf(pair, notice, preview, title), (id) => (notice.card === undefined || this.o.mayTell?.(notice.card, id) !== false) && (copied !== true || !this.live().some((report) => report.phones?.includes(id)))), ids = Object.keys(blobs);
    if (ids.length === 0 || this.seenNow(notice, app)) return;
    const stand = this.stand(app, notice);
    if (await this.request(account, "POST", "/v1/notify", { badge: stand.badge, sealed: blobs })) for (const id of ids) this.told.set(id, JSON.stringify(stand));
  }
}
