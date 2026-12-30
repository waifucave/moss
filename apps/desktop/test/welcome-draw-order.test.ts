// MOSS Code's setup guide, under happy-dom (no window): its rows are read again when a key or a sign-in changes elsewhere,
// and more than one read can be in flight. The newest read is the one drawn: an older read's late answer never writes over it.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";

GlobalRegistrator.register();
const { showWelcome } = await import("../src/core/pages");
afterAll(async () => { await GlobalRegistrator.unregister(); });

const t = (key: string, vars?: Record<string, unknown>) => (vars === undefined ? key : `${key} ${JSON.stringify(vars)}`);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const row = (id: string, signedIn: boolean) => ({ id, name: id, auth: [{ index: 0, method: "api-key", state: signedIn ? "signed-in" : "signed-out" }] });

describe("the guide's own reads: the newest request wins", () => {
  test("the guide names the default before the person skips the model step", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const call = async (name: string) => name === "welcome.providers" ? { providers: [row("a", true), row("b", true)] }
      : { ready: true, missing: [], providers: ["a", "b"], default: { model: "a/example", source: "computed" } };
    void showWelcome(host, t as never, call as never, () => {});
    await tick();
    expect(host.querySelector(".moss-page__status")?.textContent).toBe('welcome.model-picked {"model":"a/example"}');
    host.remove();
  });
  test("an older read's late answer does not write over the newer read's rows", async () => {
    const host = document.createElement("div");
    host.id = "moss-page";
    document.body.append(host);
    const providers: ((r: unknown) => void)[] = [];
    const call = (name: string): Promise<unknown> => {
      if (name === "welcome.providers") return new Promise((res) => { providers.push(res); });
      if (name === "welcome.setup") return Promise.resolve({ ready: false, missing: ["provider"], providers: [], dismissed: false });
      return Promise.resolve({});
    };
    void showWelcome(host, t as never, call as never, () => {});
    await tick();
    expect(providers.length).toBe(1);
    // A sign-in finished elsewhere: the rows are read again while the first read is still out.
    host.dispatchEvent(new Event("moss-keys-changed"));
    await tick();
    expect(providers.length).toBe(2);
    providers[1]!({ providers: [row("a", true), row("b", true)] });
    await tick();
    expect(host.querySelector(".moss-page__status")?.textContent).toBe('welcome.ready {"count":2}');
    // The first read answers late, from before that sign-in.
    providers[0]!({ providers: [row("a", true), row("b", false)] });
    await tick();
    expect(host.querySelector(".moss-page__status")?.textContent).toBe('welcome.ready {"count":2}');
    host.remove();
  });
});
