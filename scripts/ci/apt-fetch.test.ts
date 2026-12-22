// apt-fetch.sh: the packages of an apt install fetched side by side, past a mirror that is slow. Local servers stand in for the mirrors; no apt here.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "moss-apt-fetch-"));
const script = join(import.meta.dir, "apt-fetch.sh");
const bytes = (n: number, c: string) => new TextEncoder().encode(c.repeat(n));
const FILES: Record<string, Uint8Array> = { "/pool/universe/f/ffmpeg/ffmpeg_7_amd64.deb": bytes(40_000, "f"), "/pool/main/a/a++/a++_1%3a2_all.deb": bytes(900, "a") };
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const line = (path: string, hash = `SHA256:${sha(FILES[path]!)}`) => `'mirror+file:/etc/apt/apt-mirrors.txt${path}' ${path.split("/").at(-1)} ${FILES[path]!.length} ${hash}`;

let quick: ReturnType<typeof Bun.serve>, slow: ReturnType<typeof Bun.serve>, broken: ReturnType<typeof Bun.serve>;
let n = 0;
beforeAll(() => {
  const at = (r: Request) => FILES[new URL(r.url).pathname.replace(/^\/ubuntu/, "")];
  quick = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => { const b = at(r); return b === undefined ? new Response("no", { status: 404 }) : new Response(b as unknown as BodyInit); } });
  // Gives a hundred bytes every 100 ms: about 1 kB/s.
  slow = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 60, fetch: (r) => {
    const b = at(r)!;
    let i = 0;
    return new Response(new ReadableStream({ async pull(c) { if (i >= b.length) return c.close(); await Bun.sleep(100); c.enqueue(b.slice(i, i + 100)); i += 100; } }));
  } });
  broken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("another file") });
});
afterAll(() => { for (const s of [quick, slow, broken]) s?.stop(true); rmSync(tmp, { recursive: true, force: true }); });

async function run(mirrors: { url: URL }[], stdin: string): Promise<{ out: string; code: number; dir: string }> {
  const dir = join(tmp, `r${n++}`);
  mkdirSync(dir);
  const list = join(tmp, `m${n}`);
  writeFileSync(list, `# the image's list\n${mirrors.map((m, i) => `${m.url.origin}/ubuntu/\tpriority:${i + 1}`).join("\n")}\n`);
  const p = Bun.spawn(["bash", script, list, dir], { stdin: new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", APT_FETCH_SLOW_BYTES: "5000", APT_FETCH_SLOW_SECONDS: "1" } });
  const out = await new Response(p.stdout).text();
  return { out: out.trim(), code: await p.exited, dir };
}

describe("apt-fetch.sh", () => {
  test("a slow mirror is left for the next one, and the file is the one apt named", async () => {
    const [ffmpeg, a] = Object.keys(FILES) as [string, string];
    const r = await run([slow, quick], `${line(ffmpeg)}\n${line(a)}\n`);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^apt-fetch: 2 of 2 packages fetched in \d+ s \(\d left a slow or failing mirror for the next\)$/);
    expect(sha(readFileSync(join(r.dir, "ffmpeg_7_amd64.deb")))).toBe(sha(FILES[ffmpeg]!));
    // The name apt gives (an epoch's colon escaped) is the name in its archive folder.
    expect(existsSync(join(r.dir, "a++_1%3a2_all.deb"))).toBe(true);
  }, 20_000);

  test("a file whose hash is not the one apt named is never kept from that mirror", async () => {
    const ffmpeg = Object.keys(FILES)[0]!;
    const r = await run([broken, quick], `${line(ffmpeg)}\n`);
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 of 1 packages fetched");
    expect(sha(readFileSync(join(r.dir, "ffmpeg_7_amd64.deb")))).toBe(sha(FILES[ffmpeg]!));
  }, 20_000);

  test("a line with no SHA-256 or SHA-512, and one that is not the Ubuntu archive's, are left to apt; nothing to fetch says nothing", async () => {
    const ffmpeg = Object.keys(FILES)[0]!;
    const r = await run([quick], `${line(ffmpeg, "MD5Sum:0123")}\n'file:/home/x/moss.deb' moss_1_amd64.deb 5 SHA256:00\nReading package lists...\n`);
    expect(r).toMatchObject({ code: 0, out: "" });
    expect(existsSync(join(r.dir, "ffmpeg_7_amd64.deb"))).toBe(false);
  });

  test("apt-retry.sh runs it before an install, and never lets it fail one", () => {
    const text = readFileSync(join(import.meta.dir, "apt-retry.sh"), "utf8");
    expect(text).toContain('[ "$verb" = install ] && prefetch "$@"');
    expect(text).toMatch(/--print-uris "\$@" 2>\/dev\/null \| bash "\$here\/apt-fetch\.sh" \/etc\/apt\/apt-mirrors\.txt \/var\/cache\/apt\/archives \|\| true/);
  });
});
