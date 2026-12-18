// A method that is `windowOnly` is the person's window's. The dispatch check judges `app` connections only, so a role listed beside
// `app` is let in by the role list alone: the paired phone for the engine's notices, and nothing else. This pins the whole table, so a
// later `windowOnly` method (or event) cannot open to another role by accident.
import { describe, expect, test } from "bun:test";
import { MOSS_EVENTS, MOSS_METHODS, allowedEvents, allowedMethods } from "../src/moss";

describe("windowOnly methods and the roles beside app", () => {
  test("the only windowOnly methods that list a role besides app are notices.list, notices.seen and notices.dismiss, and that role is remote", () => {
    const wider = [...MOSS_METHODS.values()].filter((m) => m.windowOnly === true && m.roles.some((r) => r !== "app"));
    expect(wider.map((m) => m.name).sort()).toEqual(["notices.dismiss", "notices.list", "notices.seen"]);
    for (const m of wider) expect([...m.roles].sort()).toEqual(["app", "remote"]);
  });

  test("the notices' door and event stay off web, peer, cli and every plugin role", () => {
    for (const role of ["web", "peer", "cli", "layer", "plugin-host", "bridge"] as const) {
      for (const n of ["notices.list", "notices.seen", "notices.dismiss"]) expect([role, n, allowedMethods(role).has(n)]).toEqual([role, n, false]);
      expect([role, allowedEvents(role).has("notice_changed")]).toEqual([role, false]);
    }
  });

  test("the engine's notice event is the one `notice` event, heard by the app and the paired phone alone", () => {
    const notices = [...MOSS_EVENTS.values()].filter((e) => e.type.startsWith("notice"));
    expect(notices.map((e) => e.type)).toEqual(["notice_changed"]);
    expect([...notices[0]!.roles].sort()).toEqual(["app", "remote"]);
  });
});
