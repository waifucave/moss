// The engine's side of `files.phone` (packages/protocol/src/phone-files.ts): one stream to a phone, requests out, answers back.
// The phone is reached over this computer's own link to it, or through another of the person's computers that has one
// (`links/through-here.ts` passes the stream on). A phone nobody reaches is said to be away at once, in one line; nothing waits
// for it to come back.
import { PHONE_FILES_ANSWERS, PHONE_FILES_LABEL, PhoneFilesReady, PhoneFilesReply, type PhoneFilesAnswer, type PhoneFilesMethod } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { Link, LinkStream, LinkTransport } from "../contracts/link-transport";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** How long a phone has to say `ready`, and to answer one request. */
export const PHONE_FILES_READY_MS = 4_000;
export const PHONE_FILES_ASK_MS = 30_000;

/** The one line for a phone that can't be reached, with what to do. */
export const phoneAwayLine = (phone: string): string =>
  `${phone} can't be reached: MOSS isn't open on it. Ask the person to open MOSS on the phone, then try again; a file for them to have later goes in the library with send_file.`;
/** The one line for a phone whose app doesn't serve the folder yet. */
export const phoneOlderLine = (phone: string): string => `${phone} needs a newer MOSS for its files: update the MOSS app on the phone.`;

const away = (phone: string): ContractError => new ContractError("computer_offline", phoneAwayLine(phone), { computer: phone });

export interface PhoneLinkOptions {
  transport: Pick<LinkTransport, "connect" | "links" | "watch">;
  /** The device of the phone's MOSS app, while the phone is paired and not revoked. */
  device(phone: string): string | undefined;
  /** The person's other computers, by device: one of them may have the link to the phone. */
  computers(): readonly string[];
  /** Whether the phone's app, linked here now, said that it serves its folder; undefined when it isn't linked here. */
  serves?(device: string): boolean | undefined;
  readyMs?: number;
  askMs?: number;
}

/** One open stream. */
class PhoneFilesStream {
  #next = 0;
  readonly #asked = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; timer: ReturnType<typeof setTimeout> }>();
  #ended = false;
  #isReady = false;
  readonly ready: Promise<void>;
  #readyResolve!: () => void;
  #readyReject!: (e: unknown) => void;

  constructor(private readonly stream: LinkStream, private readonly phone: string, private readonly askMs: number, private readonly gone: () => void) {
    this.ready = new Promise<void>((resolve, reject) => { this.#readyResolve = resolve; this.#readyReject = reject; });
    this.ready.catch(() => undefined);
    stream.onData((bytes) => this.#onBytes(bytes));
    stream.onEnd(() => this.close());
  }

  get live(): boolean { return !this.#ended; }

  ask(method: PhoneFilesMethod, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (this.#ended) return Promise.reject(away(this.phone));
    if (signal?.aborted === true) return Promise.reject(new ContractError("cancelled", "the call was stopped"));
    const id = ++this.#next;
    return new Promise<unknown>((resolve, reject) => {
      const off = () => signal?.removeEventListener("abort", stopped);
      const settle = (then: () => void) => { clearTimeout(timer); this.#asked.delete(id); off(); then(); };
      const stopped = () => settle(() => reject(new ContractError("cancelled", "the call was stopped")));
      const timer = setTimeout(() => settle(() => reject(new ContractError("timeout", `${this.phone} didn't answer in time; try again`))), this.askMs);
      signal?.addEventListener("abort", stopped, { once: true });
      this.#asked.set(id, { timer, resolve: (v) => settle(() => resolve(v)), reject: (e) => settle(() => reject(e)) });
      this.stream.write(enc.encode(JSON.stringify({ id, method, params }))).catch(() => this.close());
    });
  }

  close(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#readyReject(away(this.phone));
    for (const w of [...this.#asked.values()]) w.reject(away(this.phone));
    try { this.stream.end(); } catch { /* gone */ }
    this.gone();
  }

  #onBytes(bytes: Uint8Array): void {
    let msg: unknown;
    try { msg = JSON.parse(dec.decode(bytes)); } catch { return this.close(); }
    if (!this.#isReady) {
      if (PhoneFilesReady.safeParse(msg).success) { this.#isReady = true; this.#readyResolve(); }
      return;
    }
    const r = PhoneFilesReply.safeParse(msg);
    if (!r.success) return;
    const waiting = this.#asked.get(r.data.id);
    if (r.data.ok) waiting?.resolve(r.data.value);
    else waiting?.reject(refusal(r.data.error.code, r.data.error.message));
  }
}

/** The phone's own refusal as the tree's. */
function refusal(code: string, message: string): ContractError {
  switch (code) {
    case "not_found": case "conflict": case "invalid": return new ContractError(code, message);
    case "outside": return new ContractError("refused", message, { reason: "outside" });
    case "full": return new ContractError("refused", message, { reason: "full" });
    default: return new ContractError("failed", message);
  }
}

export class PhoneLink {
  readonly #streams = new Map<string, PhoneFilesStream>();
  readonly #opening = new Map<string, Promise<PhoneFilesStream>>();
  readonly #off: Unsubscribe;

  constructor(private readonly o: PhoneLinkOptions) {
    this.#off = o.transport.watch((view) => { if (!view.up) this.#streams.get(view.peer)?.close(); });
  }

  async ask<M extends PhoneFilesMethod>(phone: string, method: M, params: Record<string, unknown>, signal?: AbortSignal): Promise<PhoneFilesAnswer<M>> {
    const answer = PHONE_FILES_ANSWERS[method].safeParse(await (await this.#stream(phone)).ask(method, params, signal));
    if (!answer.success) throw new ContractError("failed", `${phone} answered in a way this environment doesn't take`);
    return answer.data as PhoneFilesAnswer<M>;
  }

  /** The phone was unpaired: its stream is closed at once. */
  deviceGone(device: string): void { this.#streams.get(device)?.close(); }

  close(): void {
    this.#off();
    for (const s of [...this.#streams.values()]) s.close();
  }

  async #stream(phone: string): Promise<PhoneFilesStream> {
    const device = this.o.device(phone);
    if (device === undefined) throw away(phone);
    const live = this.#streams.get(device);
    if (live?.live === true) return live;
    let opening = this.#opening.get(device);
    if (opening === undefined) this.#opening.set(device, (opening = this.#open(phone, device).finally(() => this.#opening.delete(device))));
    return opening;
  }

  async #open(phone: string, device: string): Promise<PhoneFilesStream> {
    const up = new Set(this.o.transport.links().filter((v) => v.up).map((v) => v.peer));
    if (up.has(device)) {
      if (this.o.serves?.(device) === false) throw new ContractError("not_installed", phoneOlderLine(phone), { computer: phone });
      const here = await this.#over(phone, device, device, { v: 1 });
      if (here !== undefined) return here;
    }
    // Not linked here: one of the person's other computers may have it. Each refuses at once when it doesn't.
    const others = await Promise.all(this.o.computers().filter((c) => up.has(c)).map((c) => this.#over(phone, device, c, { v: 1, for: device })));
    const [first, ...rest] = others.filter((s): s is PhoneFilesStream => s !== undefined);
    for (const s of rest) s.close();
    if (first === undefined) throw away(phone);
    this.#streams.set(device, first);
    return first;
  }

  /** A stream over the link to `peer`, once the phone said ready on it; undefined where it didn't. */
  async #over(phone: string, device: string, peer: string, meta: Record<string, unknown>): Promise<PhoneFilesStream | undefined> {
    const readyMs = this.o.readyMs ?? PHONE_FILES_READY_MS;
    let link: Link;
    try { link = await this.o.transport.connect(peer, { signal: AbortSignal.timeout(readyMs) }); } catch { return undefined; }
    const s: PhoneFilesStream = new PhoneFilesStream(link.openStream(PHONE_FILES_LABEL, "files", meta), phone, this.o.askMs ?? PHONE_FILES_ASK_MS, () => {
      if (this.#streams.get(device) === s) this.#streams.delete(device);
    });
    const late = setTimeout(() => s.close(), readyMs);
    try { await s.ready; } catch { return undefined; } finally { clearTimeout(late); }
    if (peer === device) this.#streams.set(device, s);
    return s;
  }
}
