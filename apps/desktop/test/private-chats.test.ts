// What the app does for private chats as it connects, closes and quits (`src/main/private-chats.ts`).
import { expect, test } from "bun:test";
import { CLOSE_MS, PrivateChatsHere } from "../src/main/private-chats";

function app(answers: () => Promise<unknown> = async () => ({ ok: true })) {
  const asked: unknown[] = [], lines: string[] = [];
  const client = { request: (async (method: string, params: unknown, ms: number) => { asked.push([method, params, ms]); return answers(); }) as never };
  return { asked, lines, client, chats: new PrivateChatsHere({ log: (l) => void lines.push(l), changed: () => undefined }) };
}
const CLOSE = ["session.closePrivate", {}, CLOSE_MS];
const settled = () => new Promise((r) => setTimeout(r, 0));

test("an engine that knows no private chats is never asked to delete them, so a quit goes on at once", async () => {
  const a = app();
  a.chats.connected(a.client, false);
  await a.chats.end(a.client);
  await a.chats.end(undefined);
  expect([a.asked, a.lines]).toEqual([[], []]);
});

test("what an earlier run left goes on the first connection; after that a quit with none open asks nothing", async () => {
  const a = app();
  a.chats.connected(a.client, true);
  await settled();
  await a.chats.end(a.client);
  expect(a.asked).toEqual([CLOSE]);
});

test("one that is open goes as the app quits, and stays open when the connection only broke for a moment", async () => {
  const a = app();
  a.chats.connected(a.client, true);
  await settled();
  a.chats.hear("chat");
  a.chats.connected(a.client, true);
  await settled();
  expect([a.asked.length, a.chats.size]).toEqual([1, 1]);
  await a.chats.end(a.client);
  expect([a.asked.length, a.chats.size]).toEqual([2, 0]);
});

test("an engine that can't be told doesn't stop a quit; one connected later is asked again, but not over a chat the person has open", async () => {
  let up = false;
  const a = app(async () => { if (!up) throw new Error("the connection closed"); return { ok: true }; });
  a.chats.connected(a.client, true);
  a.chats.hear("chat");
  await a.chats.end(a.client);
  expect([a.chats.size, a.lines.length]).toEqual([0, 2]);
  up = true;
  a.chats.hear("another");
  a.chats.connected(a.client, true);
  await settled();
  expect(a.asked.length).toBe(2);
  a.chats.gone("another");
  a.chats.connected(a.client, true);
  await settled();
  a.chats.connected(a.client, true);
  await settled();
  expect(a.asked.length).toBe(3);
});
