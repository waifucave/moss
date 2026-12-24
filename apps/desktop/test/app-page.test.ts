// MCP Apps view documents (`ui/app-page.ts`): the host page, its relay, and what a view may navigate to or fetch.
import { describe, expect, test } from "bun:test";
import { HOST_CSP, HOST_SCRIPT, appNavigationAllowed, appAllowedOrigins, appRequestAllowed, mayPlaceAppView, hostDocument, MADE_PAGE_CSP, madePageOf, pageHeaders, readMadePage } from "../src/main/ui/app-page";

describe("the host page", () => {
  test("holds the page in a sandboxed frame with no same-origin right, and nothing else", () => {
    const doc = hostDocument("abc", "tok");
    expect(doc).toContain('sandbox="allow-scripts"');
    expect(doc).not.toContain("allow-same-origin");
    expect(doc).toContain('src="moss-app://abc/view"');
    expect(doc.match(/<iframe/g)).toHaveLength(1);
  });
  test("the relay's script runs before the page's frame exists, and finds the frame only when a message needs it (a first message posted before the listener was lost, and the page waited for ever)", () => {
    const doc = hostDocument("abc", "tok");
    expect(doc.indexOf('<script src="/host.js">')).toBeGreaterThan(-1);
    expect(doc.indexOf('<script src="/host.js">')).toBeLessThan(doc.indexOf("<iframe"));
    expect(HOST_SCRIPT).not.toMatch(/const frame = document\.getElementById/);
    // Run it with no frame in the document yet: loading must not throw, and the listener must be attached.
    const listeners: string[] = [];
    const fakeDoc = { getElementById: () => null, querySelector: () => ({ content: "tok" }) };
    const fakeWindow = { addEventListener: (t: string) => { listeners.push(t); } } as Record<string, unknown>;
    new Function("document", "window", "fetch", HOST_SCRIPT)(fakeDoc, fakeWindow, async () => ({ ok: true, json: async () => ({}) }));
    expect(listeners).toContain("message");
  });
  describe("the relay, run against a fake document in the order the browser makes it", () => {
    const run = () => {
      const posted: unknown[] = [];
      const fetched: unknown[] = [];
      const win = { postMessage: (m: unknown) => { posted.push(m); } };
      let frame: { contentWindow: unknown } | null = null;
      let listener: ((e: { source: unknown; data: unknown }) => Promise<void>) | undefined;
      const document = { getElementById: () => frame, querySelector: () => ({ content: "tok" }) };
      const window = { addEventListener: (t: string, f: typeof listener) => { if (t === "message") listener = f; } };
      const fetchFn = async (_u: string, init: { body: string }) => { fetched.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ messages: [{ jsonrpc: "2.0", id: 1, result: {} }] }) }; };
      new Function("document", "window", "fetch", HOST_SCRIPT)(document, window, fetchFn);
      return { posted, fetched, win, say: (e: { source: unknown; data: unknown }) => listener!(e), setFrame: (f: { contentWindow: unknown } | null) => { frame = f; } };
    };
    const hello = { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} };
    test("the race: the script ran first, the frame appeared after, and the page's first message is relayed and answered to that frame", async () => {
      const r = run();
      await r.say({ source: r.win, data: hello }); // before the frame exists: refused, nothing relayed
      expect(r.fetched).toHaveLength(0);
      r.setFrame({ contentWindow: r.win }); // the frame is created
      await r.say({ source: r.win, data: hello });
      expect(r.fetched).toEqual([hello]);
      expect(r.posted).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);
    });
    test("only a message from the frame's own window is taken, and the answer goes only to it", async () => {
      const r = run();
      const other = { postMessage: () => { throw new Error("must not be posted to"); } };
      r.setFrame({ contentWindow: r.win });
      await r.say({ source: other, data: hello }); // the top document, another frame, a window the page opened
      await r.say({ source: null, data: hello });
      await r.say({ source: r.win, data: { id: 2 } }); // not JSON-RPC 2.0
      expect(r.fetched).toHaveLength(0);
      r.setFrame({ contentWindow: other }); // the frame was replaced: the old window is no longer the frame's
      await r.say({ source: r.win, data: hello });
      expect(r.fetched).toHaveLength(0);
      expect(r.posted).toHaveLength(0);
    });
  });
  test("its policy allows only its own script, one frame and its own fetch", () => {
    expect(HOST_CSP).toContain("default-src 'none'");
    expect(HOST_CSP).toContain("script-src 'self'");
    expect(HOST_CSP).toContain("connect-src 'self'");
    expect(HOST_CSP).toContain("frame-ancestors 'none'");
    expect(HOST_CSP).not.toContain("*");
  });
  test("the relay ignores a message that is not from its own frame or not JSON-RPC, and bounds a body", () => {
    expect(HOST_SCRIPT).toContain("e.source !== frame.contentWindow");
    expect(HOST_SCRIPT).toContain('d.jsonrpc !== "2.0"');
    expect(HOST_SCRIPT).toContain("body.length >");
  });
  test("the page is served under the engine's policy and the permissions policy of every web page", () => {
    const h = pageHeaders("default-src 'none'");
    expect(h["Content-Security-Policy"]).toBe("default-src 'none'");
    expect(h["Content-Type"]).toContain("text/html");
  });
});

describe("what a view may navigate to", () => {
  test("only its own two documents", () => {
    expect(appNavigationAllowed("abc", "moss-app://abc/")).toBe(true);
    expect(appNavigationAllowed("abc", "moss-app://abc/view")).toBe(true);
    expect(appNavigationAllowed("abc", "about:blank")).toBe(true);
  });
  test("not another origin, path, a web address, a file or a script", () => {
    for (const u of ["moss-app://other/view", "moss-app://abc/host.js", "moss-app://abc/view?x=1", "moss-app://abc/view#x", "https://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "moss-core://app/", "nonsense"]) {
      expect(appNavigationAllowed("abc", u)).toBe(false);
    }
  });
});

describe("what a view's session may fetch", () => {
  test("a page that declared no host reaches no network", () => {
    const csp = "default-src 'none'; connect-src 'none'; frame-src 'none'";
    const none = appAllowedOrigins(csp);
    expect(none).toEqual([]);
    expect(appRequestAllowed("https://example.com/x", none)).toBe(false);
    expect(appRequestAllowed("http://example.com/x", none)).toBe(false);
    expect(appRequestAllowed("file:///etc/passwd", none)).toBe(false);
    expect(appRequestAllowed("moss-app://abc/view", none)).toBe(true);
    expect(appRequestAllowed("data:text/plain,hi", none)).toBe(true);
  });
  test("a page that declared a host reaches only that origin, never any https", () => {
    const o = appAllowedOrigins("connect-src https://api.example.com https://*.cdn.example.net https://x.example.org:8443");
    expect(appRequestAllowed("https://api.example.com/x", o)).toBe(true);
    expect(appRequestAllowed("http://api.example.com/x", o)).toBe(false);
    expect(appRequestAllowed("https://other.example.com/x", o)).toBe(false);
    expect(appRequestAllowed("https://evil.com/?https://api.example.com", o)).toBe(false);
    expect(appRequestAllowed("https://api.example.com.evil.com/", o)).toBe(false);
    expect(appRequestAllowed("https://a.cdn.example.net/x", o)).toBe(true);
    expect(appRequestAllowed("https://cdn.example.net/x", o)).toBe(false);
    expect(appRequestAllowed("https://x.example.org/x", o)).toBe(false);
    expect(appRequestAllowed("https://x.example.org:8443/x", o)).toBe(true);
    expect(appRequestAllowed("https://u:p@api.example.com/x", o)).toBe(false);
  });
});

describe("who may place an app view", () => {
  test("only a part that reads sessions or bots' conversations", () => {
    expect(mayPlaceAppView(new Set(["sessions.read"]))).toBe(true);
    expect(mayPlaceAppView(new Set(["conversation.read"]))).toBe(true);
    expect(mayPlaceAppView(new Set(["browser", "user.send", "approvals"]))).toBe(false);
    expect(mayPlaceAppView(new Set())).toBe(false);
  });
  test("a page a session made is placed only by a part that may read files too, and read whole from the library, piece by piece", async () => {
    const callId = "page:1781270000000:o.s_code_1.site.html";
    expect([madePageOf(callId), madePageOf("toolu_1"), madePageOf("page:x:o.s.a.html")]).toEqual(["o.s_code_1.site.html", undefined, undefined]);
    expect([mayPlaceAppView(new Set(["sessions.read"]), callId), mayPlaceAppView(new Set(["sessions.read", "files"]), callId)]).toEqual([false, true]);
    const whole = Buffer.from("<h1>Gr\u00fc\u00dfe</h1>"), asked: unknown[] = [];
    const page = await readMadePage("o.s_code_1.site.html", async (p) => { asked.push(p); const next = p.offset + 7; return { size: whole.length, dataBase64: whole.subarray(p.offset, next).toString("base64"), ...(next < whole.length ? { next } : {}) }; });
    expect([page.html, page.csp, asked[0], asked.length]).toEqual(["<h1>Gr\u00fc\u00dfe</h1>", MADE_PAGE_CSP, { id: "o.s_code_1.site.html", whole: true, offset: 0 }, 3]);
    await expect(readMadePage("o.s.gone.html", async () => ({ why: "gone.html isn't there any more." }))).rejects.toThrow("gone.html isn't there any more.");
    await expect(readMadePage("o.s.big.html", async () => ({ size: 17 * 1024 * 1024, dataBase64: "AA==", next: 1 }))).rejects.toThrow("the page can't be shown");
  });
  test("a made page runs its own scripts and reaches nothing: no network, no frame, no form, nothing of the app's", () => {
    const rules = new Map(MADE_PAGE_CSP.split("; ").map((r) => [r.split(" ")[0]!, r.split(" ").slice(1).join(" ")]));
    expect([rules.get("default-src"), rules.get("connect-src"), rules.get("frame-src"), rules.get("form-action"), rules.get("script-src")]).toEqual(["'none'", "'none'", "'none'", "'none'", "'unsafe-inline'"]);
    expect(MADE_PAGE_CSP).not.toMatch(/https?:|moss|'self'|\*/);
    expect([appAllowedOrigins(MADE_PAGE_CSP), appRequestAllowed("https://example.com/a.js", appAllowedOrigins(MADE_PAGE_CSP)), appRequestAllowed("file:///Users/me/a.txt", [])]).toEqual([[], false, false]);
    expect(pageHeaders(MADE_PAGE_CSP)["Content-Security-Policy"]).toBe(MADE_PAGE_CSP);
  });
});
