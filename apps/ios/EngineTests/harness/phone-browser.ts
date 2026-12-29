// The same OpenSky js rows on a real link in both phone apps, on both systems. The only other web server
// is a fixed sample page on the runner's loopback (adb reverse on Android). No external site or sign-in.
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { lateStartWords, stoodStill, webPrograms, type WebProgram } from "./web-start";

const page = (next: boolean) => `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbour walks</title>
<style>
:root {color-scheme:light dark; font:16px/1.5 system-ui; color:light-dark(#263b32,#e4eee6);background:light-dark(#f5f4ed,#1c2925)}
body {margin:0 auto;max-width:640px;padding:24px;min-height:1800px}
header {display:flex;align-items:center;justify-content:space-between;font-size:12px;letter-spacing:2px;text-transform:uppercase}
h1 {font:normal clamp(34px,6vw,48px)/1.1 Georgia,serif;margin:28px 0 8px}
p {margin:0 0 20px} svg {width:100%;border-radius:16px;display:block;margin:20px 0}
input,button {border-radius:24px;padding:12px 18px;font:inherit;border:1px solid currentColor}
input {width:45%;background:transparent;color:inherit} button {background:#335e4b;color:white;border:0}
article {border-top:1px solid #87978b;padding:14px 0;display:flex;justify-content:space-between}
</style>
<header>Field notes <span>Route 04</span></header>
${next ? `<h1>Saturday walk</h1><p>Harbour loop · 3.2 km · 45 min</p>
<svg viewBox="0 0 400 180" xmlns="http://www.w3.org/2000/svg">
<rect width="400" height="180" fill="#cadbcb"/>
<path fill="#9dbfb8" d="M0 125Q88 83 152 125T285 85T400 44V180H0Z"/>
<path stroke="#f8efd9" stroke-width="16" fill="none" d="M-5 41L112 91L222 -5M97 192L94 78L395 9M199 119L167 0"/>
<path fill="none" stroke="#35584a" stroke-width="5" stroke-dasharray="8 4" d="M41 88Q88 54 178 85T337 36L172 28Z"/>
<g fill="#35584a" stroke="white" stroke-width="3"><circle cx="41" cy="88" r="7"/><circle cx="172" cy="28" r="7"/><circle cx="337" cy="36" r="7"/></g></svg>
<article>Ferry landing <span>09:30</span></article><article>Market square <span>09:50</span></article>
<article>Old lighthouse <span>10:15</span></article>
<button id="save" onclick="this.id='saved';this.textContent='Saved'">Save walk</button>` :
`<h1>Plan a walk</h1><p>Pick a stop along the waterfront.</p><input id="stop" aria-label="Stop">
<button id="add" onclick="document.querySelector('output').textContent=document.querySelector('input').value;this.id='added'">Add stop</button><output></output>
<script>addEventListener('scroll', () => { if (scrollY > 0) document.body.dataset.scrolled = 'yes'; });</script>`}`;

type Phone = { device: string; online: boolean; browser?: boolean };
type Parts = { phones?: () => readonly Phone[]; attachments: { set(s: string, d: string): void; drop(s: string): void } };
type Broker = { cards(): { id: string; fields: unknown }[] };

export class PhoneBrowserHarness {
  readonly socket: string;
  private parts?: Parts;
  private running?: { session: string; step(name: string): Promise<void>; close(): Promise<void> };

  constructor(root: string) { this.socket = join(root, "sky", "builtin.sock"); }

  use(parts: Parts) { this.parts = parts; }

  async run(step: string, session: string, broker: Broker, approve: (card: string, answer: "approve") => Promise<void>,
            request: <T>(method: string, params?: unknown) => Promise<T>) {
    const phones = () => this.parts?.phones?.() ?? [];
    const ready = () => phones().find((p) => p.online && p.browser === true);
    if (step === "background" || step === "foreground" || step === "open" || step === "again") {
      const expected = step !== "background";
      for (const end = Date.now() + 15_000; !phones().some((p) => p.online) || !!ready() !== expected; ) {
        if (Date.now() > end) throw new Error("The phone browser did not reach " + step);
        await Bun.sleep(50);
      }
      if (step !== "open" && step !== "again") return true;
      this.parts!.attachments.set(session, ready()!.device);
      const server = Bun.serve({ hostname: "127.0.0.1", port: 8794,
        fetch: (req) => new Response(page(new URL(req.url).pathname === "/next"), { headers: { "content-type": "text/html; charset=utf-8" } }) });
      const child = Bun.spawn(["node", join(import.meta.dir, "browser-js.mjs"), session], {
        env: { PATH: process.env.PATH, OPENSKY_BUILTIN_SOCKET: this.socket },
        stdin: "pipe", stdout: "pipe", stderr: "inherit",
      });
      const lines = createInterface({ input: Readable.fromWeb(child.stdout) })[Symbol.asyncIterator]();
      this.running = {
        session,
        async step(name) {
          child.stdin.write(name + "\n");
          await child.stdin.flush();
          const answer = await lines.next();
          if (answer.done || answer.value !== "ok") throw new Error(answer.value ?? "OpenSky ended without an answer");
        },
        async close() {
          server.stop(true);
          child.stdin.end();
          await child.exited;
        },
      };
    }
    const running = this.running;
    if (!running || running.session !== session) throw new Error("No browser row started for this session");
    // The test person answers the normal website cards on the harness's own app connection.
    const seen = new Set<string>();
    const answering = setInterval(() => {
      for (const card of broker.cards()) {
        if (seen.has(card.id) || !JSON.stringify(card.fields).includes("Click and type on 127.0.0.1")) continue;
        seen.add(card.id);
        void approve(card.id, "approve");
      }
    }, 50);
    let ok = false;
    const looks: { stepS: number; programs: WebProgram[] }[] = [];
    let looking = process.platform === "darwin"; // (Android's web engine is in its emulator, out of sight here.)
    const began = Date.now(), took = () => `${((Date.now() - began) / 1_000).toFixed(1)} s`;
    // (Its own `ps` stands still with the Mac: the look after that says how long a program stood.)
    void (async () => {
      while (looking) {
        const ps = await new Response(Bun.spawn(["ps", "-Axo", "pid=,etime=,time=,ucomm="], { stdout: "pipe", stderr: "ignore" }).stdout).text().catch(() => "");
        looks.push({ stepS: (Date.now() - began) / 1_000, programs: webPrograms(ps) });
        await Bun.sleep(1_000);
      }
    })();
    try {
      // Touch and handback arrive over the phone link, independently of the test socket. Wait for the
      // real tab state in the engine before making a single attempt at the next act.
      if (step === "held" || step === "finish") {
        const held = step === "held";
        const phone = ready();
        if (!phone) throw new Error("The browser left the foreground");
        for (const end = Date.now() + 10_000; ; ) {
          const { tabs } = await request<{ tabs: { url: string; heldByUser: boolean }[] }>("browser.tabs", {});
          if (tabs.some((tab) => tab.url === "http://127.0.0.1:8794/next" && tab.heldByUser === held)) break;
          if (Date.now() > end) throw new Error("The engine did not see the phone's " + (held ? "hold" : "handback"));
          await Bun.sleep(50);
        }
      }
      await running.step(step);
      console.log("OpenSky js on the phone: " + step + " passed after " + took());
      ok = true;
      return true;
    } catch (e) {
      const words = e instanceof Error ? e.message : String(e), late = words.includes("timed out") ? stoodStill(looks) : undefined;
      throw new Error(`${late ? `${lateStartWords(late)}; ` : ""}${words} (${step}, after ${took()})`);
    } finally {
      looking = false;
      clearInterval(answering);
      if (step === "finish" || step === "again" || !ok) {
        this.running = undefined;
        this.parts!.attachments.drop(session);
        await running.close();
      }
    }
  }
}
