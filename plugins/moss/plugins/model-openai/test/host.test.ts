// moss/model-openai's host half: it asks OpenAI alone, with the models' key by name; and says so when the key stays at an address of the person's own.
import { expect, test } from "bun:test";
import { listen, ready, talk } from "../host/index";
import { Talking, type TalkState } from "../../voice/src/talking";

type Fetch = Parameters<typeof ready>[1]["api"]["net"]["fetch"];
const ctx = (fetch: Fetch) => ({ signal: new AbortController().signal, api: { net: { fetch } } });
const recording = { audio: new Uint8Array(32_000), format: "pcm16-16k" };

test("a recording goes to OpenAI's own host with the `api-key` entry, and comes back as text", async () => {
  const asked: [string, unknown][] = [];
  const c = ctx(async (url, _init, options) => { asked.push([new URL(url).origin + "/", options?.auth]); return Response.json({ text: "Run the tests." }); });
  expect(await ready({}, c)).toMatchObject({ ready: true });
  expect(await listen(recording, c)).toEqual({ text: "Run the tests.", seconds: 1, costUsd: expect.closeTo(0.27 / 3_600, 9) });
  expect(asked).toEqual(Array(2).fill(["https://api.openai.com/", "api-key"]));
});

test("with OpenAI set to an address of the person's own, it says so", async () => {
  const c = ctx(async () => { throw Object.assign(new Error("its key goes there and nowhere else"), { code: "refused", detail: { ownAddress: true } }); });
  expect(await ready({}, c)).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" });
  expect(await listen(recording, c)).toEqual({ note: "OpenAI is set to an address of your own, which MOSS doesn't use for speech." });
});

test("what it waits for is said: the person's key, or another in place of the one OpenAI refused", async () => {
  const none = ctx(async () => { throw Object.assign(new Error("no key"), { code: "no_credential" }); });
  expect(await ready({}, none)).toMatchObject({ ready: false, needs: "key", why: "add your OpenAI key in Settings first" });
  const wrong = ctx(async () => Response.json({ error: { message: "bad key" } }, { status: 401 }));
  expect(await ready({}, wrong)).toMatchObject({ ready: false, needs: "new-key", why: "OpenAI didn't take your key" });
});

test("a talk through it: the person's words go to the session, the agent's answer to the voice, over a socket the host puts the key on", async () => {
  const sent: Record<string, any>[] = [], said: unknown[] = [], states: TalkState[] = [];
  let socket: { url: string; auth: unknown; onmessage?: (text: string) => void; onclose?: (i: { code: number; reason: string }) => void } | undefined;
  const c = { signal: new AbortController().signal, api: { net: {
    fetch: async () => Response.json({}),
    socket: async (url: string, _init: unknown, opts?: { auth?: unknown }) => (socket = Object.assign({ url, auth: opts?.auth }, {
      protocol: "", close: () => undefined,
      send: (text: string) => {
        const m = JSON.parse(text) as { type: string };
        if (m.type !== "session.input_audio.append") sent.push(m);
        if (m.type === "session.start") queueMicrotask(() => socket!.onmessage!(JSON.stringify({ type: "session.started" })));
        return true;
      },
    })),
  } } };
  const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 400; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };
  let session: (e: Record<string, unknown>) => void = () => undefined;
  const talking = new Talking({
    provider: {
      open: (name, again) => talk.open(again ? { talk: name, again } : { talk: name, model: "gpt-live-1.2", instructions: "Be short.", history: [{ who: "person", text: "Hello" }] }, c as never),
      hear: (name, audio) => talk.hear({ talk: name, audio }), answer: (name, p) => talk.answer({ talk: name, ...p }), hush: (name) => talk.tell({ talk: name, hush: true }), stop: (name) => talk.tell({ talk: name, stop: true }),
    },
    sound: () => undefined, say: async (w) => said.push(w), follow: (l) => { session = l; return () => undefined; }, state: (s) => states.push(s), over: () => undefined, log: () => undefined,
  });
  void talking.run();
  await until(() => states.at(-1)?.phase === "listening");
  expect([new URL(socket!.url).host, socket!.auth]).toEqual(["api.openai.com", "api-key"]);
  const from = (m: Record<string, unknown>): void => socket!.onmessage!(JSON.stringify(m));
  from({ type: "session.input_transcript.delta", offset_ms: 100, delta: "Do the tests pass?" });
  from({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "item_1", target: "client" } });
  await until(() => said.length === 1);
  expect(said).toEqual([{ text: "Do the tests pass?", through: { asks: "Do the tests pass?" } }]);
  for (const e of [{ type: "user_message", text: "x", spoken: {}, disposition: "turn" }, { type: "turn_started" }, { type: "assistant_delta", delta: "All forty pass." }, { type: "turn_completed", stopReason: "end_turn" }]) session(e);
  await until(() => sent.some((m) => m.type === "session.commentary.append"));
  expect(sent.find((m) => m.type === "session.commentary.append")).toMatchObject({ delegation_id: "item_1", content: "All forty pass." });
  talking.stop();
});
