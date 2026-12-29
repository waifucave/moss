// MOSS Code's setup guide, under happy-dom (no window): a sign-in in the browser that is only started, given up, or ended without one; a key half
// typed while the rows are drawn anew; a press the engine doesn't take.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { flushSync } from "react-dom";
import { afterAll, describe, expect, test } from "bun:test";
import { showWelcome, unmountCreator } from "../src/core/pages";
import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS_EN } from "../src/main/ui/core-strings";
import ja from "../src/main/ui/locales/ja.json";

GlobalRegistrator.register();
// React ends its own work after an unmount in a later turn: the page is there until then.
afterAll(async () => { await new Promise((r) => setTimeout(r, 50)); await GlobalRegistrator.unregister(); });

const english = (key: string, vars?: Record<string, string | number>) => translate({ lang: "en", strings: CORE_STRINGS_EN }, `moss.core.${key}`, vars);
const japanese = (key: string, vars?: Record<string, string | number>) => translate({ lang: "ja", strings: ja.strings as never }, `moss.core.${key}`, vars);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

type Auth = { index: number; method: string; state: string };
interface World { chat: Auth["state"]; refuse?: string; none?: boolean; lose?: boolean; calls: { name: string; p: unknown }[] }
async function open(w: World, t = english, waits = [10, 10]): Promise<{ host: HTMLElement; closed: () => boolean; one: <T extends HTMLElement>(s: string) => T | null }> {
  const host = document.createElement("div");
  document.body.append(host);
  let closed = false;
  await showWelcome(host, t as never, (async (name: string, p: unknown) => {
    w.calls.push({ name, p });
    if (name === w.refuse) throw new Error("the engine is away");
    if (name === "welcome.setup") return { ready: false, missing: ["provider"], providers: w.chat === "signed-in" ? ["chat"] : [], dismissed: false };
    if (name === "welcome.providers") {
      if (w.lose === true) return { lost: true, error: "no answer" };
      return { providers: w.none === true ? [] : [
        { id: "moss/model-chat", name: "Chat", providers: ["chat"], auth: [{ index: 0, method: "oauth-pkce", state: w.chat }] },
        { id: "moss/model-keyed", name: "Keyed", providers: ["keyed"], terms: { text: "Be kind." }, auth: [{ index: 0, method: "api-key", state: "signed-out" }] },
      ] };
    }
    if (name === "welcome.signIn") { w.chat = "refreshing"; return { state: "refreshing", opened: true }; }
    return {};
  }) as never, () => { closed = true; }, waits);
  return { host, closed: () => closed, one: (s) => host.querySelector(s) };
}
const openRow = (host: HTMLElement, id: string) => flushSync(() => host.querySelector<HTMLButtonElement>(`[data-moss-open="${id}"]`)!.click());

describe("a sign-in in the browser", () => {
  test("only started, it adds no provider: Next stays shut, the row says where it goes on, and Sign in opens the page again", async () => {
    const w: World = { chat: "signed-out", calls: [] };
    const g = await open(w);
    openRow(g.host, "moss/model-chat");
    g.one<HTMLButtonElement>("[data-moss-signin]")!.click();
    await tick();
    const row = () => g.one("[data-moss-provider='moss/model-chat']")!;
    expect(row().textContent).not.toContain("Added");
    expect(row().textContent).not.toContain("Signed in");
    expect(row().querySelector("[data-moss-signin-state]")?.textContent).toBe("Finish signing in in your browser.");
    expect(g.one<HTMLButtonElement>("[data-moss-welcome=next]")!.disabled).toBe(true);
    // The person closed that page.
    g.one<HTMLButtonElement>("[data-moss-signin]")!.click();
    await tick();
    expect(w.calls.filter((c) => c.name === "welcome.signIn")).toHaveLength(2);
    // Finished in the browser: the engine says so, and the way on opens.
    w.chat = "signed-in";
    g.host.dispatchEvent(new Event("moss-keys-changed"));
    await tick();
    expect(row().textContent).toContain("Added");
    expect(row().querySelector("[data-moss-signin-state]")).toBeNull();
    expect(g.one<HTMLButtonElement>("[data-moss-welcome=next]")!.disabled).toBe(false);
    unmountCreator(g.host);
    g.host.remove();
  });

  test("one that ends while a key is half typed for another provider is noticed: the row says Added, Next opens, and the half typed key stays with its caret", async () => {
    const w: World = { chat: "signed-out", calls: [] };
    const g = await open(w);
    openRow(g.host, "moss/model-keyed");
    g.one<HTMLInputElement>("[data-moss-terms]")!.click();
    const field = () => g.one<HTMLInputElement>("[data-moss-key]")!;
    field().value = "half";
    openRow(g.host, "moss/model-chat");
    g.one<HTMLButtonElement>("[data-moss-signin]")!.click();
    await tick();
    field().focus();
    field().setSelectionRange(2, 2);
    w.chat = "signed-in";
    g.host.dispatchEvent(new Event("moss-keys-changed"));
    await tick();
    expect(g.one("[data-moss-provider='moss/model-chat']")!.textContent).toContain("Added");
    expect(g.one("[data-moss-signin-state]")).toBeNull();
    expect(g.one<HTMLButtonElement>("[data-moss-welcome=next]")!.disabled).toBe(false);
    expect([field().value, field().selectionStart, document.activeElement === field()]).toEqual(["half", 2, true]);
    unmountCreator(g.host);
    g.host.remove();
  });

  test("one that ended without a sign-in says so and can be tried again", async () => {
    const w: World = { chat: "failed", calls: [] };
    const g = await open(w);
    openRow(g.host, "moss/model-chat");
    expect(g.one("[data-moss-signin-state]")?.textContent).toBe("The sign-in wasn't finished. Try again.");
    expect(g.one<HTMLButtonElement>("[data-moss-signin]")!.disabled).toBe(false);
    unmountCreator(g.host);
    g.host.remove();
  });
});

test("in a Japanese window the row of an added provider says it in Japanese", async () => {
  const g = await open({ chat: "signed-in", calls: [] }, japanese);
  expect(g.one("[data-moss-provider='moss/model-chat'] .moss-page__ok")?.textContent).toBe("追加済み");
  unmountCreator(g.host);
  g.host.remove();
});

test("a key half typed, its accepted terms and the place of the keyboard stay when another provider is opened or the rows can't be read again", async () => {
  const w: World = { chat: "signed-out", calls: [] };
  const g = await open(w, english, [5]);
  openRow(g.host, "moss/model-keyed");
  g.one<HTMLInputElement>("[data-moss-terms]")!.click();
  const field = () => g.one<HTMLInputElement>("[data-moss-key]")!;
  field().value = "half";
  field().focus();
  openRow(g.host, "moss/model-chat");
  expect(field().value).toBe("half");
  expect(field().disabled).toBe(false);
  expect(document.activeElement).toBe(field());
  // The engine is away for longer than the tries take.
  field().value = "";
  w.lose = true;
  g.host.dispatchEvent(new Event("moss-keys-changed"));
  field().value = "half again";
  await tick(60);
  expect(field().value).toBe("half again");
  expect(g.one(".moss-page__status")?.textContent).toContain("That didn't work");
  unmountCreator(g.host);
  g.host.remove();
});

test("Skip that the engine doesn't take says so and the guide stays; pressed again once it is back, it closes", async () => {
  const w: World = { chat: "signed-out", refuse: "welcome.skip", calls: [] };
  const g = await open(w);
  g.one<HTMLButtonElement>("[data-moss-welcome=skip]")!.click();
  await tick();
  expect(g.closed()).toBe(false);
  expect(g.one(".moss-page__status")?.textContent).toBe("That didn't work. Try again.");
  w.refuse = undefined;
  g.one<HTMLButtonElement>("[data-moss-welcome=skip]")!.click();
  await tick();
  expect(g.closed()).toBe(true);
  g.host.remove();
});

test("a list that came empty while the engine opens its plugins is asked for again, and one that couldn't be read has a way to ask again", async () => {
  const w: World = { chat: "signed-out", none: true, calls: [] };
  const g = await open(w);
  expect(g.host.textContent).toContain("No model provider is installed");
  w.none = false;
  await tick(60);
  expect(g.host.querySelectorAll("[data-moss-provider]")).toHaveLength(2);
  unmountCreator(g.host);
  g.host.remove();
  const lost: World = { chat: "signed-out", lose: true, calls: [] };
  const h = await open(lost, english, [5]);
  await tick(40);
  lost.lose = false;
  h.one<HTMLButtonElement>("[data-moss-welcome=read-again]")!.click();
  await tick();
  expect(h.host.querySelectorAll("[data-moss-provider]")).toHaveLength(2);
  unmountCreator(h.host);
  h.host.remove();
});
