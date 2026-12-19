// MOSS Code's setup guide, the Windows step: a fourth step between the model and the end for a computer whose sandbox for bots' commands isn't set up,
// with the engine's sentence and its button (set up, set up again, repair); a No leaves the sentence and the button; three steps elsewhere.
// The page's two calls reach the engine's `sandbox.state` and `sandbox.setup`.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { pageCall, PAGE_CALLS, type PageClient, type PageDeps } from "../src/main/core-pages";

GlobalRegistrator.register();
const { showWelcome } = await import("../src/core/pages");
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const t = (key: string, vars?: Record<string, unknown>) => (vars === undefined ? key : `${key} ${JSON.stringify(vars)}`);
const MISSING = { supported: true, kind: "missing", say: "Bots can't run commands on this environment yet.", button: "Set up", working: false };

async function guide(state: unknown, onSetup: () => unknown = () => state) {
  const host = document.createElement("div");
  host.id = "moss-page";
  document.body.append(host);
  const asked: string[] = [];
  const setup = { ready: true, missing: [], providers: ["anthropic"], default: { model: "anthropic/claude-opus-5-5", source: "chosen", effort: "medium" }, dismissed: false };
  const call = async (name: string): Promise<unknown> => {
    asked.push(name);
    if (name === "welcome.providers") return { providers: [{ id: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-in" }] }] };
    if (name === "welcome.setup") return setup;
    if (name === "welcome.models") return { models: [{ id: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic", providerName: "Anthropic" }] };
    if (name === "welcome.sandbox") return state;
    if (name === "welcome.sandboxSetup") return onSetup();
    return {};
  };
  await showWelcome(host, t as never, call as never, () => {});
  await wait();
  return { host, asked };
}
const next = (host: HTMLElement) => (host.querySelector("[data-moss-welcome=next]") as HTMLButtonElement).click();

describe("the guide's Windows step", () => {
  test("an environment that needs it: step 3 of 4 between the model and the end, the sentence, the button; a press asks the engine; a No leaves both", async () => {
    let pressed = 0;
    const declined = { ...MISSING, last: { result: "declined", say: "You said no, so bots can't run commands on this environment." } };
    const { host, asked } = await guide(MISSING, () => { pressed++; return declined; });
    expect(host.textContent).toContain('"total":4');
    next(host); await wait();
    next(host); await wait();
    expect(host.querySelector("[data-moss-welcome-step=sandbox]")).not.toBeNull();
    expect(host.querySelector("[data-moss-step]")?.textContent).toBe('welcome.step {"n":3,"total":4}');
    expect(host.querySelector("[data-moss-sandbox=missing]")?.textContent).toContain("Bots can't run commands");
    (host.querySelector("[data-moss-sandbox-button]") as HTMLButtonElement).click();
    await wait();
    expect(pressed).toBe(1);
    expect(asked).toContain("welcome.sandboxSetup");
    expect(host.querySelector("[data-moss-sandbox-last=declined]")?.textContent).toContain("You said no");
    expect((host.querySelector("[data-moss-sandbox-button]") as HTMLButtonElement).textContent).toBe("Set up");
    // A No doesn't stop the guide: Next goes on to the end, which is step 4 of 4.
    next(host); await wait();
    expect(host.querySelector("[data-moss-welcome-step=done]")).not.toBeNull();
    expect(host.querySelector("[data-moss-step]")?.textContent).toBe('welcome.step {"n":4,"total":4}');
    // And Back from the end returns to the Windows step.
    (host.querySelector("[data-moss-welcome=back]") as HTMLButtonElement).click(); await wait();
    expect(host.querySelector("[data-moss-welcome-step=sandbox]")).not.toBeNull();
  });

  test("an environment that has it, another system, or an engine without the answer: three steps", async () => {
    for (const state of [{ supported: true, kind: "ready", say: "Bots can run commands on this environment.", button: "Repair", working: false }, { supported: false, kind: "unsupported", say: "", working: false }]) {
      const { host } = await guide(state);
      next(host); await wait();
      next(host); await wait();
      expect(host.querySelector("[data-moss-welcome-step=done]")).not.toBeNull();
      expect(host.querySelector("[data-moss-step]")?.textContent).toBe('welcome.step {"n":3,"total":3}');
      host.remove();
    }
  });

  test("the page's two calls reach the engine's sandbox methods", async () => {
    expect(PAGE_CALLS).toContain("welcome.sandbox");
    expect(PAGE_CALLS).toContain("welcome.sandboxSetup");
    const seen: string[] = [];
    const client = { request: async (m: string) => { seen.push(m); return { supported: false }; } } as unknown as PageClient;
    const deps = { client: () => client, lang: () => "en" } as unknown as PageDeps;
    await pageCall("welcome.sandbox", {}, deps);
    await pageCall("welcome.sandboxSetup", {}, deps);
    expect(seen).toEqual(["sandbox.state", "sandbox.setup"]);
  });
});
