import { createCipheriv, randomBytes } from "node:crypto";
import { appForPush, type PhonePush, type PhoneApp } from "@waifucave/moss-protocol";
import type { DeviceRegistry } from "../contracts/device-registry";
import type { SecretStore } from "../contracts/secret-store";
import type { AccountClient } from "../identity/account";
import type { CoreNoticeSink } from "./core-updates";

type Notice = Parameters<CoreNoticeSink["core"]>[0];
type Pair = { account: string; app: PhoneApp; kid: string; key: string };
const host = "push.waifucave.com";
const prefix = "phone-push:";
const ref = (id: string) => ({ owner: { kind: "device" as const }, name: prefix + id });
const path = (id: string) => "/v1/targets/phone/" + id;

function seal(pair: Pair, notice: Notice, preview: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(pair.key, "base64url"), nonce);
  const title = pair.app === "moss" ? "MOSS" : "MOSS Code";
  const fallback = notice.kind === "message" ? "New reply" : notice.kind === "agent-finished" ? "Agent finished" :
    notice.kind === "routine-result" ? "Routine finished" : "Your answer is needed";
  const body = Array.from(preview.trim()).slice(0, 240).join("") || fallback;
  const data = JSON.stringify({ title, body, bot: notice.bot, session: notice.session });
  if (Buffer.byteLength(data) > 2200) return undefined;
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  return { kid: pair.kid, nonce: nonce.toString("base64url"), ciphertext };
}

interface Options {
  account: () => Pick<AccountClient, "accountId" | "tokens"> | undefined;
  device: () => string;
  registry: () => Pick<DeviceRegistry, "get" | "list"> | undefined;
  store: SecretStore;
  front: (app: PhoneApp) => boolean;
  fetch?: (request: Request) => Promise<Response>;
  now?: () => number;
}

export class PhoneAlerts {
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
    const token = await client.tokens.current(host);
    if (!token || await client.accountId() !== account) return false;
    const result = await (this.o.fetch ?? fetch)(new Request("https://" + host + endpoint, {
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

  async state(id: string, input: PhonePush) {
    if (!this.paired(id) || input.v !== 1) return { v: 1, status: "off" };
    if (input.front !== undefined) this.fronts.set(id, this.now() + (input.front ? 20_000 : 0));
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
      if (!d || d.app !== r.app || (r.env === "fcm" ? d.os !== "android" : d.os !== "ios")) return { v: 1, status: "off" };
      const previous = await this.read(id);
      const pair = previous?.account === account && previous.app === r.app ? previous :
        { account, app: r.app, key: randomBytes(32).toString("base64url"), kid: randomBytes(16).toString("base64url") };
      if (!await this.request(account, "PUT", path(id), r)) return { v: 1, status: "setup" };
      await this.o.store.set(ref(id), JSON.stringify(pair), { synced: false });
      if (!this.paired(id) || await this.o.account()?.accountId() !== account) return { v: 1, status: "off" };
      return { v: 1, status: "registered", kid: pair.kid, key: pair.key };
    });
  }

  async remove(id: string) {
    this.fronts.delete(id);
    await this.serial(id, async () => {
      const pair = await this.read(id);
      if (!pair) return;
      // Leave only a deletion receipt while offline. No key survives a revoke.
      await this.o.store.set(ref(id), JSON.stringify({ account: pair.account }), { synced: false });
      if (await this.request(pair.account, "DELETE", path(id))) await this.o.store.delete(ref(id));
    });
  }

  async sweep() {
    for (const { ref: item } of await this.o.store.list({ kind: "device" })) {
      if (!item.name.startsWith(prefix)) continue;
      const id = item.name.slice(prefix.length);
      if (!this.paired(id) || !(await this.read(id))?.key) await this.remove(id).catch(() => {});
    }
  }

  inFront(app: PhoneApp) {
    if (this.o.front(app)) return true;
    for (const [id, until] of this.fronts) if (until > this.now() && this.paired(id)?.app === app) return true;
    return false;
  }

  async notify(notice: Notice, preview = "") {
    const app = appForPush(notice);
    if (!app || this.inFront(app)) return;
    const phones = this.o.registry()?.list().filter(d => d.kind === "phone" && d.app === app) ?? [];
    if (!phones.length) return;
    const account = await this.o.account()?.accountId();
    if (!account) return;
    const sealed: Record<string, unknown> = {};
    for (const { id } of phones) {
      const pair = await this.read(id);
      if (!pair?.key || pair.account !== account || pair.app !== app || !this.paired(id)) continue;
      const value = seal(pair, notice, preview);
      if (value) sealed[id] = value;
    }
    for (const id of Object.keys(sealed)) if (!this.paired(id)) delete sealed[id];
    if (Object.keys(sealed).length && !this.inFront(app)) await this.request(account, "POST", "/v1/notify", { badge: 1, sealed });
  }
}
