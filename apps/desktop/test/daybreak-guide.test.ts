import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import { showWelcome } from "../src/core/pages";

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
