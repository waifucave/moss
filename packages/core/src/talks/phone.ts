// A phone owns the microphone and speaker. Only the environment's active voice provider
// can use these two streams. A phone is never given a stream id, a plugin id or a send-as-user call.
import { TALK_METHODS as M, type OpenTalk } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { MossConn, MossHandler } from "../ipc/moss";
import { handler } from "../rpc/handler";
import { isPhoneCaller } from "../rpc/phone-door";
import type { StreamEvent, StreamHub } from "../streams/hub";
import type { Talks } from "./service";

type Endpoint = { pluginId: string; side: "ui" };
const MIC = "phone-mic", SPEAKER = "phone-speaker";
const CHUNK = 24_000, MAX_QUEUED = 4 * CHUNK, MAX_FRAME = 4 * 1024 * 1024;
type Reply = { pcm?: string; cut?: true; ended?: true };
const over = () => new ContractError("closed", "This voice conversation has ended.");
const empty = Buffer.alloc(0);

function microphone(pcm: string): Buffer {
  const bytes = Buffer.from(pcm, "base64");
  if (bytes.length === 0 || bytes.length > CHUNK || bytes.length % 2 !== 0 || bytes.toString("base64") !== pcm) {
    throw new ContractError("invalid", "Expected one piece of 24 kHz mono PCM.");
  }
  return bytes;
}

/** The voice plugin frames output with a kind byte and a little-endian length. Keep only
 *  whole PCM samples and the instruction to cut playback. Frames can span several hub chunks. */
class Sound {
  #remainder = empty;
  #samples = empty;
  #cut = false;
  clear(): void { this.#remainder = empty; this.#samples = empty; this.#cut = false; }
  accept(piece: Uint8Array): void {
    const bytes = Buffer.concat([this.#remainder, piece]);
    let at = 0;
    while (bytes.length - at >= 5) {
      const kind = bytes[at], length = bytes.readUInt32LE(at + 1);
      if (length > MAX_FRAME || (kind !== 1 && kind !== 2) || length % 2 || (kind === 2 && length !== 0)) throw over();
      if (bytes.length - at < length + 5) break;
      at += 5;
      if (kind === 2) { this.#samples = empty; this.#cut = true; }
      else {
        const joined = Buffer.concat([this.#samples, bytes.subarray(at, at + length)]);
        if (joined.length > MAX_QUEUED) this.#cut = true;
        this.#samples = joined.length > MAX_QUEUED ? Buffer.from(joined.subarray(-MAX_QUEUED)) : joined;
      }
      at += length;
    }
    this.#remainder = at < bytes.length ? Buffer.from(bytes.subarray(at)) : empty;
  }
  take(): Reply | undefined {
    if (!this.#cut && !this.#samples.length) return undefined;
    const r: Reply = {};
    if (this.#cut) { r.cut = true; this.#cut = false; }
    if (this.#samples.length) {
      r.pcm = this.#samples.subarray(0, CHUNK).toString("base64");
      this.#samples = this.#samples.subarray(CHUNK);
    }
    return r;
  }
}

class PhoneTalk {
  readonly sound = new Sound();
  readonly #hub: StreamHub;
  readonly #endpoint: Endpoint;
  readonly #talks: Talks;
  readonly #conn: MossConn;
  #mic: string | undefined;
  #speaker: string | undefined;
  #off: (() => void)[] = [];
  #waiting: ((r: Reply) => void) | undefined;
  #done = false;
  #writing = false;
  #early = empty;

  constructor(hub: StreamHub, talks: Talks, conn: MossConn, readonly talk: OpenTalk) {
    this.#hub = hub; this.#talks = talks; this.#conn = conn;
    this.#endpoint = { pluginId: talk.plugin, side: "ui" };
  }
  start(): void {
    this.#conn.follows.set(this.talk.id, () => this.end());
    this.#off.push(this.#talks.watch((open) => {
      if (!open.some((t) => t.id === this.talk.id)) this.end();
    }));
    this.#off.push(this.#hub.accept(this.#endpoint, SPEAKER, (event) => {
      try { this.#output(event); } catch { this.end(); }
    }));
  }
  #output(e: StreamEvent): void {
    if (this.#done) return;
    if (e.type === "opened") {
      if (e.meta["talk"] !== this.talk.id || this.#speaker !== undefined) {
        this.#hub.cancel(e.id, this.#endpoint, "This voice conversation has ended.");
        return;
      }
      this.#speaker = e.id;
      // The host is now following this talk. Before this point the microphone may
      // already have produced its first syllables. Keep at most half a second.
      this.#off.push(this.#hub.open(this.#endpoint, MIC, { talk: this.talk.id }, (m) => {
        if (m.type === "open") this.#mic = m.id;
        if (m.type === "aborted") this.end();
      }));
      if (this.#mic && this.#early.length) {
        const bytes = this.#early;
        this.#early = empty;
        void this.#hub.write(this.#mic, this.#endpoint, bytes).catch(() => this.end());
      }
      return;
    }
    if (e.id !== this.#speaker) return;
    if (e.type === "end" || e.type === "aborted") { this.end(); return; }
    if (e.type !== "chunk") return;
    this.sound.accept(e.data);
    this.#hub.ack(e.id, this.#endpoint, e.data.length);
    if (this.#waiting) {
      const result = this.sound.take();
      if (result) this.#waiting(result);
    }
  }
  async write(bytes: Buffer): Promise<void> {
    if (this.#done) throw over();
    if (!this.#mic) {
      this.#early = Buffer.concat([this.#early, bytes]).subarray(-CHUNK);
      return;
    }
    if (this.#writing) throw new ContractError("conflict", "Send one microphone frame at a time.");
    this.#writing = true;
    try { await this.#hub.write(this.#mic, this.#endpoint, bytes); }
    finally { this.#writing = false; }
  }
  read(): Promise<Reply> | Reply {
    if (this.#done) return { ended: true };
    if (this.#waiting) throw new ContractError("conflict", "A voice read is already waiting.");
    const reply = this.sound.take();
    if (reply) return reply;
    return new Promise<Reply>((resolve) => {
      const timer = setTimeout(() => this.#waiting?.({}), 2_000);
      this.#waiting = (r) => { clearTimeout(timer); this.#waiting = undefined; resolve(r); };
    });
  }
  end(): void {
    if (this.#done) return;
    this.#done = true;
    this.#early = empty;
    this.sound.clear();
    this.#conn.follows.delete(this.talk.id);
    this.#waiting?.({ ended: true });
    for (const off of this.#off.splice(0)) off();
    this.#talks.end({ id: this.talk.id });
  }
}

export function phoneTalkMethods(talks: Talks, streams: () => StreamHub | undefined, candidates: () => readonly string[], fallback?: (preferred: string, actual: string) => void): Record<string, MossHandler> {
  const owners = new WeakMap<MossConn, PhoneTalk>();
  const check = (conn: MossConn): string => {
    if (conn.role !== "remote" || !isPhoneCaller(conn.caller) || !conn.caller.device) throw over();
    return conn.caller.device;
  };
  const mine = (conn: MossConn, id: string): PhoneTalk => {
    check(conn);
    const current = owners.get(conn);
    if (current?.talk.id !== id) throw over();
    return current;
  };
  // Settings orders the declared providers, with the bundled one first by default.
  let lastFallback: string | undefined;
  const available = (hub?: StreamHub) => {
    if (!hub || !talks.on) return undefined;
    const providers = candidates();
    const plugin = providers.find(pluginId => talks.mayUse(pluginId) && hub.accepts({ pluginId, side: "ui" }, MIC));
    return plugin ? { plugin, preferred: providers[0]! } : undefined;
  };
  return {
    [M.phoneReady.name]: (c, raw) => handler(M.phoneReady, () => {
      check(c);
      return { on: talks.on, available: available(streams()) !== undefined };
    })(raw, { caller: c.caller }),
    [M.phoneOpen.name]: (c, raw) => handler(M.phoneOpen, ({ session }) => {
      const device = check(c), hub = streams(), selected = available(hub);
      if (!hub || !selected) throw new ContractError("refused", "Voice is unavailable on the linked environment.");
      const { plugin, preferred } = selected;
      const talk = talks.open({ session, conn: c.connId, device, plugin, window: "phone-" + c.connId, phone: true });
      const current = new PhoneTalk(hub, talks, c, talk);
      try { current.start(); } catch (error) { current.end(); throw error; }
      owners.set(c, current);
      // Readiness probes never announce a handoff. A successful return to
      // the selected voice ends the episode, so a later failure is heard.
      const key = plugin === preferred ? undefined : preferred + "#" + plugin;
      if (key !== undefined && key !== lastFallback) fallback?.(preferred, plugin);
      lastFallback = key;
      return { id: talk.id, rate: 24000 as const, until: talk.until };
    })(raw, { caller: c.caller }),
    [M.phoneWrite.name]: (c, raw) => handler(M.phoneWrite, async ({ id, pcm }) => {
      await mine(c, id).write(microphone(pcm));
      return { ok: true as const };
    })(raw, { caller: c.caller }),
    [M.phoneRead.name]: (c, raw) => handler(M.phoneRead, ({ id }) => mine(c, id).read())(raw, { caller: c.caller }),
    [M.phoneEnd.name]: (c, raw) => handler(M.phoneEnd, ({ id }) => {
      mine(c, id).end();
      owners.delete(c);
      return { ok: true as const };
    })(raw, { caller: c.caller }),
  };
}
