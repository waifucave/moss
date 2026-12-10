// The Browser tool on the person's phone: `open` takes `computer` (the phone's name), the tab it opens is its own like any
// other, the limits of a phone's browser are said once, an asleep phone is said plainly, and the words are the protocol's.
import { describe, expect, test } from "bun:test";
import { PHONE_BROWSER_ASLEEP as PROTOCOL_ASLEEP, PHONE_BROWSER_LIMITS as PROTOCOL_LIMITS } from "../../../../../packages/protocol/src/browser";
import { DESCRIPTION, INPUT_SCHEMA, parseArgs } from "../src/schema";
import { PHONE_BROWSER_ASLEEP, PHONE_BROWSER_LIMITS } from "../src/types";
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
