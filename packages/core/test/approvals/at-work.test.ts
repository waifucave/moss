// Who uses an app or the screen here now (approvals/at-work.ts): when a row comes and goes, and what a Stop that can't be
// brought to its turn leaves.
import { describe, expect, test } from "bun:test";
import { AtWorkChangedEvent, type AtWork } from "@waifucave/moss-protocol";
import { AtWorkList, STOPPED_LINE, type Act } from "../../src/approvals/at-work";
import { partsOfPeerSession, peerSession } from "../../src/approvals/app-access-link";

const act = (over: Partial<Act> = {}): Act => ({ session: "s_alpha", id: "s_alpha", kind: "bots", name: "Alpha", action: "click", about: { id: "com.apple.Notes", name: "Notes" }, ...over });
const FAR = peerSession("dev1", "s_beta");
const there = (over: Partial<Act> = {}) => act({ session: FAR, id: "s_beta", name: "Beta", on: "Studio", ...over });
function world(betweenMs = 20) {
  const told: AtWork[][] = [];
  const work = new AtWorkList({ now: () => 7, changed: (list) => told.push(list), betweenMs });
  return { work, told, names: () => work.list().map((w) => `${w.name} ${w.looks ? "looks at" : "uses"} ${w.app ?? "the screen"}`) };
}

describe("who is at work", () => {
  test("an act shows one row with the name and the app, and the same act again tells nobody", () => {
    const w = world();
    w.work.acted(act());
    w.work.acted(act({ action: "type_text" }));
    expect(w.told).toEqual([[{ session: "s_alpha", kind: "bots", name: "Alpha", app: "Notes", looks: false, since: 7 }]]);
    expect(AtWorkChangedEvent.safeParse({ type: "computers_at_work_changed", ts: 1, list: w.told[0] }).success).toBe(true);
  });

  test("looking says so; once it has acted in the app, a look there is part of that; another app is new", () => {
    const w = world();
    w.work.acted(act({ action: "get_app_state" }));
    expect(w.names()).toEqual(["Alpha looks at Notes"]);
    w.work.acted(act());
    w.work.acted(act({ action: "get_screenshot" }));
    expect(w.names()).toEqual(["Alpha uses Notes"]);
    w.work.acted(act({ action: "get_app_state", about: { id: "com.apple.mail", name: "Mail" } }));
    expect(w.names()).toEqual(["Alpha looks at Mail"]);
  });

  test("the mouse and keyboard name the app in front, or the screen", () => {
    const w = world();
    w.work.acted(act({ action: "screen_click", about: { id: "foreground", name: "your mouse and keyboard", app: { name: "Mail" } } }));
    expect(w.names()).toEqual(["Alpha uses Mail"]);
    w.work.acted(act({ action: "get_screenshot", about: { id: "foreground", name: "your mouse and keyboard", app: null } }));
    expect(w.names()).toEqual(["Alpha looks at the screen"]);
  });

  test("two at once are two rows, and each ends with its own turn", () => {
    const w = world();
    w.work.acted(act());
    w.work.acted(act({ session: "s_code", id: "s_code", kind: "sessions", name: "Fix the list", about: { id: "x", name: "Xcode" } }));
    expect(w.names()).toEqual(["Alpha uses Notes", "Fix the list uses Xcode"]);
    w.work.ended("s_alpha");
    expect(w.names()).toEqual(["Fix the list uses Xcode"]);
    w.work.ended("s_code");
    expect(w.told.at(-1)).toEqual([]);
  });

  test("a row stays a moment after a call and goes by itself; an act meanwhile keeps it", async () => {
    const w = world(60);
    w.work.acted(act());
    w.work.callOver("s_alpha");
    w.work.acted(act());
    await Bun.sleep(120);
    expect(w.names()).toEqual(["Alpha uses Notes"]);
    w.work.callOver("s_alpha");
    expect(w.names()).toEqual(["Alpha uses Notes"]);
    await Bun.sleep(120);
    expect(w.names()).toEqual([]);
  });

  test("OpenSky's process gone, those it worked for are at work no longer; another process's end changes nothing", () => {
    const w = world();
    w.work.acted(act());
    w.work.acted(there());
    w.work.gone([]);
    expect(w.names()).toEqual(["Alpha uses Notes", "Beta uses Notes"]);
    w.work.gone(["s_alpha", "s_beta"]);
    expect([w.work.list(), w.told.at(-1)]).toEqual([[], []]);
  });

  test("a Stop goes to the environment the turn runs on, and the row goes with it", () => {
    const w = world();
    w.work.acted(act());
    w.work.acted(there());
    expect([w.work.where("s_beta"), w.work.where("s_alpha")]).toEqual(["Studio", undefined]);
    w.work.stopped("s_beta", true);
    expect(w.names()).toEqual(["Alpha uses Notes"]);
  });

  test("a Stop that couldn't be brought there: the row says so, and its next act is refused until the row goes", () => {
    const w = world();
    w.work.acted(there());
    expect(w.work.refusal(FAR)).toBeUndefined();
    w.work.stopped("s_beta", false);
    expect(w.work.list()[0]!.unreached).toBe(true);
    expect(w.work.refusal(FAR)).toBe(STOPPED_LINE);
    w.work.ended(FAR);
    expect(w.work.refusal(FAR)).toBeUndefined();
  });

  test("another environment's conversation is told apart from one here", () => {
    expect(partsOfPeerSession(FAR)).toEqual({ device: "dev1", session: "s_beta" });
    expect(partsOfPeerSession("s_beta")).toBeUndefined();
  });
});
