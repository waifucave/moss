// What a page of a connector is told of its place in the window, and when it may be shown larger (`src/main/ui/app-context.ts`).
import { describe, expect, test } from "bun:test";
import { contextChange, pageContext, saysLarger, withContext, type PagePlace } from "../src/main/ui/app-context";

const at: PagePlace = { dark: false, larger: false, can: true, width: 640, height: 300, maxHeight: 1200, locale: "en-GB", timeZone: "Europe/Zurich" };

describe("what a page is told of its place", () => {
  test("the page follows the part's resolved colours, including an override without a change of appearance", () => {
    const place = (ink: string) => pageContext({ ...at, tokens: { "color.text": ink, "color.surface": "#ffffff", "frame.inset.top": "45px" } });
    const styles = (ink: string) => ({ variables: { "--color-text-primary": ink, "--color-background-inverse": ink, "--color-background-primary": "#ffffff" } });
    expect(place("#222222")["styles"]).toEqual(styles("#222222"));
    expect(contextChange(place("#222222"), place("#333333"))).toEqual({ styles: styles("#333333") });
    expect(contextChange(place("#333333"), place("#333333"))).toBeUndefined();
  });
  test("the theme, its size, and the ways it can be shown", () => {
    expect(pageContext(at)).toEqual({ theme: "light", displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"], containerDimensions: { width: 640, maxHeight: 1200 }, locale: "en-GB", timeZone: "Europe/Zurich" });
    expect(pageContext({ ...at, dark: true, larger: true, width: 900, height: 700 })).toMatchObject({ theme: "dark", displayMode: "fullscreen", containerDimensions: { width: 900, height: 700 } });
  });
  test("the larger way only where the page says it has one and there is a place for it", () => {
    expect(pageContext({ ...at, can: false })["availableDisplayModes"]).toEqual(["inline"]);
    expect(pageContext({ ...at, larger: undefined })["availableDisplayModes"]).toEqual(["inline"]);
    // What the server says of its page counts; only where it says nothing, what the page says as it starts.
    const start = { appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } };
    expect([saysLarger(["fullscreen"]), saysLarger(["inline"], start), saysLarger(undefined, start), saysLarger(undefined, {}), saysLarger(undefined, 5)]).toEqual([true, false, true, false, false]);
  });
  test("later, only what changed", () => {
    const told = pageContext(at);
    expect(contextChange(told, pageContext(at))).toBeUndefined();
    expect(contextChange(told, pageContext({ ...at, dark: true }))).toEqual({ theme: "dark" });
    expect(contextChange(told, pageContext({ ...at, larger: true, width: 900, height: 700 }))).toEqual({ displayMode: "fullscreen", containerDimensions: { width: 900, height: 700 } });
  });
  test("goes with the engine's answer to its start, beside what the engine says", () => {
    const answer = { jsonrpc: "2.0", id: 1, result: { hostInfo: { name: "MOSS Code" }, hostContext: { viewState: { tab: 1 }, displayMode: "inline" } } };
    expect(withContext([answer], 1, { theme: "dark", displayMode: "fullscreen" })).toEqual([{ ...answer, result: { hostInfo: { name: "MOSS Code" }, hostContext: { viewState: { tab: 1 }, theme: "dark", displayMode: "fullscreen" } } }]);
    const refused = { jsonrpc: "2.0", id: 1, error: { code: -32000 } };
    expect(withContext([refused], 1, { theme: "dark" })).toEqual([refused]);
  });
});
