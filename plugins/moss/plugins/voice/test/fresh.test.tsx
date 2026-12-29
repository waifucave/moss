// The player (`client/player.tsx`) outlives its host half: one started anew counts its stops from nothing and knows of no hold and no talk. The player takes that
// as its state, so that the button that stops the voice works from the first press on, and nothing stays silent for a hold that is long over.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { fakeApi, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { Player, setPlayerAudio } from "../client/player";

afterEach(() => { cleanup(); setPlayerAudio(undefined); });

test("after its host half was started anew one press still stops the voice, and a hold that is gone holds nothing back", async () => {
  let accepted!: (stream: unknown, meta: Record<string, unknown>) => void, stopped = 0, played = 0;
  let now: { holds: string[]; stops: Record<string, number> } = { holds: [], stops: { alpha: 1 } };
  const heard = new Map<string, (data: unknown) => void>();
  setPlayerAudio(() => ({
    currentTime: 0, destination: {}, createBuffer: (_c, n, rate) => ({ getChannelData: () => new Float32Array(n), duration: n / rate }),
    createBufferSource: () => ({ buffer: null, onended: null, connect: () => undefined, start: () => { played++; }, stop: () => { stopped++; } }),
  }));
  const api = fakeApi({
    pluginId: "moss/voice",
    streams: { accept: (n: string, l: typeof accepted) => { if (n === "speech") accepted = l; return Object.assign(() => undefined, { opened: Promise.resolve() }); } },
    host: { call: async (name: string) => (name === "ready" ? now : undefined), on: (name: string, l: (d: unknown) => void) => { heard.set(name, l); return () => undefined; } },
    turns: { take: async () => ({ id: "t", until: 0, done: () => undefined, extend: () => undefined, lost: new Promise(() => undefined) }), watch: () => () => undefined },
  } as never);
  render(<TestLayer runtime={runtimeWith({ api: () => api })}><Player /></TestLayer>);
  await act(() => settle(4));
  const say = async (utterance: string): Promise<void> => {
    const pieces = [new Uint8Array(4_800)];
    accepted({ getReader: () => ({ read: () => (pieces.length > 0 ? Promise.resolve({ done: false, value: pieces.shift() }) : new Promise(() => undefined)), cancel: async () => undefined }) }, { bot: "alpha", utterance, asked: true });
    await act(() => settle(4));
  };
  heard.get("holds")!({ utterances: ["u_old"] });
  now = { holds: [], stops: {} };
  heard.get("fresh")!({});
  await act(() => settle(4));
  await say("cv_1");
  expect([played, stopped]).toEqual([1, 0]);
  // The first press since: the same number as before the start.
  heard.get("stops")!({ alpha: 1 });
  expect(stopped).toBe(1);
});
