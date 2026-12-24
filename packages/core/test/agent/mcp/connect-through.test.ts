// "Connect" leads through: the yes, then the maker's sign-in by itself, once.
import { expect, test } from "bun:test";
import { CONNECT_THROUGH_MS, ConnectThrough } from "../../../src/agent/mcp/connect-through";

function made(o: { fails?: string } = {}) {
  let now = 1_000;
  const opened: string[] = [], notes: string[] = [];
  const c = new ConnectThrough({
    now: () => now, failed: (card, why) => void notes.push(`${card}: ${why}`),
    signIn: async (id, server) => { if (o.fails !== undefined) throw new Error(o.fails); opened.push(`${id}/${server}`); },
  });
  return { c, opened, notes, later: (ms: number) => { now += ms; } };
}

test("after the yes the server's asking opens its sign-in, and only once", () => {
  const m = made();
  m.c.pressed("mcp-notes", "card_1");
  m.c.state("mcp-notes", "found");
  m.c.state("mcp-notes", "running");
  m.c.asks("mcp-notes", "notes");
  m.c.asks("mcp-notes", "notes");
  expect(m.opened).toEqual(["mcp-notes/notes"]);
});

test("one added any other way, one whose yes isn't there, one the person said no to and one that was removed open nothing", () => {
  const m = made();
  m.c.state("mcp-a", "running");
  m.c.asks("mcp-a", "a");
  m.c.pressed("mcp-b", "card_b");
  m.c.asks("mcp-b", "b");
  for (const state of ["refused", "removed", "off"] as const) {
    m.c.pressed("mcp-c", "card_c");
    m.c.state("mcp-c", state);
    m.c.state("mcp-c", "running");
    m.c.asks("mcp-c", "c");
  }
  expect(m.opened).toEqual([]);
});

test("a server that asks long after the yes waits for the person's own press", () => {
  const m = made();
  m.c.pressed("mcp-notes", "card_1");
  m.c.state("mcp-notes", "running");
  m.later(CONNECT_THROUGH_MS + 1);
  m.c.asks("mcp-notes", "notes");
  expect(m.opened).toEqual([]);
});

test("a sign-in that couldn't start says why, for the card of that yes", async () => {
  const m = made({ fails: "Its sign-in service didn't answer. Try again later." });
  m.c.pressed("mcp-notes", "card_1");
  m.c.state("mcp-notes", "running");
  m.c.asks("mcp-notes", "notes");
  await Bun.sleep(1);
  expect(m.notes).toEqual(["card_1: Its sign-in service didn't answer. Try again later."]);
});
