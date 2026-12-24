// A connector's own picture: which address of its server's introduction is taken, what is kept of the answer, and when it goes.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { ICON_KEPT_MS, ConnectorIcons, iconAddresses } from "../connector-icons";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

/** A real PNG of one colour. */
function png(side: number): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0); head.writeUInt32BE(side, 4); head.set([8, 0, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((side + 1) * side, 90))), chunk("IEND", new Uint8Array())]));
}

const ADDRESS = "https://mcp.notes.example/mcp";
const data = (bytes: Uint8Array) => `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;

describe("the address taken", () => {
  test("https of the server's own site, or a picture in the introduction itself; no other site, scheme, account or SVG", () => {
    const src = (...list: string[]) => iconAddresses(list.map((s) => ({ src: s })), ADDRESS);
    expect(src("https://www.notes.example/a.png")).toEqual(["https://www.notes.example/a.png"]);
    expect(src(data(png(2)))).toHaveLength(1);
    expect(src("http://notes.example/a.png", "https://elsewhere.example.org/a.png", "https://me:pw@notes.example/a.png", "file:///a.png", "https://notes.example/a.svg", "data:text/html;base64,AAAA", "not an address")).toEqual([]);
    expect(iconAddresses([{ src: "https://notes.example/a", mimeType: "image/svg+xml" }, 3, null, { src: 4 }], ADDRESS)).toEqual([]);
    expect(iconAddresses("https://notes.example/a.png", ADDRESS)).toEqual([]);
  });

  test("one for any ground first, then the size nearest above a tile's", () => {
    const at = (name: string, sizes?: string[], theme?: string) => ({ src: `https://notes.example/${name}.png`, ...(sizes ? { sizes } : {}), ...(theme ? { theme } : {}) });
    expect(iconAddresses([at("dark", ["64x64"], "dark"), at("huge", ["512x512"]), at("small", ["16x16"]), at("right", ["96x96"])], ADDRESS)).toEqual(["right", "huge", "small"].map((n) => `https://notes.example/${n}.png`));
  });
});

describe("the picture kept", () => {
  function made(o: { answers?: Record<string, () => Response>; manifest?: Record<string, unknown>; home?: string } = {}) {
    const home = o.home ?? mkdtempSync(join(tmpdir(), "moss-connector-icons-"));
    temps.push(home);
    const asked: { url: string; headers: Record<string, string>; redirect: unknown }[] = [], changed: string[] = [];
    let now = Date.now(), there = true;
    const manifest = { contributes: { mcpServers: { notes: { type: "http", url: ADDRESS } } }, ...o.manifest };
    const icons = new ConnectorIcons({
      home, now: () => now, changed: (id) => void changed.push(id), registry: { get: (id: string) => (there && id === "mcp-notes" ? { id, manifest } : undefined) } as never,
      fetch: async (url, init) => { asked.push({ url, headers: Object.fromEntries(new Headers(init.headers)), redirect: init.redirect }); return o.answers?.[url]?.() ?? new Response(null, { status: 404 }); },
    });
    return { home, icons, asked, changed, later: (ms: number) => { now += ms; }, gone: () => { there = false; }, files: () => (existsSync(join(home, "cache/connector-icons")) ? readdirSync(join(home, "cache/connector-icons")) : []) };
  }
  const A = "https://notes.example/a.png", B = "https://notes.example/b.png";
  const says = (...src: string[]) => ({ name: "notes", version: "1", icons: src.map((s) => ({ src: s })) });

  test("asked without anything of the person's, checked by its own bytes, kept, told, and there after a restart", async () => {
    const m = made({ answers: { [A]: () => new Response("<svg/>", { headers: { "content-type": "image/png" } }), [B]: () => new Response(png(64)) } });
    expect(m.icons.of("mcp-notes")).toBeUndefined();
    await m.icons.introduced("mcp-notes", says(A, B));
    expect(m.asked.map((a) => [a.url, Object.keys(a.headers), a.redirect])).toEqual([[A, ["accept"], "manual"], [B, ["accept"], "manual"]]);
    expect([m.icons.of("mcp-notes"), m.changed]).toEqual([{ folder: join(m.home, "cache/connector-icons"), icon: "mcp-notes.png" }, ["mcp-notes"]]);
    expect(new Uint8Array(readFileSync(join(m.home, "cache/connector-icons/mcp-notes.png")))).toEqual(png(64));
    expect(made({ home: m.home }).icons.of("mcp-notes")?.icon).toBe("mcp-notes.png");
  });

  test("a redirect, too much, too large a picture and a server that names none leave the letter", async () => {
    const big = new Uint8Array(300 * 1024);
    big.set(png(8));
    const m = made({ answers: { [A]: () => new Response(null, { status: 302, headers: { location: B } }), [B]: () => new Response(big), "https://notes.example/c.png": () => new Response(png(1025)) } });
    await m.icons.introduced("mcp-notes", says(A, B, "https://notes.example/c.png"));
    await m.icons.introduced("mcp-notes", { name: "notes", version: "1" });
    await m.icons.introduced("mcp-notes", undefined);
    expect([m.icons.of("mcp-notes"), m.files(), m.changed]).toEqual([undefined, [], []]);
  });

  test("a kept one isn't asked for again before a week, and goes with its plugin; one that brings its own picture is never asked", async () => {
    const m = made();
    await m.icons.introduced("mcp-notes", says(data(png(32))));
    await m.icons.introduced("mcp-notes", says(A));
    expect(m.asked).toEqual([]);
    m.later(ICON_KEPT_MS + 1);
    await m.icons.introduced("mcp-notes", says(A));
    expect([m.asked.length, m.icons.of("mcp-notes")?.icon]).toEqual([1, "mcp-notes.png"]);
    m.icons.removed("mcp-notes");
    expect([m.icons.of("mcp-notes"), m.files()]).toEqual([undefined, []]);
    const own = made({ manifest: { icon: "icon.png" } });
    await own.icons.introduced("mcp-notes", says(A));
    expect(own.asked).toEqual([]);
  });
});
