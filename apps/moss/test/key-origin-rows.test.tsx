// The words under a key or sign-in row that came from another computer (lead L12's key sync), under happy-dom (no window):
// "Added on <Computer> · <time>", "Renews on <Computer>", and the off case with the row's own "Sign in here".
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { addedLine, relativeTime, renewsLine } from "../src/shared/key-origin-text";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { render, cleanup } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SignInRow } = await import("../src/window/settings/SettingsPage");

const base = { pluginId: "moss/model-x", name: "X", index: 0, method: "oauth-pkce" as const, state: "signed-in" };

describe("key origin text", () => {
  test("relative time reads in plain words", () => {
    const now = 1_800_000_000_000;
    expect(relativeTime(now - 10_000, now)).toBe("just now");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 minutes ago");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 hours ago");
    expect(addedLine({ computer: "Studio", at: now - 2 * 86_400_000 }, now)).toBe("Added on Studio · 2 days ago");
    expect(addedLine(undefined, now)).toBeUndefined();
    expect(renewsLine({ computer: "Studio", self: true })).toBeUndefined();
  });
  test("a row with nothing from elsewhere shows no origin line", () => {
    const r = render(h(SignInRow, { row: base, onChanged: () => {} }));
    expect(r.container.querySelector("[data-key-from]")).toBeNull();
    expect(r.container.querySelector("[data-key-renews]")).toBeNull();
    cleanup();
  });
  test("added on a computer, renews on another one", () => {
    const row = { ...base, from: { computer: "Studio", at: Date.now() - 5 * 60_000 }, renewsOn: { computer: "Studio", self: false } };
    const r = render(h(SignInRow, { row, onChanged: () => {} }));
    expect(r.container.querySelector("[data-key-from]")?.textContent).toBe("Added on Studio · 5 minutes ago");
    expect(r.container.querySelector("[data-key-renews]")?.textContent).toBe("Renews on Studio");
    expect(r.container.querySelector("[data-key-sign-in-here]")).toBeNull();
    cleanup();
  });
  test("the renewing computer is off: the line names it and offers Sign in here", () => {
    const row = { ...base, renewsOn: { computer: "Studio", self: false, waiting: "off" as const } };
    const r = render(h(SignInRow, { row, onChanged: () => {} }));
    expect(r.container.querySelector("[data-key-renews]")?.textContent).toBe("Renews on Studio, which is off: turn it on, or Sign in here");
    expect(r.container.querySelector("[data-key-sign-in-here]")?.textContent).toBe("Sign in here");
    cleanup();
  });
});
