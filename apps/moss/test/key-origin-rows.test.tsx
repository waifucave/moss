// The words under a key or sign-in row that came from another computer (lead L12's key sync), under happy-dom (no window):
// "Added on <Environment> · <time>", "Renews on <Environment>", and the off case: "Renew here instead" (signins.renewHere) or the
// row's own sign-in.
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import japanese from "../src/window/locales/ja.json" with { type: "json" };
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { addedLine, relativeTime, renewedNote, renewsLine, todayLine } from "../src/shared/key-origin-text";
import ja from "../src/window/locales/ja.json" with { type: "json" };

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
  test("what is left of a free provider's day, and when it is new", () => {
    const at = new Date(2026, 11, 24, 20, 0).getTime(), resetsAt = new Date(2026, 11, 25, 1, 0).getTime();
    expect(todayLine({ window: "other@1440", usedPercent: 62.4, resetsAt }, at)).toBe("38% of today is left; new at 01:00.");
    expect(todayLine({ window: "other@1440", usedPercent: 100, resetsAt, note: "Today’s share is smaller because many people use MOSS Cloud." }, at)).toBe("Used up for today; new at 01:00. Today’s share is smaller because many people use MOSS Cloud.");
    expect(todayLine({ window: "weekly", usedPercent: 5 }, at)).toBeUndefined();
    expect(todayLine(undefined, at)).toBeUndefined();
  });
  test("in a Japanese window these lines are Japanese", () => {
    const at = new Date(2026, 11, 24, 20, 0).getTime(), resetsAt = new Date(2026, 11, 25, 1, 0).getTime();
    try {
      setWindowStrings({ ...EMPTY_STRINGS, lang: "ja", strings: ja.strings });
      const said = [
        todayLine({ window: "other@1440", usedPercent: 62.4, resetsAt, note: "Today’s share is smaller because many people use MOSS Cloud." }, at)!, todayLine({ window: "other@1440", usedPercent: 100 }, at)!,
        addedLine({ computer: "Studio", at: at - 5 * 60_000 }, at)!, renewsLine({ computer: "Studio", self: false })!.text, ...(["renewed", "sign-in", "failed"] as const).map(renewedNote),
      ];
      expect(said.slice(0, 4)).toEqual(["今日の残りは38%です。01:00に新しくなります。 MOSS Cloudの利用者が多いため、今日の割り当ては少なくなっています。", "今日の分は使い切りました。", "Studioで追加 · 5 分前", "Studioで更新"]);
      for (const line of said) expect(line.replaceAll("Studio", "").replaceAll("MOSS Cloud", "")).not.toMatch(/[A-Za-z]{2}/);
    } finally { setWindowStrings(EMPTY_STRINGS); }
  });
  test("a provider reached with the account: signed in to it, one press turns it on; else that press signs in too; a refusal is said in the engine's words", async () => {
    const asked: unknown[] = [];
    let answer: unknown = { state: "signed-in" };
    (window as unknown as { moss: unknown }).moss = { signIn: async (...a: unknown[]) => { asked.push(["on", ...a]); return answer; }, accountSignIn: async (by: string) => { asked.push(["account", by]); return { ok: true }; } };
    const row = { ...base, pluginId: "moss/model-moss-cloud", name: "MOSS Cloud", method: "core" as const, state: "signed-out", account: "ada@example.test" };
    const r = render(h(SignInRow, { row, onChanged: () => {} }));
    const use = r.container.querySelector<HTMLButtonElement>("[data-account-use]")!;
    expect(use.textContent).toBe("Use MOSS Cloud");
    await act(async () => { use.click(); });
    expect(asked).toEqual([["on", "moss/model-moss-cloud", 0]]);
    answer = { ok: false, why: "MOSS Cloud isn't open to this account yet." };
    await act(async () => { use.click(); });
    expect(r.container.querySelector('[role="status"]')?.textContent).toBe("MOSS Cloud isn't open to this account yet.");
    cleanup();
    asked.length = 0;
    answer = { state: "refreshing" };
    const { account: _signedOut, ...out } = row;
    const s = render(h(SignInRow, { row: out, onChanged: () => {} }));
    await act(async () => { s.container.querySelector<HTMLButtonElement>('[data-account-use="discord"]')!.click(); });
    expect(asked).toEqual([["on", "moss/model-moss-cloud", 0], ["account", "discord"]]);
    expect(s.container.querySelector('[role="status"]')?.textContent).toBe("Finish signing in in your browser.");
    cleanup();
    // In the setup guide the provider's name stands right above: off it is the buttons alone, on it is the account and the way off.
    expect(render(h(SignInRow, { row: out, underName: true, onChanged: () => {} })).container.textContent).toBe("Sign in with DiscordSign in with Google");
    cleanup();
    expect(render(h(SignInRow, { row: { ...row, state: "signed-in", account: "Ada" }, underName: true, onChanged: () => {} })).container.textContent).toBe("AdaTurn off");
    cleanup();
    delete (window as unknown as { moss?: unknown }).moss;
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

test("the lines under a key are said in the window's language", () => {
  const now = Date.UTC(2026, 11, 29, 12);
  try {
    setWindowStrings({ lang: "ja", strings: japanese.strings });
    expect(addedLine({ computer: "Studio", at: now - 2 * 86_400_000 }, now)).toBe("Studioで追加 · 2日前");
    expect(renewsLine({ computer: "Studio", self: false })?.text).toBe("更新はStudioで行われます");
    expect(todayLine({ window: "other@1440", usedPercent: 62.4 }, now)).toBe("本日分の残り：38%。");
  } finally { setWindowStrings({ lang: "en", strings: {} }); }
});
