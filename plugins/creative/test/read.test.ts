// "Recognize text" in the PDF panel through the computer's own reader: the engine's half (host/read.ts) and what the editor finds in its page (client/reader.ts).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { named, systemReader, type HostReads } from "../client/reader";
import { servePanel } from "../host/index";
import { PageReader, PICTURE_MAX, programIn, readerHere, type ReadRun } from "../host/read";

const LINES = [[["Größere", 10, 20, 90, 40, 100], ["Äpfel", 100, 20, 150, 40, 100]]];
const said = (args: readonly string[]): string => (args[0] === "languages" ? JSON.stringify({ languages: ["en-US", "de-DE", "zh-Hans", "zh-Hant", "; rm"], preferred: "de-DE" }) : JSON.stringify({ language: "de-DE", lines: LINES }));
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1]);

describe("the engine's half", () => {
  test("says what the computer reads, and nothing where it has no reader", async () => {
    expect(await new PageReader(async (a) => said(a), () => true).about()).toEqual({ languages: ["en-US", "de-DE", "zh-Hans", "zh-Hant"], preferred: "de-DE" });
    expect(await new PageReader(async (a) => said(a), () => false).about()).toBeUndefined();
    expect(await new PageReader(async () => JSON.stringify({ languages: [], preferred: "" }), () => true).about()).toBeUndefined();
    // One that is there and didn't answer is no computer without one.
    await expect(new PageReader(async () => "", () => true).about()).rejects.toThrow("didn't answer");
  });

  test("gives the page to the program as its input, with the language only when one was chosen", async () => {
    const asked: { args: readonly string[]; input?: Uint8Array }[] = [];
    const run: ReadRun = async (args, input) => { asked.push({ args, ...(input ? { input } : {}) }); return said(args); };
    const r = new PageReader(run, () => true);
    expect(JSON.parse(await r.page(1, jpeg, undefined))).toEqual(LINES);
    await r.page(2, jpeg, "de-DE");
    await r.page(3, jpeg, "--output /tmp/x");
    expect(asked.map((a) => a.args)).toEqual([["page"], ["page", "--language", "de-DE"], ["page"]]);
    expect(asked[0]!.input).toEqual(jpeg);
  });

  test("a page that can't be read says why, and no page or one too large is refused", async () => {
    const r = new PageReader(async () => JSON.stringify({ error: "macOS couldn't read the page" }), () => true);
    await expect(r.page(1, jpeg, undefined)).rejects.toThrow("macOS couldn't read the page");
    await expect(r.page(1, undefined, undefined)).rejects.toThrow("no page came to read");
    await expect(r.page(1, new Uint8Array(PICTURE_MAX + 1), undefined)).rejects.toThrow("too large");
    await expect(new PageReader(async () => "", () => true).page(1, jpeg, undefined)).rejects.toThrow("took too long");
  });

  test("Cancel and the panel's closing end the program", async () => {
    const ended: string[] = [];
    const run: ReadRun = (args, _i, signal) => new Promise((done) => signal.addEventListener("abort", () => { ended.push(args[0]!); done(""); }));
    const r = new PageReader(run, () => true);
    const [a, b] = [r.page(1, jpeg, undefined), r.page(2, jpeg, undefined)];
    r.stop(1);
    await expect(a).rejects.toThrow("cancelled");
    expect(ended).toHaveLength(1);
    r.close();
    await expect(b).rejects.toThrow("cancelled");
    expect(ended).toHaveLength(2);
  });

  test("the program's home is a folder of the plugin's own, where macOS keeps its prepared reader", async () => {
    const folder = mkdtempSync(join(tmpdir(), "creative-read-"));
    try {
      const run = programIn(folder, { command: (args) => [process.execPath, ...args], env: () => ({}) });
      // No signal: this suite's stand-in browser puts its own AbortSignal in the place of Bun's, which a program doesn't take.
      const homes = await run(["-e", "console.log(JSON.stringify([process.env.HOME, process.env.CFFIXED_USER_HOME]))"], undefined, undefined as never, 1000);
      expect(JSON.parse(homes)).toEqual([join(folder, "reader"), join(folder, "reader")]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("on Windows its own PowerShell runs the plugin's script, asked through one variable", () => {
    const w = readerHere("win32", { SystemRoot: "D:\\Win" })!;
    const command = w.command(["languages"]);
    expect(command[0]).toBe("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(existsSync(command.at(-1)!)).toBe(true);
    expect([w.env(["languages"]).MOSS_READ, w.env(["page", "--language", "de-DE"]).MOSS_READ]).toEqual(["languages", "page de-DE"]);
  });

  test("on Linux Tesseract reads, where the person has it, and there is no reader where he hasn't", () => {
    expect(readerHere("linux", {}, () => null)).toBeUndefined();
    const t = readerHere("linux", { LANG: "de_AT.UTF-8" }, () => "/usr/bin/tesseract")!;
    const listed = 'List of available languages in "/usr/share/tesseract-ocr/5/tessdata/" (5):\nchi_sim\neng\ndeu\nfra\nosd\n';
    expect(JSON.parse(t.answer!(["languages"], listed))).toEqual({ languages: ["deu", "eng", "zh-Hans", "fra"], preferred: "deu" });
    expect(t.command(["page", "--language", "zh-Hans"])).toEqual(["/usr/bin/tesseract", "stdin", "stdout", "-l", "chi_sim", "--psm", "3", "tsv"]);
    const head = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n";
    const rows = "4\t1\t1\t1\t1\t0\t10\t20\t90\t20\t-1\t\n5\t1\t1\t1\t1\t1\t10\t20\t40\t20\t96.5\tGrößere\n5\t1\t1\t1\t1\t2\t60\t20\t40\t20\t91\tÄpfel\n5\t1\t1\t1\t2\t1\t10\t50\t40\t20\t80\tMüller\n";
    expect(JSON.parse(t.answer!(["page"], head + rows))).toEqual({ lines: [[["Größere", 10, 20, 50, 40, 96.5], ["Äpfel", 60, 20, 100, 40, 91]], [["Müller", 10, 50, 50, 70, 80]]] });
  });

  test("only the PDF panel is answered", async () => {
    const panel = async (app: string) => {
      let hear: ((msg: unknown, bytes?: Uint8Array, reply?: unknown) => Promise<void>) | undefined;
      servePanel({ meta: { app }, on: (h: never) => { hear = h; return () => undefined; }, onClose: () => () => undefined } as never, () => { throw new Error("no files here"); }, undefined, new PageReader(async (a) => said(a), () => true));
      const answers: unknown[] = [];
      const reply = Object.assign(async (m: unknown) => void answers.push(m), { fail: async (t: string) => void answers.push({ failed: t }) });
      await hear!({ op: "read-about" }, undefined, reply);
      await hear!({ op: "read-page", id: 1 }, jpeg, reply);
      return answers;
    };
    expect(await panel("pdfcraft")).toEqual([{ reads: { languages: ["en-US", "de-DE", "zh-Hans", "zh-Hant"], preferred: "de-DE" } }, { lines: JSON.stringify(LINES) }]);
    expect(await panel("vectorcraft")).toEqual([]);
  });
});

describe("what the editor finds in its page", () => {
  const picture = async () => jpeg;
  const host = (o: Partial<HostReads> = {}): HostReads => ({ about: async () => ({ languages: ["de-DE", "pt-BR", "zh-Hans", "zh-Hant"], preferred: "de-DE" }), read: async () => JSON.stringify(LINES), stop: () => undefined, ...o });
  const page = { type: "page", id: 7, width: 2, height: 1, pixels: new Uint8Array(8) };

  test("languages by their names, with the country or script only where it tells two apart", () => {
    const names = named(["en-US", "de-DE", "zh-Hans", "zh-Hant"], "en");
    expect(names.slice(0, 2)).toEqual([["en-US", "English"], ["de-DE", "German"]]);
    // Browsers word these two differently ("Simplified Chinese", "Chinese, Simplified").
    expect(names[2]![1]).toMatch(/Simplified/);
    expect(names[3]![1]).toMatch(/Traditional/);
    expect(named(["fr-FR"], "fr")).toEqual([["fr-FR", "Français"]]);
  });

  test("a computer that didn't answer what it reads is asked again; one without a reader isn't", async () => {
    let asked = 0;
    const slow = systemReader(host({ about: async () => { if (++asked < 3) throw new Error("it didn't answer"); return { languages: ["de-DE"], preferred: "de-DE" }; } }), { locale: "en", againMs: 1 });
    expect([await slow.about(), asked]).toEqual([{ languages: [["de-DE", "German"]], preferred: "de-DE" }, 3]);
    asked = 0;
    expect([await systemReader(host({ about: async () => { asked++; return undefined; } }), { againMs: 1 }).about(), asked]).toEqual([undefined, 1]);
    asked = 0;
    await expect(systemReader(host({ about: async () => { asked++; throw new Error("it didn't answer"); } }), { againMs: 1 }).about()).rejects.toThrow("didn't answer");
    expect(asked).toBe(6);
  });

  test("a page goes in as a message and its lines come back as one, credited to the page's own id", async () => {
    const asked: unknown[] = [];
    const port = systemReader(host({ read: async (_id, p, l) => { asked.push([p, l]); return JSON.stringify(LINES); } }), { picture }).open();
    const answer = new Promise((r) => { port.onmessage = (e) => r(e.data); });
    port.postMessage({ ...page, language: "auto" });
    expect(await answer).toEqual({ type: "lines", id: 7, lines: JSON.stringify(LINES) });
    expect(asked).toEqual([[jpeg, undefined]]);
  });

  test("what went wrong comes back for that page, and Cancel reaches the engine", async () => {
    const stopped: number[] = [];
    const port = systemReader(host({ read: () => new Promise(() => undefined), stop: (id) => void stopped.push(id) }), { picture }).open();
    port.postMessage(page);
    await new Promise((r) => setTimeout(r, 5));
    port.postMessage({ type: "stop" });
    expect(stopped).toEqual([1]);
    const answer = new Promise((r) => { port.onmessage = (e) => r(e.data); });
    port.postMessage({ ...page, id: 8, pixels: new Uint8Array(4) });
    expect(await answer).toEqual({ type: "failed", id: 8, error: "the pixels don't match the page" });
  });
});
