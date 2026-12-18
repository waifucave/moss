// A tree whose plugins hold `network:public`: its proxy opens any public website by the web floors (port 443 for a
// tunnel, 80 for a plain request, public addresses only, the dangerous-domain list with the user's additions), and a
// tree without it, or with named hosts only, is as before. Fake resolver and connector: nothing leaves this computer.
import { afterAll, describe, expect, test } from "bun:test";
import { SHIPPED_DANGEROUS_DOMAINS } from "../../agent/dangerous-domains";
import { startPluginProxy, type PluginProxy } from "../net-proxy";

const servers: { stop(force?: boolean): void }[] = [];
afterAll(() => {
  for (const s of servers) s.stop(true);
});
const local = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("public page") });
servers.push(local);

const PUBLIC_STAND_IN = "203.0.113.7";
const resolve = async (host: string): Promise<string[]> => {
  if (host === "inside.test") return ["10.0.0.5"];
  if (host === "mixed.test") return [PUBLIC_STAND_IN, "192.168.1.9"];
  if (host.endsWith(".test")) return [PUBLIC_STAND_IN];
  throw new Error(`no such host ${host}`);
};
/** What the proxy opened: each address and port it was asked for, all sent to the local page. */
function fakes() {
  const opened: string[] = [];
  const connect = ((o: Parameters<typeof Bun.connect>[0]) => {
    const t = o as unknown as { hostname: string; port: number };
    opened.push(`${t.hostname}:${t.port}`);
    return Bun.connect({ ...(o as object), hostname: "127.0.0.1", port: local.port! } as unknown as Parameters<typeof Bun.connect>[0]);
  }) as typeof Bun.connect;
  return { opened, connect };
}
const authOf = (proxy: PluginProxy) => {
  const u = new URL(proxy.env.HTTPS_PROXY!);
  return `Proxy-Authorization: Basic ${Buffer.from(`${u.username}:${u.password}`).toString("base64")}\r\n`;
};
/** The first reply line to a request sent raw, and what followed for a tunnel (`through`, written once it is open). */
const ask = (proxy: PluginProxy, request: string, through?: string) =>
  new Promise<string>((resolveReply) => {
    let buf = "";
    let sent = false;
    const done = setTimeout(() => resolveReply(buf), 3_000);
    void Bun.connect({
      hostname: "127.0.0.1", port: proxy.port,
      socket: {
        open: (s) => void s.write(request),
        data: (s, d) => {
          buf += d.toString();
          if (through !== undefined && !sent && buf.includes("200 Connection Established")) {
            sent = true;
            s.write(through);
          }
          if (through === undefined || buf.includes("public page")) (clearTimeout(done), resolveReply(buf), s.end());
        },
        close: () => (clearTimeout(done), resolveReply(buf)),
      },
    });
  });
const connectLine = (p: PluginProxy, target: string) => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authOf(p)}\r\n`;
const getLine = (p: PluginProxy, url: string) => `GET ${url} HTTP/1.1\r\nHost: x\r\n${authOf(p)}\r\n`;

describe("the proxy of a tree that holds network:public", () => {
  const setup = (caps: string[], added: string[] = []) => {
    const f = fakes();
    const lines: string[] = [];
    const audit: Record<string, unknown>[] = [];
    const proxy = startPluginProxy({ pluginId: "moss", capabilities: () => caps, connect: f.connect, resolve, log: (l) => lines.push(l), dangerousAdded: () => added, audit: (l) => audit.push(l) });
    return { proxy, ...f, lines, audit };
  };

  test("a CONNECT to a public host on 443 opens, and is audited and logged", async () => {
    const t = setup(["network:public"]);
    try {
      const r = await ask(t.proxy, connectLine(t.proxy, "videos.example.test:443"), "GET / HTTP/1.1\r\nHost: videos.example.test\r\n\r\n");
      expect(r).toContain("200 Connection Established");
      expect(r).toContain("public page");
      expect(t.opened).toEqual([`${PUBLIC_STAND_IN}:443`]);
      expect(t.audit).toEqual([{ kind: "network", tool: "proxy", via: "network:public", plugin: "moss", host: "videos.example.test", port: 443, outcome: "opened" }]);
      expect(t.lines.some((l) => l.includes("network:public opened videos.example.test:443"))).toBe(true);
    } finally {
      t.proxy.close();
    }
  });

  test("a plain-HTTP request to a public host on 80 is forwarded", async () => {
    const t = setup(["network:public"]);
    try {
      const r = await ask(t.proxy, getLine(t.proxy, "http://site.test/page"));
      expect(r).toContain("public page");
      expect(t.opened).toEqual([`${PUBLIC_STAND_IN}:80`]);
    } finally {
      t.proxy.close();
    }
  });

  test("port 22 is refused, and so is a tunnel on 80 or a plain request on 443", async () => {
    const t = setup(["network:public"]);
    try {
      expect(await ask(t.proxy, connectLine(t.proxy, "videos.example.test:22"))).toContain("403 Forbidden");
      expect(await ask(t.proxy, connectLine(t.proxy, "videos.example.test:80"))).toContain("403 Forbidden");
      expect(await ask(t.proxy, getLine(t.proxy, "http://site.test:443/"))).toContain("403 Forbidden");
      expect(t.opened).toEqual([]);
      expect(t.audit.map((a) => a.outcome)).toEqual(["refused", "refused", "refused"]);
    } finally {
      t.proxy.close();
    }
  });

  test("a name that resolves to a private address is refused, one private address among public ones too; a raw address and a local name are never a website", async () => {
    const t = setup(["network:public"]);
    try {
      expect(await ask(t.proxy, connectLine(t.proxy, "inside.test:443"))).toContain("403 Forbidden");
      expect(await ask(t.proxy, connectLine(t.proxy, "mixed.test:443"))).toContain("403 Forbidden");
      expect(await ask(t.proxy, connectLine(t.proxy, "203.0.113.7:443"))).toContain("403 Forbidden");
      expect(await ask(t.proxy, connectLine(t.proxy, "localhost:443"))).toContain("403 Forbidden");
      expect(await ask(t.proxy, connectLine(t.proxy, "printer.local:443"))).toContain("403 Forbidden");
      expect(t.opened).toEqual([]);
      expect(t.lines.some((l) => l.includes("inside.test, which resolves to 10.0.0.5, a private address"))).toBe(true);
    } finally {
      t.proxy.close();
    }
  });

  test("a dangerous domain and one the user added are refused, the user's list read at each connection", async () => {
    const added: string[] = [];
    const t = setup(["network:public"], added);
    try {
      const bare = String(SHIPPED_DANGEROUS_DOMAINS[0]).replace(/^\*\./, "");
      expect(await ask(t.proxy, connectLine(t.proxy, `${bare}:443`))).toContain("403 Forbidden");
      expect(await ask(t.proxy, connectLine(t.proxy, "later.example.test:443"), "GET / HTTP/1.1\r\nHost: x\r\n\r\n")).toContain("public page");
      added.push("example.test");
      expect(await ask(t.proxy, connectLine(t.proxy, "later.example.test:443"))).toContain("403 Forbidden");
    } finally {
      t.proxy.close();
    }
  });
});

describe("a tree without network:public", () => {
  test("any host is refused when nothing names it, and nothing is audited", async () => {
    const f = fakes();
    const audit: Record<string, unknown>[] = [];
    const proxy = startPluginProxy({ pluginId: "tree", capabilities: () => ["network:other.test"], connect: f.connect, resolve, audit: (l) => audit.push(l) });
    try {
      expect(await ask(proxy, connectLine(proxy, "videos.example.test:443"))).toContain("403 Forbidden");
      expect(await ask(proxy, getLine(proxy, "http://site.test/"))).toContain("403 Forbidden");
      expect([f.opened, audit]).toEqual([[], []]);
    } finally {
      proxy.close();
    }
  });

  test("a named-host tree is unchanged: its host opens on its ports, another on 22 does not", async () => {
    const f = fakes();
    const audit: Record<string, unknown>[] = [];
    const proxy = startPluginProxy({ pluginId: "tree", capabilities: () => ["network:api.example.test", "network:ssh.example.test:22"], connect: f.connect, resolve, audit: (l) => audit.push(l) });
    try {
      expect(await ask(proxy, connectLine(proxy, "api.example.test:443"), "GET / HTTP/1.1\r\nHost: x\r\n\r\n")).toContain("public page");
      expect(await ask(proxy, connectLine(proxy, "api.example.test:22"))).toContain("403 Forbidden");
      expect(f.opened).toEqual([`${PUBLIC_STAND_IN}:443`]);
      expect(audit).toEqual([]);
    } finally {
      proxy.close();
    }
  });
});
