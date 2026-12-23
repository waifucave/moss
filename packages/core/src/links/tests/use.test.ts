// What counts as the person or an agent using a link (links/use.ts), and what MOSS keeps going by itself.
import { expect, test } from "bun:test";
import { isUse } from "../use";

test("their messages, acts, turns, files and screens are use; sync, clocks and a quiet hand-over aren't", () => {
  const place = (call: string) => isUse("link.agent.place", { computer: "Studio", call, params: {} });
  for (const m of ["peer.session.send", "link.session.deliver", "link.session.stop", "link.session.work", "peer.call", "agent.turn", "agent.event", "tree.read", "tool.run", "browser.cdp", "computer.takeHold"]) expect([m, isUse(m, {})]).toEqual([m, true]);
  for (const m of ["sync.heads", "sync.pull", "sync.push", "peer.hello", "computer.hello", "agent.pause", "agent.stop", "tree.changed", "clock.ping"]) expect([m, isUse(m, {})]).toEqual([m, false]);
  for (const c of ["session.act", "session.begin", "agent.folders", "file.put", "picture.put"]) expect([c, place(c)]).toEqual([c, true]);
  for (const c of ["move.begin", "move.write", "move.session", "move.take", "session.told"]) expect([c, place(c)]).toEqual([c, false]);
  expect(isUse("link.agent.place", undefined)).toBe(false);
});
