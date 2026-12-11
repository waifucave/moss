// MOSS Code's setup guide, under happy-dom (no window): a sign-in row that came from another computer says so (lead L12's
// key sync): "Added on <Computer> · <time>", "Renews on <Computer>", and the off case with the row's own sign-in action.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";

GlobalRegistrator.register();
const { showWelcome } = await import("../src/core/pages");
const { relativeTime, renewsKind } = await import("../src/core/key-origin-text");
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

  test("a row with nothing from elsewhere shows no origin line", async () => {
    const { host } = await draw([{ index: 0, method: "oauth-pkce", state: "signed-in" }]);
    expect(host.querySelector("[data-moss-key-from]")).toBeNull();
    expect(host.querySelector("[data-moss-key-renews]")).toBeNull();
    host.remove();
  });

  test("added on a computer, renews on another one", async () => {
    const { host } = await draw([{ index: 0, method: "oauth-pkce", state: "signed-in", from: { computer: "Studio", at: Date.now() - 5 * 60_000 }, renewsOn: { computer: "Studio", self: false } }]);
    expect(host.querySelector("[data-moss-key-from]")?.textContent).toStartWith('welcome.added-on {"computer":"Studio","when":');
    expect(host.querySelector("[data-moss-key-renews]")?.textContent).toBe('welcome.renews-on {"computer":"Studio"}');
    expect(host.querySelector("[data-moss-sign-in-here]")).toBeNull();
    host.remove();
  });

  test("the renewing computer is off: the line names it, and Sign in here makes the row's own sign-in call", async () => {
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
