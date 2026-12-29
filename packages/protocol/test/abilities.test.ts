// What a phone can't do, and why (src/abilities.ts): every call a person makes at a computer is a phone's too, or stands there with its reason.
import { expect, test } from "bun:test";
import { carried, LIVES, MOSS_METHODS, PHONE_LACKS, PHONE_LACKS_NAMES } from "../src/index";

const atComputers = [...LIVES].filter(([n, l]) => l.of !== "here" && MOSS_METHODS.get(n)!.roles.some((r) => r === "app" || r === "cli"));
const phones = (n: string) => MOSS_METHODS.get(n)!.roles.includes("remote");

test("a call a phone can't make has its reason, once, and one it can make has none", () => {
  expect(atComputers.map(([n]) => n).filter((n) => !phones(n)).sort()).toEqual([...PHONE_LACKS_NAMES].sort());
  expect(PHONE_LACKS_NAMES.filter((n, i) => PHONE_LACKS_NAMES.indexOf(n) !== i)).toEqual([]);
});

test("of what goes through the one door, only what a phone lacks the means for is kept from it", () => {
  expect(PHONE_LACKS.later.calls.split(" ").filter((n) => carried(n) !== undefined)).toEqual([]);
  expect([...LIVES.keys()].filter((n) => carried(n) !== undefined && !phones(n))).toEqual(["mcpApp.read", "session.putFile", "routine.webhookKey", "plugin.logs"]);
});

test("what a phone does where it changes or starts something is held to its being paired", () => {
  // Read, or changed as from any linked phone before (its model, its level, a stop): no more is asked of them than was.
  const open = [...LIVES].filter(([n, l]) => l.writes === true && l.paired === undefined && phones(n)).map(([n]) => n);
  expect(open).toMatchInlineSnapshot(`
    [
      "session.switchBranch",
      "session.createPr",
      "session.stageImage",
      "plugin.setEnabled",
    ]
  `);
});

test("a phone can archive and restore bots while paired, with deletion and unrestricted edits kept on the desktop", () => {
  for (const name of ["bot.remove", "bot.archived", "bot.restore"]) {
    expect(phones(name)).toBe(true);
    expect(LIVES.get(name)?.paired).toBeDefined();
  }
  expect(phones("bot.delete")).toBe(false);
  expect(phones("bot.edit")).toBe(false);
});

test("a phone can't change a bot's memory: of the calls about it, it has the two that read", () => {
  const phone = [...MOSS_METHODS.values()].filter((m) => m.name.startsWith("memory.") && m.roles.includes("remote")).map((m) => m.name);
  expect(phone).toEqual(["memory.list", "memory.read"]);
});

test("phone folder search and blank library files have separate paired, user-only calls", () => {
  for (const name of ["session.findFiles", "library.create"]) {
    const method = MOSS_METHODS.get(name)!;
    expect([method.roles, method.userOnly]).toEqual([["remote"], true]);
    expect(LIVES.get(name)?.paired).toBeDefined();
  }
});

test("phone talks use only the five paired audio calls, never the window's stream controls", () => {
  const phone = [...MOSS_METHODS.values()].filter((m) => m.name.startsWith("talk.") && m.roles.includes("remote"));
  expect(phone.map((m) => m.name).sort()).toEqual(["talk.phoneEnd", "talk.phoneOpen", "talk.phoneRead", "talk.phoneReady", "talk.phoneWrite"]);
  for (const m of phone) expect([m.userOnly, LIVES.get(m.name)?.paired]).toEqual([true, "talk with a session"]);
});

test("a paired phone can control only the simulator it watches", () => {
  const methods = [...MOSS_METHODS.values()].filter((m) => /simulator/i.test(m.name) && m.roles.includes("remote"));
  expect(methods.map((m) => m.name).sort()).toEqual(["session.simulatorFrames", "session.simulatorInput", "session.simulators", "session.stopSimulator", "session.watchSimulator"]);
  for (const m of methods) expect([m.userOnly, LIVES.get(m.name)?.paired]).toEqual([true, m.name === "session.simulatorInput" ? "control a watched iOS simulator" : "watch an iOS simulator"]);
});

test("a phone looks at a file of the library small as it opens one, and only reads", () => {
  const calls = ["library.preview", "library.read"].map((name) => MOSS_METHODS.get(name)!);
  for (const m of calls) expect([m.roles, m.userOnly, m.capability]).toEqual([["app", "remote"], true, "conversation.*"]);
  expect(calls.map((m) => LIVES.get(m.name)!.paired)).toEqual(["look at the library", "look at the library"]);
});
