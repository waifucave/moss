// MOSS Code's setup guide, under happy-dom (no window): a sign-in row that came from another computer says so (lead L12's
// key sync): "Added on <Environment> · <time>", "Renews on <Environment>", and the off case: "Renew here instead" (the page's
// welcome.renewHere, which main sends as signins.renewHere) or the row's own sign-in action.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";

GlobalRegistrator.register();
const { showWelcome } = await import("../src/core/pages");
const { relativeTime, renewsKind } = await import("../src/core/key-origin-text");
const { pageCall, PAGE_CALLS } = await import("../src/main/core-pages");
afterAll(async () => { await GlobalRegistrator.unregister(); });

const t = (key: string, vars?: Record<string, unknown>) => (vars === undefined ? key : `${key} ${JSON.stringify(vars)}`);

async function draw(auth: unknown[]): Promise<{ host: HTMLElement; calls: { name: string; params: unknown }[] }> {
  const host = document.createElement("div");
  host.id = "moss-page";
  document.body.append(host);
  const calls: { name: string; params: unknown }[] = [];
  const call = async (name: string, params?: unknown): Promise<unknown> => {
    calls.push({ name, params });
    if (name === "welcome.providers") return { providers: [{ id: "moss/model-x", name: "X", auth }] };
    if (name === "welcome.setup") return { ready: false, missing: ["provider"], providers: [], dismissed: false };
    if (name === "welcome.signIn") return { state: "signed-out", opened: true };
    if (name === "welcome.renewHere") return { state: "renewed" };
    return {};
  };
  await showWelcome(host, t as never, call as never, () => {});
  await new Promise((r) => setTimeout(r, 20));
  return { host, calls };
}

describe("key origin on the setup guide's sign-in rows", () => {
  test("relative time and the renewal kinds", () => {
    const now = 1_800_000_000_000;
    expect(relativeTime(now - 5 * 60_000, now, "en")).toBe("5 minutes ago");
    expect(renewsKind(undefined)).toBeUndefined();
    expect(renewsKind({ computer: "Studio", self: true })).toBeUndefined();
    expect(renewsKind({ computer: "Studio", self: false })).toBe("other");
    expect(renewsKind({ computer: "Studio", self: false, waiting: "off" })).toBe("off");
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

  test("a row with nothing from elsewhere shows no origin line", async () => {
    const { host } = await draw([{ index: 0, method: "oauth-pkce", state: "signed-in" }]);
    expect(host.querySelector("[data-moss-key-from]")).toBeNull();
    expect(host.querySelector("[data-moss-key-renews]")).toBeNull();
    host.remove();
  });

  test("added on an environment, renews on another one", async () => {
    const { host } = await draw([{ index: 0, method: "oauth-pkce", state: "signed-in", from: { computer: "Studio", at: Date.now() - 5 * 60_000 }, renewsOn: { computer: "Studio", self: false } }]);
    expect(host.querySelector("[data-moss-key-from]")?.textContent).toStartWith('welcome.added-on {"computer":"Studio","when":');
    expect(host.querySelector("[data-moss-key-renews]")?.textContent).toBe('welcome.renews-on {"computer":"Studio"}');
    expect(host.querySelector("[data-moss-sign-in-here]")).toBeNull();
    host.remove();
  });

  test("the renewing environment is off: Renew here instead, or sign in here; the button asks for that sign-in by its record id", async () => {
    const off = { computer: "Studio", self: false, waiting: "off", id: "named:codex-oauth:default" };
    const { host, calls } = await draw([{ index: 0, method: "oauth-pkce", state: "signed-in", renewsOn: off }]);
    expect(host.querySelector("[data-moss-key-renews]")?.textContent).toBe('welcome.renews-off-here {"computer":"Studio"}welcome.renew-herewelcome.renew-orwelcome.sign-in-here-inlinewelcome.renew-end');
    (host.querySelector("[data-moss-renew-here]") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.name === "welcome.renewHere").map((c) => c.params)).toEqual([{ signIn: "named:codex-oauth:default" }]);
    expect(host.querySelector(".moss-page__status")?.textContent).toBe("welcome.renewed-here");
    // Sign in here is still the row's own sign-in call.
    (host.querySelector("[data-moss-sign-in-here]") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.name === "welcome.signIn").map((c) => c.params)).toEqual([{ id: "moss/model-x", index: 0 }]);
    host.remove();
  });

  test("main sends the page's welcome.renewHere as signins.renewHere, and only for a sign-in's record id", async () => {
    expect(PAGE_CALLS).toContain("welcome.renewHere");
    const seen: [string, unknown][] = [];
    const client = { request: async (m: string, p: unknown) => { seen.push([m, p]); return { state: "sign-in" }; } };
    const deps = { client: () => client, lang: () => "en" } as never;
    expect(await pageCall("welcome.renewHere", { signIn: "plugin:moss/model-x:X_TOKEN" }, deps)).toEqual({ state: "sign-in" });
    await expect(pageCall("welcome.renewHere", { signIn: "not a sign-in" }, deps)).rejects.toThrow();
    await expect(pageCall("welcome.renewHere", {}, deps)).rejects.toThrow();
    expect(seen).toEqual([["signins.renewHere", { id: "plugin:moss/model-x:X_TOKEN" }]]);
  });

  test("an engine that doesn't name the sign-in: the off line, and Sign in here makes the row's own sign-in call", async () => {
    const { host, calls } = await draw([{ index: 0, method: "oauth-pkce", state: "signed-in", renewsOn: { computer: "Studio", self: false, waiting: "off" } }]);
    expect(host.querySelector("[data-moss-key-renews]")?.textContent).toBe('welcome.renews-off {"computer":"Studio"}welcome.sign-in-here');
    (host.querySelector("[data-moss-sign-in-here]") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.name === "welcome.signIn").map((c) => c.params)).toEqual([{ id: "moss/model-x", index: 0 }]);
    host.remove();
  });
});

describe("a key's origin moves while the guide is open", () => {
  test("the guide reads its rows again on moss-keys-changed, and not while a key is typed", async () => {
    let auth: unknown[] = [{ index: 0, method: "api-key", state: "signed-in" }];
    const host = document.createElement("div");
    host.id = "moss-page";
    document.body.append(host);
    const call = async (name: string): Promise<unknown> => {
      if (name === "welcome.providers") return { providers: [{ id: "moss/model-x", name: "X", auth }] };
      if (name === "welcome.setup") return { ready: false, missing: ["provider"], providers: [], dismissed: false };
      return {};
    };
    await showWelcome(host, t as never, call as never, () => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(host.querySelector("[data-moss-key-from]")).toBeNull();
    auth = [{ index: 0, method: "api-key", state: "signed-in", from: { computer: "Studio", at: Date.now() - 60_000 } }];
    host.dispatchEvent(new Event("moss-keys-changed"));
    await new Promise((r) => setTimeout(r, 30));
    expect(host.querySelector("[data-moss-key-from]")?.textContent).toStartWith('welcome.added-on {"computer":"Studio"');
    host.remove();
  });
});
