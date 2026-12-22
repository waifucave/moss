// A connection that breaks while it is being made ends the wait at once ("failed" or "closed"), is tried once more by
// itself, and then is said in plain words; "disconnected" can recover and is not a failure. Fake peer connections only.
import { describe, expect, test } from "bun:test";
import type { PairChannel } from "@waifucave/moss-service-handshake/client";
import { connectFailureWords } from "../src/app";
import { LinkError, type ChannelLike } from "../protocol/rtc-link";
import { answer, dial, dialWithRetry, SignalRouter, type PeerConnection, type RtcEnvironment } from "../protocol/signalling";

function fakeChannel(label: string): ChannelLike {
  return {
    label, readyState: "connecting", binaryType: "arraybuffer", bufferedAmount: 0, bufferedAmountLowThreshold: 0,
    send() {}, close() {}, onopen: null, onclose: null, onmessage: null, onbufferedamountlow: null,
  };
}

interface Fake extends PeerConnection {
  state: string;
  channels: ChannelLike[];
  closed: boolean;
  setState(state: string): void;
  openChannels(): void;
}

function fakePeer(): Fake {
  const pc: Fake = {
    state: "new", channels: [], closed: false,
    get connectionState() { return pc.state; },
    createDataChannel(label: string) { const ch = fakeChannel(label); pc.channels.push(ch); return ch; },
    async createOffer() { return { type: "offer", sdp: "o" }; },
    async createAnswer() { return { type: "answer", sdp: "a" }; },
    async setLocalDescription() {},
    async setRemoteDescription() {},
    async addIceCandidate() {},
    get localDescription() { return { type: "x", sdp: "sdp" }; },
    onicecandidate: null, ondatachannel: null, onconnectionstatechange: null,
    close() { pc.closed = true; },
    setState(state) { pc.state = state; pc.onconnectionstatechange?.({}); },
    openChannels() { for (const ch of pc.channels) { (ch as { readyState: string }).readyState = "open"; ch.onopen?.({}); } },
  };
  return pc;
}

const channel = { send: async () => undefined } as unknown as PairChannel;
const later = (fn: () => void, ms = 20) => void setTimeout(fn, ms);

/** An environment that hands out the given peers in order, each with a script run once its offer or answer is out. */
function env(peers: Fake[]): RtcEnvironment {
  let i = 0;
  return { iceServers: [], createPeerConnection: () => peers[i++]! };
}
const timed = async <T>(p: Promise<T>): Promise<{ v?: T; e?: unknown; ms: number }> => {
  const t0 = Date.now();
  const result: { v?: T; e?: unknown } = await p.then((v) => ({ v }), (e: unknown) => ({ e }));
  return { ...result, ms: Date.now() - t0 };
};

describe("a connection that breaks while it is being made", () => {
  test("failed during dial ends the wait at once, with a clear reason", async () => {
    const pc = fakePeer();
    later(() => pc.setState("failed"));
    const r = await timed(dial({ channel, router: new SignalRouter(), rtc: env([pc]), peer: "p", timeoutMs: 5000 }));
    expect((r.e as LinkError).code).toBe("failed");
    expect((r.e as LinkError).message).toContain("the connection failed");
    expect(r.ms).toBeLessThan(2000);
    expect(pc.closed).toBe(true);
  });

  test("closed during dial ends the wait at once", async () => {
    const pc = fakePeer();
    later(() => pc.setState("closed"));
    const r = await timed(dial({ channel, router: new SignalRouter(), rtc: env([pc]), peer: "p", timeoutMs: 5000 }));
    expect((r.e as LinkError).code).toBe("closed");
    expect(r.ms).toBeLessThan(2000);
  });

  test("failed during answer ends the wait at once", async () => {
    const pc = fakePeer();
    later(() => pc.setState("failed"));
    const offer = { v: 1 as const, at: 0, session: "s1", type: "offer" as const, sdp: "o" };
    const r = await timed(answer({ channel, router: new SignalRouter(), rtc: env([pc]), offer, peer: "p", timeoutMs: 5000 }));
    expect((r.e as LinkError).code).toBe("failed");
    expect(r.ms).toBeLessThan(2000);
    expect(pc.closed).toBe(true);
  });

  test("a retry that succeeds gives the link, with no error", async () => {
    const first = fakePeer();
    const second = fakePeer();
    later(() => first.setState("failed"));
    later(() => second.openChannels(), 80);
    const link = await dialWithRetry({ channel, router: new SignalRouter(), rtc: env([first, second]), peer: "p", timeoutMs: 5000 });
    expect(link).toBeDefined();
    expect(first.closed).toBe(true);
    link.close("test over");
  });

  test("a retry that fails too ends in plain words, with the Try again button left to the page", async () => {
    const first = fakePeer();
    const second = fakePeer();
    later(() => first.setState("failed"));
    later(() => second.setState("closed"), 80);
    const err = await dialWithRetry({ channel, router: new SignalRouter(), rtc: env([first, second]), peer: "p", timeoutMs: 5000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LinkError);
    const words = connectFailureWords(err, "Studio");
    expect(words).toBe("The connection to Studio broke while it was being set up, and a second try didn't help.");
    expect(connectFailureWords(new LinkError("offline", "x"), "Studio")).toBe("Couldn't reach Studio. It may be asleep or offline.");
  });

  test("a timeout is not retried", async () => {
    let made = 0;
    const rtc: RtcEnvironment = { iceServers: [], createPeerConnection: () => (made++, fakePeer()) };
    const err = await dialWithRetry({ channel, router: new SignalRouter(), rtc, peer: "p", timeoutMs: 50 }).catch((e: unknown) => e);
    expect((err as LinkError).code).toBe("timeout");
    expect(made).toBe(1);
  });

  test("disconnected is not a failure: the dial goes on and succeeds when it comes back", async () => {
    const pc = fakePeer();
    later(() => pc.setState("disconnected"), 20);
    later(() => { pc.setState("connected"); pc.openChannels(); }, 80);
    const link = await dial({ channel, router: new SignalRouter(), rtc: env([pc]), peer: "p", timeoutMs: 5000 });
    expect(pc.closed).toBe(false);
    link.close("test over");
  });
});
