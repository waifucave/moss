// cdp.ts against a stand-in DevTools endpoint (no browser): a target attached before its page loaded is named by its
// first address (about:blank), and `Target.targetInfoChanged` gives it its own address, as a surface window (the island)
// gets once it loads. The 14e gate's row 42 found no island target without it.
import { afterEach, expect, test } from "bun:test";
import { Cdp } from "./cdp";

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => { server?.stop(true); server = undefined; });

test("a target's address follows Target.targetInfoChanged after it attached as about:blank", async () => {
  let socket: { send(data: string): void } | undefined;
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/json/version") return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser` });
      if (srv.upgrade(req, { data: undefined })) return undefined;
      return new Response("no", { status: 404 });
    },
    websocket: {
      open(ws) { socket = ws; },
      // Every command answers at once with an empty result.
      message(ws, data) { const m = JSON.parse(String(data)) as { id: number }; ws.send(JSON.stringify({ id: m.id, result: {} })); },
    },
  });
  const cdp = await Cdp.connect(server.port!);
  const send = (m: object) => socket!.send(JSON.stringify(m));
  send({ method: "Target.attachedToTarget", params: { sessionId: "S1", targetInfo: { targetId: "T1", type: "page", url: "about:blank" } } });
  send({ method: "Target.attachedToTarget", params: { sessionId: "S2", targetInfo: { targetId: "T2", type: "page", url: "moss-core://app/" } } });
  await Bun.sleep(50);
  expect(cdp.frames.get("S1")?.url).toBe("about:blank");
  send({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId: "T1", type: "page", url: "moss-core://app/?surface=island" } } });
  await Bun.sleep(50);
  expect(cdp.frames.get("S1")?.url).toBe("moss-core://app/?surface=island");
  // Another target's change touches only its own.
  expect(cdp.frames.get("S2")?.url).toBe("moss-core://app/");
  expect([...cdp.frames.values()].find((f) => f.type === "page" && f.url.startsWith("moss-core://app/?surface=island"))?.session).toBe("S1");
  cdp.close();
});

test("one page that never answers does not hold the listing of the others", async () => {
  let socket: { send(data: string): void } | undefined;
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/json/version") return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser` });
      if (srv.upgrade(req, { data: undefined })) return undefined;
      return new Response("no", { status: 404 });
    },
    websocket: {
      open(ws) { socket = ws; },
      // Commands answer at once, except a Runtime.evaluate in session S1 (a page that cannot run script): that one is never answered.
      message(ws, data) {
        const m = JSON.parse(String(data)) as { id: number; method: string; sessionId?: string };
        if (m.method === "Runtime.evaluate") {
          if (m.sessionId === "S1") return;
          ws.send(JSON.stringify({ id: m.id, result: { result: { value: JSON.stringify({ u: `moss-sealed://card/c/own?token=secret`, t: "card" }) } } }));
          return;
        }
        ws.send(JSON.stringify({ id: m.id, result: {} }));
      },
    },
  });
  const cdp = await Cdp.connect(server.port!);
  cdp.frameAnswerMs = 150;
  const send = (m: object) => socket!.send(JSON.stringify(m));
  send({ method: "Target.attachedToTarget", params: { sessionId: "S1", targetInfo: { targetId: "T1", type: "page", url: "moss-core://app/?surface=pill" } } });
  send({ method: "Target.attachedToTarget", params: { sessionId: "S2", targetInfo: { targetId: "T2", type: "page", url: "moss-sealed://card/c/own" } } });
  await Bun.sleep(50);
  const lines: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
  const from = Date.now();
  try {
    const docs = await cdp.documents();
    expect(docs.map((d) => d.session)).toEqual(["S2"]);
  } finally { console.error = was; }
  expect(Date.now() - from).toBeLessThan(2_000);
  // It names the page that did not answer by its kind and host, never by an address with a token.
  expect(lines.join("\n")).toContain("cdp: a page (moss-core://app) did not answer in 0 s");
  expect(lines.join("\n")).not.toContain("secret");
  cdp.close();
});
