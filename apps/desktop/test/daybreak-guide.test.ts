import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { flushSync } from "react-dom";
import { afterAll, expect, test } from "bun:test";
import { showWelcome, unmountCreator } from "../src/core/pages";

import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS_EN } from "../src/main/ui/core-strings";

const english = (key: string, vars?: Record<string, string | number>) => translate({ lang: "en", strings: CORE_STRINGS_EN }, `moss.core.${key}`, vars);

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

test("Skip from the source chooser asks for no sign-in, pairing or approval", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const calls: string[] = [];
  let closed = false;
  await showWelcome(host, english, async (name) => {
    calls.push(name);
    if (name === "welcome.setup") return { ready: false, dismissed: false, providers: [], missing: ["provider","model"] };
    if (name === "welcome.providers") return { providers: ["other", "opencode-go", "anthropic", "codex-oauth"].map(id => ({
      id: "moss/model-" + id, name: id, auth: [{ index: 0, method: id === "codex-oauth" ? "oauth-pkce" : "api-key", state: "signed-out" }],
    })) };
    return undefined;
  }, () => { closed = true; }, undefined, true);
  host.querySelector<HTMLButtonElement>("[data-moss-welcome=begin]")!.click();
  await new Promise(resolve => setTimeout(resolve, 25));
  expect([...host.querySelectorAll("[data-moss-provider]")].map(x => x.getAttribute("data-moss-provider")))
    .toEqual(["moss/model-codex-oauth", "moss/model-anthropic", "moss/model-opencode-go"]);
  expect(host.querySelector("input[type=search]")).toBeNull();
  flushSync(() => host.querySelector<HTMLButtonElement>("[data-more-providers]")!.click());
  expect(host.querySelectorAll("[data-moss-provider]")).toHaveLength(4);
  expect(host.querySelector("input[type=search]")).not.toBeNull();
  host.querySelector<HTMLButtonElement>("[data-moss-welcome=skip]")!.click();
  await Promise.resolve();
  expect(closed).toBe(true);
  expect(calls.filter(c => !["welcome.setup", "welcome.sandbox", "welcome.step", "welcome.providers"].includes(c))).toEqual(["welcome.skip"]);
  host.remove();
});

test("a second app checks a stale sign-in again before it continues", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  let reads = 0;
  await showWelcome(host, english, async (name) => {
    if (name === "welcome.setup") return ++reads === 1 ?
      { ready: true, shared: true, providers: ["studio"], default: { model: "studio/text" } } :
      { ready: false, providers: [], signedOut: "studio/text", signedOutAs: { model: "Text", provider: "Studio" } };
    if (name === "welcome.level") return { level: "ask" };
    if (name === "welcome.models") return { models: [] };
    if (name === "welcome.providers") return { providers: [] };
    return undefined;
  }, () => {}, undefined, true);
  expect(host.querySelector("[data-moss-welcome-step=providers]")).not.toBeNull();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(host.textContent).toContain("Repair sign-in");
  expect(host.querySelector("[data-moss-welcome-step=done]")).toBeNull();
  host.remove();
});

test("the model picker changes effort inline and Use this saves the live shard before the first project", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const model = "studio/text";
  const writes: unknown[] = [];
  let started: unknown;
  const wait = () => new Promise(resolve => setTimeout(resolve, 55));
  await showWelcome(host, english, async (name, args) => {
    if (name === "welcome.setup") return { ready: true, providers: ["studio"], default: { model, effort: "medium" } };
    if (name === "welcome.providers") return { providers: [{ id: "studio", name: "Studio", providers: ["studio"], auth: [] }] };
    if (name === "welcome.models") return { models: [{ id: model, name: "Text", provider: "studio", providerName: "Studio", efforts: ["medium","high"] }] };
    if (name === "welcome.level") return { level: "ask" };
    if (name === "welcome.shard" && !args) return JSON.stringify({ seed: "Garden", shape: "tile" });
    if (name === "welcome.shard") writes.push(JSON.parse((args as { value: string }).value));
    if (name === "welcome.done") started = args;
    return undefined;
  }, () => {}, undefined, true);
  const click = async (target: string) => { flushSync(() => host.querySelector<HTMLButtonElement>(target)!.click()); await wait(); };
  await click("[data-moss-welcome=next]");
  const picker = host.querySelector<HTMLButtonElement>("[data-moss-model-picker]")!;
  expect(picker.dataset.mossDefault).toBe(model);
  expect(host.querySelector("select")).toBeNull();
  expect(host.querySelector("[data-guide-effort]")).toBeNull();
  await click("[data-advanced]");
  expect(host.querySelector("[data-guide-effort=medium]")?.getAttribute("aria-pressed")).toBe("true");
  await click("[data-guide-effort=high]");
  await click("[data-moss-welcome=next]");
  expect(host.querySelector("[data-moss-welcome=level]")).toBeNull();
  expect(host.querySelector("[data-moss-done-model]")).toBeNull();
  expect(host.querySelector("[aria-label='Shard creator']"), host.textContent ?? "").not.toBeNull();
  const picture = host.querySelector<HTMLImageElement>(".day-hero img")!;
  const before = picture.src;
  await click("[aria-label=Egg]");
  expect(picture.src).not.toBe(before);
  await click("[aria-label='5']");
  await click("[aria-label=Rose]");
  expect(writes).toEqual([]);
  await click("[data-moss-welcome=start]");
  expect(writes).toEqual([{ seed: "Garden", shape: "egg", pieces: 5, seam: "#E76F81" }]);
  expect(started).toEqual({ model, effort: "high" });
  unmountCreator(host);
  await wait();
  host.remove();
});

test("provider terms gate the inline sign-in and setup never changes the approval level", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const writes: unknown[] = [];
  let connected = false;
  const call = async (name: string, args?: unknown) => {
    if (name === "welcome.setup") return { ready: connected, providers: connected ? ["studio"] : [], dismissed: true, default: { model: "studio/text" } };
    if (name === "welcome.providers") return { providers: [{ id: "studio", name: "Studio", terms: { text: "Provider terms" }, auth: [{ index: 0, method: "oauth-pkce", state: connected ? "signed-in" : "signed-out" }] }] };
    if (name === "welcome.signIn") { writes.push(args); connected = true; return { opened: false }; }
    if (name === "welcome.models") return { models: [{ id: "studio/text", name: "Text", provider: "studio", providerName: "Studio" }] };
    if (name === "welcome.level") { if (args) writes.push(args); return { level: "ask-risky" }; }
    return undefined;
  };
  await showWelcome(host, english, call, () => {}, undefined, true);
  const press = async (selector: string) => {
    host.querySelector<HTMLElement>(selector)!.click();
    await new Promise(resolve => setTimeout(resolve, 25));
  };
  expect(host.querySelector<HTMLButtonElement>("[data-moss-signin]")?.disabled).toBe(true);
  await press("[data-moss-terms]");
  await press("[data-moss-signin]");
  await press("[data-moss-welcome=next]");
  await press("[data-moss-welcome=next]");
  expect(host.querySelector("[data-moss-welcome-step=shard]")).not.toBeNull();
  expect(writes).toEqual([{ id: "studio", index: 0 }]);
  unmountCreator(host);
  await new Promise(resolve => setTimeout(resolve, 30));
  host.remove();
});

test("pairing stays available from welcome through the shard without changing settings", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  for (const step of ["welcome", "providers", "model", "shard"]) {
    const calls: string[] = [];
    let joins = 0;
    await showWelcome(host, english, async (name, args) => {
      if (name === "welcome.step" && !args) return step;
      if (name === "welcome.setup") return { ready: step !== "welcome", providers: ["studio"], default: { model: "studio/text" } };
      if (name === "welcome.models") return { models: [{ id: "studio/text", name: "Text", provider: "studio", providerName: "Studio" }] };
      if (name === "welcome.providers") return { providers: [] };
      if (name === "welcome.shard" && !args) return "session-5";
      calls.push(name);
    }, () => {}, undefined, true, () => { joins++; });
    expect(host.querySelector("section")?.dataset.mossWelcomeStep).toBe(step);
    host.querySelector<HTMLButtonElement>("[data-moss-welcome=join]")!.click();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(joins).toBe(1);
    expect(calls.filter(n => n !== "welcome.step")).toEqual(["page.close"]);
    unmountCreator(host);
  }
  await new Promise(resolve => setTimeout(resolve, 25));
  host.remove();
});
