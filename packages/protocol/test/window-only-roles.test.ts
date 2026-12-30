// A method that is `windowOnly` is the person's window's. The dispatch check judges `app` connections only, so a role listed beside
// `app` is let in by the role list alone: the paired phone for the engine's notices, private entry cards, Settings' private files and saved secrets, a bot's routines, and a connector's page. This pins the whole table, so a
// later `windowOnly` method (or event) cannot open to another role by accident.
import { describe, expect, test } from "bun:test";
import { MOSS_EVENTS, MOSS_METHODS, allowedEvents, allowedMethods } from "../src/moss";

describe("windowOnly methods and the roles beside app", () => {
  const SETTINGS = ["coding.get", "coding.list", "coding.set", "reads.deny", "reads.list", "reads.remove", "secret.remove", "secret.save", "secret.saved"];
  const ROUTINES = ["routine.create", "routine.edit", "routine.get", "routine.remove"];
  const PAGES = ["mcpApp.open", "mcpApp.request"];
  const CODE = ["agent.listOutside", "agent.adoptOutside", "session.closePrivate", "others.look", "others.take"];
  test("only the named window actions also list the paired phone", () => {
    const wider = [...MOSS_METHODS.values()].filter((m) => m.windowOnly === true && m.roles.some((r) => r !== "app"));
    expect(wider.map((m) => m.name).sort()).toEqual(["notices.dismiss", "notices.list", "notices.seen", "secret.pending", "secret.submit", "unlock.about", "unlock.enter", ...SETTINGS, ...ROUTINES, ...PAGES, ...CODE].sort());
    for (const m of wider) expect([...m.roles].sort()).toEqual(["app", "remote"]);
  });

  test("notice, private entry and routine calls and events stay off web, peer, cli and every plugin role", () => {
    for (const role of ["web", "peer", "cli", "layer", "plugin-host", "bridge"] as const) {
      for (const n of ["notices.list", "notices.seen", "notices.dismiss", "secret.pending", "secret.submit", "unlock.about", "unlock.enter", ...SETTINGS, ...ROUTINES, ...PAGES, ...CODE]) expect([role, n, allowedMethods(role).has(n)]).toEqual([role, n, false]);
      expect([role, allowedEvents(role).has("secret_prompts_changed")]).toEqual([role, false]);
      expect([role, allowedEvents(role).has("notice_changed")]).toEqual([role, false]);
    }
  });

  test("the engine's notice event is the one `notice` event, heard by the app and the paired phone alone", () => {
    const notices = [...MOSS_EVENTS.values()].filter((e) => e.type.startsWith("notice"));
    expect(notices.map((e) => e.type)).toEqual(["notice_changed"]);
    expect([...notices[0]!.roles].sort()).toEqual(["app", "remote"]);
  });
});
