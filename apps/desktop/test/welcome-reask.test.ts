// MOSS Code's setup guide, under happy-dom (no window): a read of the providers that got no answer in time (or lost its
// connection) is asked again, a few times, and the rows are drawn when one lands; an engine that answers with an error is
// asked once and the text stays. A newer draw starts the tries afresh, and a page that is gone asks nothing more.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";

GlobalRegistrator.register();
const { showWelcome } = await import("../src/core/pages");
const { pageCall } = await import("../src/main/core-pages");
const { RpcCallError, CLIENT_ERR } = await import("../src/main/protocol/client");
afterAll(async () => { await GlobalRegistrator.unregister(); });

const t = (key: string, vars?: Record<string, unknown>) => (vars === undefined ? key : `${key} ${JSON.stringify(vars)}`);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const row = (id: string) => ({ id, name: id, auth: [{ index: 0, method: "api-key", state: "signed-in" }] });
const LOST = { lost: true, error: "welcome.providers took longer than 10000 ms" };

type Reply = unknown | Error;
function open(replies: Reply[]): { host: HTMLElement; reads: () => number; start: (waits?: number[]) => Promise<void> } {
  const host = document.createElement("div");
  host.id = "moss-page";
  document.body.append(host);
  let n = 0;
  const call = async (name: string): Promise<unknown> => {
    if (name === "welcome.providers") {
      const r = replies[Math.min(n++, replies.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    }
    if (name === "welcome.setup") return { ready: false, missing: ["provider"], providers: [], dismissed: false };
    return {};
  };
  return { host, reads: () => n, start: (waits = [10, 10, 10, 10]) => showWelcome(host, t as never, call as never, () => {}, waits) };
}
const status = (h: HTMLElement) => h.querySelector(".moss-page__status")?.textContent;
const failed = (h: HTMLElement) => (h.textContent ?? "").includes("welcome.failed");

describe("a read of the providers that got no answer is asked again", () => {
  test("it is asked again, and the rows are drawn when one lands", async () => {
    const p = open([LOST, LOST, { providers: [row("a"), row("b")] }]);
    await p.start();
    await tick(120);
    expect(p.reads()).toBe(3);
    expect(status(p.host)).toBe('welcome.ready {"count":2}');
    expect(failed(p.host)).toBe(false);
    p.host.remove();
  });

  test("after its tries it says so, as a failed read always did", async () => {
    const p = open([LOST]);
    await p.start([5, 5]);
    await tick(120);
    expect(p.reads()).toBe(3);
    expect(failed(p.host)).toBe(true);
    p.host.remove();
  });

  test("a refused read is asked once and the text stays", async () => {
    const p = open([new Error("no such method"), { providers: [row("a")] }]);
    await p.start();
    await tick(120);
    expect(p.reads()).toBe(1);
    expect(failed(p.host)).toBe(true);
    p.host.remove();
  });

  test("a newer draw during the tries wins, and the old tries ask nothing more", async () => {
    const p = open([LOST, { providers: [row("a"), row("b"), row("c")] }]);
    await p.start([60, 60, 60, 60]);
    expect(p.reads()).toBe(1);
    p.host.dispatchEvent(new Event("moss-keys-changed"));
    await tick(20);
    expect(status(p.host)).toBe('welcome.ready {"count":3}');
    await tick(200);
    expect(p.reads()).toBe(2);
    p.host.remove();
  });

  test("the page going away ends the tries", async () => {
    const p = open([LOST, { providers: [row("a")] }]);
    await p.start([40, 40, 40, 40]);
    p.host.remove();
    await tick(200);
    expect(p.reads()).toBe(1);
  });
});

describe("main tells no answer in time from an engine's refusal", () => {
  const deps = (err: unknown) => ({ client: () => ({ request: async () => { throw err; } }), lang: () => "en" }) as never;
  test("a timeout or a closed connection is a marked result; an engine error is thrown", async () => {
    expect(await pageCall("welcome.providers", {}, deps(new RpcCallError(CLIENT_ERR.TIMEOUT, "point.list took longer than 10000 ms")))).toMatchObject({ lost: true });
    expect(await pageCall("welcome.providers", {}, deps(new RpcCallError(CLIENT_ERR.CLOSED, "the connection closed")))).toMatchObject({ lost: true });
    await expect(pageCall("welcome.providers", {}, deps(new RpcCallError(-32601, "no such method")))).rejects.toThrow("no such method");
  });

  const listing = (authErr: unknown) => ({
    client: () => ({
      request: async (m: string) => {
        if (m === "point.list") return { points: [{ name: "models", occupants: [{ pluginId: "moss/model-x" }] }] };
        if (m === "plugin.get") return { plugin: { name: "X", manifest: {} } };
        if (m === "plugin.auth.list") throw authErr;
        return {};
      },
    }),
    lang: () => "en",
  }) as never;
  test("plugin.auth.list with no answer in time is a marked result, not a provider with no sign-ins", async () => {
    expect(await pageCall("welcome.providers", {}, listing(new RpcCallError(CLIENT_ERR.TIMEOUT, "plugin.auth.list took longer than 10000 ms")))).toMatchObject({ lost: true });
  });
  test("plugin.auth.list answered with an engine error still gives the provider with empty auth", async () => {
    expect(await pageCall("welcome.providers", {}, listing(new RpcCallError(-32601, "no such method")))).toMatchObject({ providers: [{ id: "moss/model-x", auth: [] }] });
  });
});
