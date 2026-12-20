import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { flushSync } from "react-dom";
import { afterAll, expect, test } from "bun:test";
import { showWelcome, unmountCreator } from "../src/core/pages";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

test("Skip from the source chooser asks for no sign-in, pairing or approval", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const calls: string[] = [];
  let closed = false;
  await showWelcome(host, k => k, async (name) => {
    calls.push(name);
    if (name === "welcome.setup") return { ready: false, dismissed: false, providers: [], missing: ["provider","model"] };
    return undefined;
  }, () => { closed = true; }, undefined, true);
  host.querySelector<HTMLButtonElement>("[data-moss-welcome=begin]")!.click();
  expect(host.querySelectorAll(".day-choice").length).toBe(3);
  host.querySelector<HTMLButtonElement>("[data-moss-welcome=skip]")!.click();
  await Promise.resolve();
  expect(closed).toBe(true);
  expect(calls.filter(c => !["welcome.setup", "welcome.sandbox", "welcome.step"].includes(c))).toEqual(["welcome.skip"]);
  host.remove();
});

test("a second app checks a stale sign-in again before it continues", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  let reads = 0;
  await showWelcome(host, k => k, async (name) => {
    if (name === "welcome.setup") return ++reads === 1 ?
      { ready: true, shared: true, providers: ["studio"], default: { model: "studio/text" } } :
      { ready: false, providers: [], signedOut: "studio/text", signedOutAs: { model: "Text", provider: "Studio" } };
    if (name === "welcome.level") return { level: "ask" };
    if (name === "welcome.models") return { models: [] };
    if (name === "welcome.providers") return { providers: [] };
    return undefined;
  }, () => {}, undefined, true);
  expect(host.querySelector("[data-moss-welcome-step=inherit]")).not.toBeNull();
  host.querySelector<HTMLButtonElement>(".moss-page__primary")!.click();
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
  await showWelcome(host, k => k, async (name, args) => {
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
  const picker = host.querySelector<HTMLSelectElement>("[data-moss-model-picker]")!;
  expect(picker.closest("[hidden]")).toBeNull();
  expect(picker.value).toBe(model);
  const effort = host.querySelector<HTMLSelectElement>("[data-moss-effort]")!;
  expect(effort.value).toBe("medium");
  effort.value = "high";
  effort.dispatchEvent(new Event("change"));
  await click("[data-moss-welcome=next]");
  await click("[data-moss-welcome=level]");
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
