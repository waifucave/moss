// Sandbox setup remains opt-in, independently of the three-step guide.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { pageCall, PAGE_CALLS, type PageClient, type PageDeps } from "../src/main/core-pages";

GlobalRegistrator.register();
const { showWelcome, unmountCreator, sandboxBox } = await import("../src/core/pages");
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
  test("there are exactly three steps on every platform and no elevation request", async () => {
    for (const state of [MISSING, { supported: false, kind: "unsupported" }]) {
      const { host, asked } = await guide(state);
      expect(host.textContent).toContain('"total":3');
      next(host); await wait();
      next(host); await wait();
      expect(host.querySelector("[data-moss-welcome-step=shard]")).not.toBeNull();
      expect(host.querySelector("[data-moss-step]")?.textContent).toBe('welcome.step {"n":3,"total":3}');
      expect(asked.filter(name => /sandbox|level|relay/i.test(name))).toEqual([]);
      (host.querySelector("[data-moss-welcome=back]") as HTMLButtonElement).click();
      await wait();
      expect(host.querySelector("[data-moss-welcome-step=model]")).not.toBeNull();
      unmountCreator(host);
      host.remove();
      await wait();
    }
  });

  test("the protection control still requires a press and a decline leaves setup available", async () => {
    let pressed = 0;
    const host = sandboxBox(t, async name => {
      if (name === "welcome.sandboxSetup") { pressed++; return { ...MISSING, last: { result: "declined", say: "You said no." } }; }
      return MISSING;
    });
    document.body.append(host);
    await wait();
    expect(pressed).toBe(0);
    expect(host.textContent).toContain("Bots can't run commands");
    host.querySelector<HTMLButtonElement>("[data-moss-sandbox-button]")!.click();
    await wait();
    expect(pressed).toBe(1);
    expect(host.querySelector("[data-moss-sandbox-last=declined]")?.textContent).toContain("You said no");
    expect(host.querySelector("[data-moss-sandbox-button]")?.textContent).toBe("Set up");
    host.remove();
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
