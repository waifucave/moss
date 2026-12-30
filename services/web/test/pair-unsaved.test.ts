// A pairing whose record the browser can't keep (its storage is full, or a private window gives none): the computer
// has answered `paired` by then, and the page must hear of the failure at once rather than wait out the invite.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HandshakeClient } from "@waifucave/moss-service-handshake/client";
import { harnessReady, type HandshakeHarness, startHandshake } from "@waifucave/moss-service-handshake/harness";
import { Companion, MemoryStore, PairingError, type PairRecord } from "../src/app";
import { readInvite, type RtcEnvironment } from "../protocol";
import { MemoryPairStore } from "../../../plugins/moss/plugins/companion-web/src/contracts";
import { WebLinkHost } from "../../../plugins/moss/plugins/companion-web/src/web-host";

const ready = harnessReady();
let harness: HandshakeHarness;
beforeAll(async () => {
  if (ready) harness = await startHandshake();
}, 60_000);
afterAll(async () => {
  await harness?.stop();
}, 30_000);

const noRtc: RtcEnvironment = {
  createPeerConnection: () => {
    throw new Error("no WebRTC in this test");
  },
  iceServers: [],
};

const within = <T>(p: Promise<T>, ms: number): Promise<{ v: T } | { e: unknown } | "still waiting"> =>
  Promise.race([p.then((v) => ({ v }), (e: unknown) => ({ e })), new Promise<"still waiting">((r) => setTimeout(() => r("still waiting"), ms))]);

describe.skipIf(!ready)("pairing", () => {
  test("a pairing the browser can't save fails at once and says so; it does not go on waiting for the computer", async () => {
    const devices: { id: string; kind: string }[] = [];
    const host = new WebLinkHost({
      client: new HandshakeClient({
        origin: harness.url,
        fetch: async (request) => {
          const headers = new Headers(request.headers);
          headers.set("cf-connecting-ip", "198.51.100.77");
          return fetch(new Request(request, { headers }));
        },
      }),
      webOrigin: "https://moss.test",
      inviteHandshake: harness.url,
      computerName: "Studio",
      rtc: noRtc,
      store: new MemoryPairStore(),
      registry: {
        list: () => devices as never,
        add: async (device: { id: string; kind: string }) => void devices.push({ id: device.id, kind: device.kind }),
        watch: () => () => undefined,
      } as never,
      confirm: async () => ({ confirmed: true, card: "card-1" }),
      adopt: () => undefined,
    } as never);
    await host.start();
    try {
      const invite = readInvite(new URL(await host.createInvite({ code: "481516", expiresAt: Date.now() + 10 * 60_000 })).hash)!;
      // A browser whose IndexedDB refuses the write (storage full, or a private window that gives none).
      const store = new MemoryStore();
      store.put = async (_record: PairRecord) => {
        throw new Error("the store is full");
      };
      const companion = new Companion({ store, rtc: noRtc, handshake: "https://handshake.invalid", allowedHandshakes: [harness.url], name: "Test browser" });
      let words: string[] = [];
      const outcome = await within(companion.pair(invite, { onWords: (w) => (words = w) }), 8000);
      expect(words).toHaveLength(4); // the exchange itself ran: the computer confirmed and answered `paired`
      expect(outcome).not.toBe("still waiting");
      expect((outcome as { e: unknown }).e).toBeInstanceOf(PairingError);
      expect(((outcome as { e: PairingError }).e).code).toBe("failed");
    } finally {
      host.stop();
    }
  }, 30_000);
});
