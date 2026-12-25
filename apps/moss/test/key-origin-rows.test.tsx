// The words under a key or sign-in row that came from another computer (lead L12's key sync), under happy-dom (no window):
// "Added on <Environment> · <time>", "Renews on <Environment>", and the off case: "Renew here instead" (signins.renewHere) or the
// row's own sign-in.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { addedLine, relativeTime, renewsLine } from "../src/shared/key-origin-text";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { render, cleanup, act } = await import("@testing-library/react");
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
  test("after a month the date is the day of the one who looks", () => {
    const was = process.env.TZ, at = Date.UTC(2026, 9, 27, 23, 30);
    try {
      for (const [zone, day] of [["Europe/Berlin", "2026-10-28"], ["America/Los_Angeles", "2026-10-27"]] as const) {
        process.env.TZ = zone;
        expect(relativeTime(at, at + 40 * 86_400_000)).toBe(day);
      }
    } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
  });

  test("a row with nothing from elsewhere shows no origin line", () => {
    const r = render(h(SignInRow, { row: base, onChanged: () => {} }));
    expect(r.container.querySelector("[data-key-from]")).toBeNull();
    expect(r.container.querySelector("[data-key-renews]")).toBeNull();
    cleanup();
  });
  test("added on an environment, renews on another one", () => {
    const row = { ...base, from: { computer: "Studio", at: Date.now() - 5 * 60_000 }, renewsOn: { computer: "Studio", self: false } };
    const r = render(h(SignInRow, { row, onChanged: () => {} }));
    expect(r.container.querySelector("[data-key-from]")?.textContent).toBe("Added on Studio · 5 minutes ago");
    expect(r.container.querySelector("[data-key-renews]")?.textContent).toBe("Renews on Studio");
    expect(r.container.querySelector("[data-key-sign-in-here]")).toBeNull();
    cleanup();
  });
  test("the renewing environment is off: the line names it and offers Renew here instead, or sign in here", async () => {
    const row = { ...base, renewsOn: { computer: "Studio", self: false, waiting: "off" as const, id: "plugin:moss/model-x:X_TOKEN" } };
    const asked: string[] = [];
    let changed = 0;
    (window as unknown as { moss: unknown }).moss = { renewHere: async (id: string) => { asked.push(id); return { state: "renewed" as const }; } };
    const r = render(h(SignInRow, { row, onChanged: () => { changed++; } }));
    expect(r.container.querySelector("[data-key-renews]")?.textContent).toBe("Renews on Studio, which is off. Renew here instead, or sign in here.");
    expect(r.container.querySelector("[data-key-sign-in-here]")?.textContent).toBe("sign in here");
    const button = r.container.querySelector<HTMLButtonElement>("[data-key-renew-here]")!;
    expect(button.textContent).toBe("Renew here instead");
    await act(async () => { button.click(); });
    expect(asked).toEqual(["plugin:moss/model-x:X_TOKEN"]);
    expect(changed).toBe(1);
    expect(r.container.querySelector('[role="status"]')?.textContent).toBe("Renewed. This environment renews it from now on.");
    cleanup();
    delete (window as unknown as { moss?: unknown }).moss;
  });
  test("a dead token after the click: the row says to sign in here", async () => {
    const row = { ...base, renewsOn: { computer: "Studio", self: false, waiting: "off" as const, id: "named:codex-oauth:default" } };
    (window as unknown as { moss: unknown }).moss = { renewHere: async () => ({ state: "sign-in" as const }) };
    const r = render(h(SignInRow, { row, onChanged: () => {} }));
    await act(async () => { r.container.querySelector<HTMLButtonElement>("[data-key-renew-here]")!.click(); });
    expect(r.container.querySelector('[role="status"]')?.textContent).toBe("That sign-in has ended. Sign in here to go on.");
    cleanup();
    delete (window as unknown as { moss?: unknown }).moss;
  });
  test("an engine that doesn't name the sign-in: the off line offers Sign in here alone", () => {
    const row = { ...base, renewsOn: { computer: "Studio", self: false, waiting: "off" as const } };
    const r = render(h(SignInRow, { row, onChanged: () => {} }));
    expect(r.container.querySelector("[data-key-renews]")?.textContent).toBe("Renews on Studio, which is off: turn it on, or Sign in here");
    expect(r.container.querySelector("[data-key-renew-here]")).toBeNull();
    expect(r.container.querySelector("[data-key-sign-in-here]")?.textContent).toBe("Sign in here");
    cleanup();
  });
});
