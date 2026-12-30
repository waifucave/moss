// cdp.ts against a stand-in DevTools endpoint (no browser): a target attached before its page loaded is named by its
// first address (about:blank), and `Target.targetInfoChanged` gives it its own address, as a surface window (the island)
// gets once it loads. The 14e gate's row 42 found no island target without it.
import { afterEach, expect, test } from "bun:test";
import { Cdp, CLIPPED_AWAY_JS, FRAME_GONE, hostOf } from "./cdp";

test("a menu in the top layer can receive the press outside its pane only when it is on top", () => {
  const clipped = new Function("window", "document", "getComputedStyle", "el", CLIPPED_AWAY_JS + " return clippedAway(el, 80, 80);");
  const pane = { parentElement: null, matches: () => false, getBoundingClientRect: () => ({ left: 0, top: 0, right: 50, bottom: 50 }) };
  let shown = false, onTop = true;
  const layer = { parentElement: pane, matches: (s: string) => shown && s === ":popover-open", getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }) };
  const button = { parentElement: layer, contains: (el: unknown): boolean => el === button };
  const check = () => clipped({ innerWidth: 100, innerHeight: 100 }, { elementFromPoint: () => onTop ? button : pane }, () => ({ overflowX: "hidden", overflowY: "hidden" }), button);
  expect(check()).toBe(true);
  shown = true;
  expect(check()).toBe(false);
  onTop = false;
  expect(check()).toBe(true);
});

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

test("the window's picture is taken of the page that says it is the window, whatever address it attached with; with none, the attached are named", async () => {
  let socket: { send(data: string): void } | undefined;
  const here: Record<string, string> = { S1: "moss-core://app/?surface=island", S2: "moss-core://app/" }, taken: string[] = [];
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
      message(ws, data) {
        const m = JSON.parse(String(data)) as { id: number; method: string; sessionId?: string };
        if (m.method === "Page.captureScreenshot") taken.push(m.sessionId ?? "");
        const result = m.method === "Runtime.evaluate" ? { result: { value: here[m.sessionId ?? ""] } } : m.method === "Page.captureScreenshot" ? { data: Buffer.from("png").toString("base64") } : {};
        ws.send(JSON.stringify({ id: m.id, result }));
      },
    },
  });
  const cdp = await Cdp.connect(server.port!);
  for (const [sessionId, targetId] of [["S1", "T1"], ["S2", "T2"]]) socket!.send(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { targetId, type: "page", url: "about:blank" } } }));
  await Bun.sleep(50);
  // The Notices check runs before any screenshot and may have missed the first navigation.
  expect(cdp.mainPage()).toBeUndefined();
  expect(await cdp.mainPageNow()).toBe("S2");
  expect(cdp.mainPage()).toBe("S2");
  expect(taken).toEqual([]);
  cdp.frames.get("S2")!.url = "about:blank";
  expect(String(await cdp.screenshot())).toBe("png");
  expect(new Set(taken)).toEqual(new Set(["S2"]));
  expect(cdp.mainPage()).toBe("S2");
  cdp.frames.get("S2")!.url = "about:blank"; here.S2 = "moss-core://app/?surface=pill";
  expect(await cdp.mainPageNow()).toBeUndefined();
  await expect(cdp.screenshot()).rejects.toThrow("no main window target; attached: page");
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

test("a window's document that loads again unseen isn't listed, nor what is framed in it, until it is the window", async () => {
  // The window (W) holds the old document (O) and the new one on its way (N) with a plugin's frame in it (P).
  const pages: Record<string, { u: string; t: string; n?: string[] }> = { W: { u: "moss-core://app/", t: "", n: ["moss-plugin://moss/?mount=2"] }, O: { u: "moss-plugin://moss/?mount=1", t: "old" }, N: { u: "moss-plugin://moss/?mount=2", t: "new" }, P: { u: "moss-plugin://x/?mount=3", t: "part" } };
  const sent: ((data: string) => void)[] = [];
  const answers = { data: (m: { id: number; method: string; sessionId?: string }) => (m.method === "Runtime.evaluate" ? { result: { value: JSON.stringify(pages[m.sessionId!]) } } : {}) };
  const cdp = Cdp.over({ send: (data) => { const m = JSON.parse(data) as { id: number; method: string; sessionId?: string }; queueMicrotask(() => sent[0]!(JSON.stringify({ id: m.id, result: answers.data(m) }))); }, close: () => undefined, addEventListener: (_type, fn) => { sent.push((data) => fn({ data })); } });
  for (const [id, parent] of [["W"], ["O", "W"], ["N", "W"], ["P", "N"]] as const) sent[0]!(JSON.stringify({ method: "Target.attachedToTarget", ...(parent !== undefined ? { sessionId: parent } : {}), params: { sessionId: id, targetInfo: { type: parent === undefined ? "page" : "iframe", url: "" } } }));
  expect((await cdp.documents()).map((d) => d.session)).toEqual(["W", "O"]);
  pages.W!.n = [];
  expect((await cdp.documents()).map((d) => d.session)).toEqual(["W", "O", "N", "P"]);
});

test("the printed name of an address is its scheme and host: nothing after the host, whatever the shape", () => {
  const rows: [string, string][] = [
    ["moss-sealed://card/c/own?token=secret", "moss-sealed://card"],
    ["moss-plugin://acceptance-kids--pager/?mount=secret#frag", "moss-plugin://acceptance-kids--pager"],
    ["about:blank", "about:"],
    ["data:text/html,<p>secret</p>", "data:"],
    ["blob:https://example.test/0000-secret", "blob:"],
    ["view-source:https://example.test/a?token=secret", "view-source:"],
    ["HTTP://User:pw@Host.example:8080/path?x=secret#f", "HTTP://Host.example:8080"],
    ["moss2+x.y://user@h/p?secret", "moss2+x.y://h"],
    ["http://a@b@c/p?secret", "http://c"],
    ["not an address ?secret", "?"],
    ["", "?"],
    ["/relative/path?secret", "?"],
  ];
  for (const [url, want] of rows) {
    expect([url, hostOf(url)]).toEqual([url, want]);
    expect(hostOf(url)).not.toContain("secret");
  }
});

test("an absence check with a page that did not answer does not pass; one of another kind does", async () => {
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
      message(ws, data) {
        const m = JSON.parse(String(data)) as { id: number; method: string; sessionId?: string };
        if (m.method === "Runtime.evaluate") {
          if (m.sessionId === "S1") return; // a plugin's frame that cannot answer
          ws.send(JSON.stringify({ id: m.id, result: { result: { value: JSON.stringify({ u: "moss-core://app/", t: "app" }) } } }));
          return;
        }
        ws.send(JSON.stringify({ id: m.id, result: {} }));
      },
    },
  });
  const cdp = await Cdp.connect(server.port!);
  cdp.frameAnswerMs = 100;
  const send = (m: object) => socket!.send(JSON.stringify(m));
  send({ method: "Target.attachedToTarget", params: { sessionId: "S1", targetInfo: { targetId: "T1", type: "iframe", url: "moss-plugin://notes/?mount=x" } } });
  send({ method: "Target.attachedToTarget", params: { sessionId: "S2", targetInfo: { targetId: "T2", type: "page", url: "moss-core://app/" } } });
  await Bun.sleep(50);
  const was = console.error;
  console.error = () => undefined;
  try {
    // The notes plugin's frame is silent: "no frame of notes is drawn" is not known, so it is not said.
    expect(await cdp.absent((u) => u.startsWith("moss-plugin://notes/"))).toBe(false);
    expect(cdp.silent.map((f) => f.session)).toEqual(["S1"]);
    // A kind with nothing listed and nothing silent is absent.
    expect(await cdp.absent((u) => u.startsWith("moss-sealed://card/"))).toBe(true);
    // And a listed frame of the kind is present, as before.
    expect(await cdp.absent((u) => u === "moss-core://app/")).toBe(false);
  } finally { console.error = was; }
  cdp.close();
});

// A stand-in window that makes a frame for a capture only when a second request arrives (a never-shown window on a Windows runner).
function windowOf(mode: "every-other" | "never"): { port: number; captures: () => number } {
  const held: { ws: { send(data: string): void }; id: number }[] = [];
  let seen = 0;
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/json/version") return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser` });
      if (srv.upgrade(req, { data: undefined })) return undefined;
      return new Response("no", { status: 404 });
    },
    websocket: {
      message(ws, data) {
        const m = JSON.parse(String(data)) as { id: number; method: string };
        if (m.method !== "Page.captureScreenshot") { ws.send(JSON.stringify({ id: m.id, result: {} })); return; }
        seen++;
        held.push({ ws, id: m.id });
        if (mode === "never" || held.length < 2) return;
        for (const h of held.splice(0)) h.ws.send(JSON.stringify({ id: h.id, result: { data: "AAAA" } }));
      },
    },
  });
  return { port: server.port!, captures: () => seen };
}

test("Windows: a capture the never-shown window leaves waiting is answered by a nudge, and the unit says how many were nudged", async () => {
  const win = windowOf("every-other");
  const cdp = await Cdp.connect(win.port);
  cdp.nudgeCaptures = true;
  cdp.nudgeEveryMs = 40;
  const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, "S1");
  expect(shot.data).toBe("AAAA");
  expect(cdp.captures).toBe(1);
  expect(cdp.nudged).toBe(1);
  expect(win.captures()).toBeGreaterThanOrEqual(2);
  cdp.close();
});

test("a capture that is answered at once is not nudged", async () => {
  const win = windowOf("every-other");
  const cdp = await Cdp.connect(win.port);
  cdp.nudgeCaptures = true;
  cdp.nudgeEveryMs = 5_000;
  // Two captures in a row: the second makes the frame, so both are answered with no nudge.
  const [a, b] = await Promise.all([cdp.send<{ data: string }>("Page.captureScreenshot", {}, "S1"), cdp.send<{ data: string }>("Page.captureScreenshot", {}, "S1")]);
  expect([a.data, b.data]).toEqual(["AAAA", "AAAA"]);
  expect(cdp.nudged).toBe(0);
  cdp.close();
});

test("a size is taken away only when no extra capture is under way: one that ends later would bring the size back", async () => {
  const seen: string[] = [];
  const held: { ws: { send(data: string): void }; id: number }[] = [];
  const answer = (h: (typeof held)[number]): void => { seen.push("capture ended"); h.ws.send(JSON.stringify({ id: h.id, result: { data: "AAAA" } })); };
  let real: (typeof held)[number] | undefined, first = true;
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (new URL(req.url).pathname === "/json/version") return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser` });
      return srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 404 });
    },
    websocket: {
      message(ws, data) {
        const m = JSON.parse(String(data)) as { id: number; method: string };
        if (m.method !== "Page.captureScreenshot") { if (m.method.startsWith("Emulation.")) seen.push(m.method); ws.send(JSON.stringify({ id: m.id, result: {} })); return; }
        seen.push("capture");
        // The real one is answered once an extra one has come, by that and not by the clock; the extra one waits for the next.
        if (first) { first = false; real = { ws, id: m.id }; return; }
        held.push({ ws, id: m.id });
        if (real) { const done = real; real = undefined; answer(done); }
        if (held.length === 2) for (const h of held.splice(0)) answer(h);
      },
    },
  });
  const cdp = await Cdp.connect(server.port!);
  cdp.nudgeCaptures = true;
  cdp.nudgeEveryMs = 40;
  await cdp.send("Page.captureScreenshot", { format: "png" }, "S1");
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, "S1");
  expect(seen).toEqual(["capture", "capture", "capture ended", "capture", "capture ended", "capture ended", "Emulation.clearDeviceMetricsOverride"]);
  expect(cdp.nudged).toBe(1);
  cdp.close();
});

test("off Windows nothing is nudged: a stalled capture stays unanswered and fails", async () => {
  const win = windowOf("every-other");
  const cdp = await Cdp.connect(win.port);
  cdp.nudgeCaptures = false;
  cdp.answerMs = 300;
  await expect(cdp.send("Page.captureScreenshot", {}, "S1")).rejects.toThrow(/no answer/);
  expect(win.captures()).toBe(1);
  expect(cdp.nudged).toBe(0);
  cdp.close();
});

test("a window that never makes a frame still fails the capture, and the nudges stop with it", async () => {
  const win = windowOf("never");
  const cdp = await Cdp.connect(win.port);
  cdp.nudgeCaptures = true;
  cdp.nudgeEveryMs = 40;
  cdp.answerMs = 300;
  await expect(cdp.send("Page.captureScreenshot", {}, "S1")).rejects.toThrow(/no answer/);
  expect(cdp.nudged).toBe(1);
  await Bun.sleep(150);
  const after = win.captures();
  await Bun.sleep(200);
  expect(win.captures()).toBe(after);
  cdp.close();
});

test("a command on its way to a document that goes ends at once, and so does one inside it; one to another document waits on", async () => {
  let socket: { send(data: string): void } | undefined;
  const asked: { id: number; sessionId?: string }[] = [];
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (new URL(req.url).pathname === "/json/version") return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser` });
      return srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 404 });
    },
    websocket: {
      open(ws) { socket = ws; },
      // A look is never answered here, as Chrome leaves one whose frame goes; everything else is, at once.
      message(ws, data) { const m = JSON.parse(String(data)) as { id: number; method: string; sessionId?: string }; if (m.method === "Runtime.evaluate") asked.push(m); else ws.send(JSON.stringify({ id: m.id, result: {} })); },
    },
  });
  const cdp = await Cdp.connect(server.port!);
  const send = (m: object) => socket!.send(JSON.stringify(m));
  const attach = (id: string, parent?: string) => send({ method: "Target.attachedToTarget", ...(parent !== undefined ? { sessionId: parent } : {}), params: { sessionId: id, targetInfo: { targetId: `T-${id}`, type: "iframe", url: "moss-plugin://moss/" } } });
  attach("page");
  attach("shell", "page");
  attach("part", "shell");
  attach("next", "page");
  await Bun.sleep(50);
  const began = Date.now();
  const ends = (["shell", "part"] as const).map((id) => cdp.evaluate(id, "1").then(() => "answered", (err: unknown) => String(err)));
  const next = cdp.evaluate("next", "1");
  await Bun.sleep(50);
  send({ method: "Target.detachedFromTarget", sessionId: "page", params: { sessionId: "shell" } });
  for (const end of await Promise.all(ends)) expect(end).toMatch(FRAME_GONE);
  expect(Date.now() - began).toBeLessThan(2_000);
  send({ id: asked.find((m) => m.sessionId === "next")!.id, result: { result: { value: "still there" } } });
  expect(await next).toBe("still there");
  cdp.close();
});

test("a press on a card's sealed button is made when the card goes as the mouse is down; on another page, or before the mouse was down, a page that went is said", async () => {
  /** A press on a page at `url` that is gone from the mouse event `goneAt` on. */
  const press = async (url: string, goneAt: string): Promise<string> => {
    const hear: ((data: string) => void)[] = [];
    const cdp = Cdp.over({ send: (data) => {
      const m = JSON.parse(data) as { id: number; method: string; params: { type?: string } };
      const gone = m.method === "Input.dispatchMouseEvent" && m.params.type === goneAt;
      queueMicrotask(() => hear[0]!(JSON.stringify(gone ? { id: m.id, error: { message: "Session with given id not found." } } : { id: m.id, result: {} })));
    }, close: () => undefined, addEventListener: (_type, fn) => { hear.push((data) => fn({ data })); } });
    hear[0]!(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: "C", targetInfo: { targetId: "T-C", type: "iframe", url } } }));
    return cdp.click("C", 5, 5).then(() => "made", (err: unknown) => String(err));
  };
  expect(await press("moss-sealed://card/c1/approve", "mouseReleased")).toBe("made");
  expect(await press("moss-sealed://card/c1/approve", "mousePressed")).toMatch(FRAME_GONE);
  expect(await press("moss-plugin://moss/", "mouseReleased")).toMatch(FRAME_GONE);
});
