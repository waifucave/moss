// The Browser tool on the person's phone: `open` names no place, the tab opens where the session is attached (the phone, once
// attached to it), stays there, and is its own like any other; the limits of a phone's browser are said once, an asleep phone is said plainly, and the words are the protocol's.
import { describe, expect, test } from "bun:test";
import { PHONE_BROWSER_ASLEEP as PROTOCOL_ASLEEP, PHONE_BROWSER_LIMITS as PROTOCOL_LIMITS } from "../../../../../packages/protocol/src/browser";
import { DESCRIPTION, INPUT_SCHEMA, NO_PLACE_FIELD, parseArgs } from "../src/schema";
import { PHONE_BROWSER_ASLEEP, PHONE_BROWSER_LIMITS } from "../src/types";
import { HELD_PHONE_SENTENCE, HELD_SENTENCE } from "../src/errors";
import type { Caller } from "../src/types";
import { ALPHA, alphaCaller, apiError, harness, tabView } from "./fakes";

const PHONE = "Sam-s-iPhone";

/** The bot's session as the core says it with each call while it is attached to the phone: where it is, and the phones' names. */
const onPhone = { ...alphaCaller, attached: PHONE, phones: [PHONE] } as unknown as Caller;
/** The same session attached back to this computer: no place, the phones still named. */
const here = { ...alphaCaller, phones: [PHONE] } as unknown as Caller;

describe("the Browser tool's tabs follow the session's attach", () => {
  test("attached to the phone, open names no place and the tab opens there; the tab is listed as the bot's own, on the phone", async () => {
    const h = await harness();
    h.browser.place = PHONE;
    const text = await h.text({ verb: "open", url: "example.com/docs" }, onPhone);
    expect(text).toStartWith(`Opened tab tab_1 "Opened" at https://example.com/docs on ${PHONE}.`);
    expect(h.browser.calls.find((c) => c.name === "open")!.args[0]).toEqual({ owner: ALPHA, url: "https://example.com/docs" });
    const tabs = await h.text({ verb: "tabs" }, onPhone);
    expect(tabs).toContain("tab_1:");
    expect(tabs).toContain("(your current tab)");
    expect(tabs).not.toContain("on the phone");
    expect(await h.text({ verb: "navigate", url: "https://example.org/" }, onPhone)).toContain("Now on");
  });

  test("a tab stays where it was opened: attached back here, a call on the phone's tab goes there and the answer names the phone; a new tab opens here", async () => {
    const h = await harness();
    h.browser.place = PHONE;
    await h.call({ verb: "open", url: "https://example.com/" }, onPhone);
    h.browser.place = undefined;
    const nav = await h.text({ verb: "navigate", tab: "tab_1", url: "https://example.org/" }, here);
    expect(nav).toContain("Now on");
    expect(nav).toContain(`(Tab tab_1 is on ${PHONE}, not where you are attached: calls on it still go there.)`);
    expect(h.browser.calls.filter((c) => c.name === "navigate").at(-1)!.args[0]).toBe("tab_1");
    expect(await h.text({ verb: "tabs" }, here)).toContain(`(your current tab, on the phone ${PHONE})`);
    const opened = await h.text({ verb: "open" }, here);
    const id = /^Opened a blank tab, (tab_\d+)\./.exec(opened)?.[1];
    expect(id).toBeDefined();
    expect(opened).not.toContain(PHONE);
    expect(h.browser.tabsList.find((t) => t.id === id)!.computer).toBe("Studio");
  });

  test("an old call that still names a place is refused in one line, and nothing opens", async () => {
    const h = await harness();
    const r = await h.call({ verb: "open", url: "https://example.com/", computer: PHONE });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe(NO_PLACE_FIELD);
    expect(NO_PLACE_FIELD).not.toContain("\n");
    expect(NO_PLACE_FIELD).toContain("attach_environment");
    expect(h.browser.calls.filter((c) => c.name === "open")).toEqual([]);
  });

  test("what a phone's browser can't do is said once to a session, not at every open", async () => {
    const h = await harness();
    h.browser.place = PHONE;
    expect(await h.text({ verb: "open" }, onPhone)).toContain(PHONE_BROWSER_LIMITS);
    await h.call({ verb: "close", tab: "tab_1" }, onPhone);
    expect(await h.text({ verb: "open" }, onPhone)).not.toContain(PHONE_BROWSER_LIMITS);
    // A tab on this computer never says it.
    const g = await harness();
    expect(await g.text({ verb: "open" }, here)).not.toContain(PHONE_BROWSER_LIMITS);
  });

  test("an asleep phone is said plainly: MOSS isn't open on it", async () => {
    const h = await harness();
    h.browser.failures.set("open", apiError("no_app", PHONE_BROWSER_ASLEEP));
    const r = await h.call({ verb: "open" }, onPhone);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("The phone's browser is asleep: MOSS isn't open on the phone");
    // This computer's own app being down keeps its own sentence.
    h.browser.failures.set("open", apiError("no_app", "the MOSS app isn't running on this environment"));
    expect((await h.call({ verb: "open" })).content[0]!.text).toContain("The MOSS app isn't running on this environment");
  });

  test("the schema has no place field, the description says tabs follow the attach, and the words are the protocol's", () => {
    expect("computer" in INPUT_SCHEMA.properties).toBe(false);
    expect(DESCRIPTION).toContain("attached to");
    expect(DESCRIPTION).toContain("phone");
    expect(DESCRIPTION.length).toBeLessThan(2500);
    expect(() => parseArgs({ verb: "open", computer: PHONE })).toThrow(NO_PLACE_FIELD);
    expect(PHONE_BROWSER_LIMITS).toBe(PROTOCOL_LIMITS);
    expect(PHONE_BROWSER_ASLEEP).toBe(PROTOCOL_ASLEEP);
  });

  test("another bot's tab on the phone is not this bot's", async () => {
    const h = await harness([tabView("t9", { kind: "bot", bot: "luna" }, { computer: PHONE })]);
    expect(await h.text({ verb: "tabs" }, onPhone)).toBe("You have no tabs open. Use open to start one.");
  });
});

describe("a tab on the phone: what the tool says when it is held or the phone sleeps", () => {
  test("a tab the person holds on the phone is theirs: the tool says it is on their phone, not in the browser view", async () => {
    const h = await harness([tabView("t1", ALPHA, { computer: PHONE, heldByUser: true })]);
    const r = await h.call({ verb: "navigate", tab: "t1", url: "https://example.org/" }, here);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe(HELD_PHONE_SENTENCE);
    expect(HELD_PHONE_SENTENCE).toContain("on their phone");
    expect(HELD_PHONE_SENTENCE).not.toContain("browser view");
    // The core's own refusal for a phone tab (the person took it just now) is worded the same; for a tab here it keeps the old words.
    const g = await harness([tabView("t2", ALPHA, { computer: PHONE })]);
    g.browser.failures.set("navigate", apiError("held", "the person is using this tab on their phone; try again once they let go of it"));
    expect((await g.call({ verb: "navigate", tab: "t2", url: "https://example.org/" })).content[0]!.text).toBe(HELD_PHONE_SENTENCE);
    g.browser.failures.set("navigate", apiError("held", "the person is using this tab in the browser view; try again once they let go of it"));
    expect((await g.call({ verb: "navigate", tab: "t2", url: "https://example.org/" })).content[0]!.text).toBe(HELD_SENTENCE);
  });

  test("the asleep sentence says the phone's tab is closed and sends the bot to something that works: attach to an environment and open a tab there", async () => {
    const h = await harness();
    h.browser.failures.set("open", apiError("no_app", PHONE_BROWSER_ASLEEP));
    const text = (await h.call({ verb: "open" }, onPhone)).content[0]!.text!;
    expect(text).toContain("the tab you had there is closed");
    expect(text).toContain("Attach to an environment with attach_environment and open a new tab there");
    h.browser.failures.delete("open");
    expect(await h.text({ verb: "open" })).toStartWith("Opened a blank tab");
  });

  test("a phone no longer paired says so in words the bot can act on", async () => {
    const h = await harness();
    h.browser.failures.set("open", apiError("no_computer", "that phone isn't paired with this environment any more"));
    expect((await h.call({ verb: "open" }, onPhone)).content[0]!.text).toContain("isn't paired with this environment any more, so its tabs are closed");
  });
});
