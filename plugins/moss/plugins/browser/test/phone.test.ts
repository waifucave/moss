// The Browser tool on the person's phone: `open` takes `computer` (the phone's name), the tab it opens is its own like any
// other, the limits of a phone's browser are said once, an asleep phone is said plainly, and the words are the protocol's.
import { describe, expect, test } from "bun:test";
import { PHONE_BROWSER_ASLEEP as PROTOCOL_ASLEEP, PHONE_BROWSER_LIMITS as PROTOCOL_LIMITS } from "../../../../../packages/protocol/src/browser";
import { DESCRIPTION, INPUT_SCHEMA, parseArgs } from "../src/schema";
import { PHONE_BROWSER_ASLEEP, PHONE_BROWSER_LIMITS } from "../src/types";
import { HELD_PHONE_SENTENCE, HELD_SENTENCE } from "../src/errors";
import { ALPHA, apiError, harness, tabView } from "./fakes";

const PHONE = "Sam-s-iPhone";

describe("the Browser tool's tabs on the person's phone", () => {
  test("open takes the phone's name and passes it on; the tab is listed as the bot's own, on the phone", async () => {
    const h = await harness();
    const text = await h.text({ verb: "open", url: "example.com/docs", computer: PHONE });
    expect(text).toStartWith('Opened tab tab_1 "Opened" at https://example.com/docs.');
    expect(h.browser.calls.find((c) => c.name === "open")!.args[0]).toEqual({ owner: ALPHA, url: "https://example.com/docs", computer: PHONE });
    expect(await h.text({ verb: "tabs" })).toBe(['Your tabs:', 'tab_1: "Opened" at https://example.com/docs (your current tab, on the phone)'].join("\n"));
    // The tab is a tab like any other: the tool drives it.
    expect(await h.text({ verb: "navigate", url: "https://example.org/" })).toContain("Now on");
  });

  test("without a place the tab opens on this computer, as it always did", async () => {
    const h = await harness();
    expect(await h.text({ verb: "open" })).not.toContain("phone's own web view");
    expect(h.browser.calls.find((c) => c.name === "open")!.args[0]).toEqual({ owner: ALPHA, computer: "Studio" });
  });

  test("what a phone's browser can't do is said once to a session, not at every open", async () => {
    const h = await harness();
    expect(await h.text({ verb: "open", computer: PHONE })).toContain(PHONE_BROWSER_LIMITS);
    await h.call({ verb: "close", tab: "tab_1" });
    expect(await h.text({ verb: "open", computer: PHONE })).not.toContain(PHONE_BROWSER_LIMITS);
  });

  test("an asleep phone is said plainly: MOSS isn't open on it", async () => {
    const h = await harness();
    h.browser.failures.set("open", apiError("no_app", PHONE_BROWSER_ASLEEP));
    const r = await h.call({ verb: "open", computer: PHONE });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("The phone's browser is asleep: MOSS isn't open on the phone");
    // This computer's own app being down keeps its own sentence.
    h.browser.failures.set("open", apiError("no_app", "the MOSS app isn't running on this computer"));
    expect((await h.call({ verb: "open" })).content[0]!.text).toContain("The MOSS app isn't running on this computer");
  });

  test("the schema and the description name the place, and the words are the protocol's", () => {
    expect(INPUT_SCHEMA.properties.computer.type).toBe("string");
    expect(DESCRIPTION).toContain("phone");
    expect(DESCRIPTION.length).toBeLessThan(2500);
    expect(parseArgs({ verb: "open", computer: ` ${PHONE} ` }).computer).toBe(PHONE);
    expect(() => parseArgs({ verb: "open", computer: 3 })).toThrow(/must be text/);
    expect(PHONE_BROWSER_LIMITS).toBe(PROTOCOL_LIMITS);
    expect(PHONE_BROWSER_ASLEEP).toBe(PROTOCOL_ASLEEP);
  });

  test("another bot's tab on the phone is not this bot's", async () => {
    const h = await harness([tabView("t9", { kind: "bot", bot: "luna" }, { computer: PHONE })]);
    expect(await h.text({ verb: "tabs" })).toBe("You have no tabs open. Use open to start one.");
  });
});

describe("a tab on the phone: what the tool says when it is held or the phone sleeps", () => {
  test("a tab the person holds on the phone is theirs: the tool says it is on their phone, not in the browser view", async () => {
    const h = await harness([tabView("t1", ALPHA, { computer: PHONE, heldByUser: true })]);
    const r = await h.call({ verb: "navigate", tab: "t1", url: "https://example.org/" });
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

  test("the asleep sentence says the phone's tab is closed and sends the bot to something that works: a tab on this computer", async () => {
    const h = await harness();
    h.browser.failures.set("open", apiError("no_app", PHONE_BROWSER_ASLEEP));
    const text = (await h.call({ verb: "open", computer: PHONE })).content[0]!.text!;
    expect(text).toContain("the tab you had there is closed");
    expect(text).toContain("Open a new tab on this computer");
    h.browser.failures.delete("open");
    expect(await h.text({ verb: "open" })).toStartWith("Opened a blank tab");
  });

  test("a phone no longer paired says so in words the bot can act on", async () => {
    const h = await harness();
    h.browser.failures.set("open", apiError("no_computer", "that phone isn't paired with this computer any more"));
    expect((await h.call({ verb: "open", computer: PHONE })).content[0]!.text).toContain("isn't paired with this computer any more, so its tabs are closed");
  });
});
