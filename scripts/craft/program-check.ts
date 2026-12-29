// A staged command-line program (stage-cli.ts) does what MOSS's bots ask of it, on the system it was built for: the calls are
// the ones plugins/office/host/headless.ts and plugins/creative/host/photo.ts make, on files made here. Runs on the build's runner.
//
//   bun scripts/craft/program-check.ts --editor <id> --dir <staged folder>
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** One call: its arguments, what its answer must hold, the file it makes and how that file begins. */
export interface Call { args: string[]; says?: string; makes?: string; begins?: string }

const cmd = (id: string, params: unknown): string => `${id}=${JSON.stringify(params)}`;

/** What each program is asked, in order, in one folder. */
export const CALLS: Readonly<Record<string, readonly Call[]>> = {
  gridcraft: [
    { args: ["run", "--cmd", cmd("cell.set", { cell: "A1", input: "見積もり" }), "--out", "doc.xlsx"], makes: "doc.xlsx", begins: "PK" },
    { args: ["run", "--in", "doc.xlsx", "--cmd", cmd("cell.set", { cell: "A2", input: "42" }), "--out", "next.xlsx"], makes: "next.xlsx", begins: "PK" },
    { args: ["info", "--json", "next.xlsx"], says: "{" },
    { args: ["convert", "next.xlsx", "copy.pdf"], makes: "copy.pdf", begins: "%PDF-" },
    { args: ["commands"], says: "cell.set" },
  ],
  wordcraft: [
    { args: ["run", "--cmd", cmd("edit.pasteText", { text: "Estimate 見積もり" }), "--save", "doc.docx"], makes: "doc.docx", begins: "PK" },
    { args: ["run", "--file", "doc.docx", "--author", "MOSS", "--cmd", cmd("edit.pasteText", { text: "42 " }), "--save", "next.docx"], makes: "next.docx", begins: "PK" },
    { args: ["inspect", "next.docx"], says: "見積もり" },
    // Every character is drawn, on a computer that may have no Japanese font of its own.
    { args: ["convert", "next.docx", "copy.pdf", "--strict"], makes: "copy.pdf", begins: "%PDF-" },
    { args: ["commands"], says: "edit.pasteText" },
  ],
  deckcraft: [
    { args: ["run", "--cmd", cmd("slide.new", { layout: "titleOnly", title: "Estimate 見積もり" }), "--save", "doc.pptx"], makes: "doc.pptx", begins: "PK" },
    { args: ["run", "--in", "doc.pptx", "--cmd", cmd("slide.new", { layout: "titleOnly", title: "42" }), "--save", "next.pptx"], makes: "next.pptx", begins: "PK" },
    { args: ["info", "next.pptx"], says: "見積もり" },
    { args: ["convert", "next.pptx", "copy.pdf"], makes: "copy.pdf", begins: "%PDF-" },
    { args: ["commands"], says: "slide.new" },
  ],
  photocraft: [
    { args: ["run", "--new", JSON.stringify({ width: 64, height: 48 }), "--cmd", "image.adjustments.invert", "--out", "doc.png"], makes: "doc.png", begins: "\u0089PNG" },
    { args: ["run", "doc.png", "--cmd", "image.adjustments.invert", "--out", "next.pcraft"], makes: "next.pcraft" },
    { args: ["info", "next.pcraft"], says: "layers" },
    { args: ["convert", "next.pcraft", "copy.psd"], makes: "copy.psd", begins: "8BPS" },
    { args: ["convert", "next.pcraft", "copy.jpg"], makes: "copy.jpg", begins: "\u00ff\u00d8" },
    { args: ["commands"], says: "image.adjustments.invert" },
  ],
};

/** Japanese as each program draws it: the calls that put one text on a page or a picture and end with it in `out.png`. */
export const DRAWS: Readonly<Record<string, (text: string) => string[][]>> = {
  wordcraft: (text) => [["run", "--cmd", cmd("edit.pasteText", { text }), "--save", "one.docx"], ["render", "one.docx", "out.png", "--strict"]],
  deckcraft: (text) => [["run", "--cmd", cmd("slide.new", { layout: "titleOnly", title: text }), "--export", "out.png"]],
  photocraft: (text) => [["run", "--new", JSON.stringify({ width: 96, height: 96 }), "--cmd", "type.create", "--params", JSON.stringify({ text, x: 16, y: 64, size: 48 }), "--out", "out.png"]],
};

/** Kanji, hiragana and katakana, and a space for a page with nothing on it. */
export const JAPANESE = [..."見積春東あのカタ "];

/** A PNG's picture without what is written beside it (its IDAT chunks). */
export function pixelsOf(png: Uint8Array): string {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength), hash = new Bun.CryptoHasher("sha256");
  for (let at = 8; at + 8 <= png.length; at += 12 + v.getUint32(at))
    if (Buffer.from(png.subarray(at + 4, at + 8)).toString("latin1") === "IDAT") hash.update(png.subarray(at + 8, at + 8 + v.getUint32(at)));
  return hash.digest("hex");
}

/** The texts drawn as another one is: a character no font has is the same empty box each time. */
export function alike(drawn: ReadonlyMap<string, string>): string[] {
  const by = new Map<string, string[]>();
  for (const [text, pixels] of drawn) by.set(pixels, [...(by.get(pixels) ?? []), text]);
  return [...by.values()].filter((l) => l.length > 1).map((l) => l.map((t) => (t === " " ? "nothing" : t)).join(" = "));
}

/** Draws every character of JAPANESE with the program; throws when two come out the same, or one comes out as nothing. */
export function checkJapanese(editor: string, exe: string, log: (line: string) => void = console.log): void {
  const draw = DRAWS[editor];
  if (draw === undefined) return;
  const dir = mkdtempSync(join(tmpdir(), "moss-japanese-")), drawn = new Map<string, string>();
  try {
    for (const text of JAPANESE) {
      for (const args of draw(text)) {
        const r = Bun.spawnSync([exe, ...args], { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
        if (r.exitCode !== 0) throw new Error(`${args.join(" ")} ended with ${r.exitCode}: ${(r.stderr.toString() || r.stdout.toString()).trim().slice(0, 600)}`);
      }
      drawn.set(text, pixelsOf(readFileSync(join(dir, "out.png"))));
      rmSync(join(dir, "out.png"));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // On a computer with no Japanese font (the Linux runners), what is drawn comes from the program's own faces.
  const own = process.platform === "linux" ? Bun.spawnSync(["fc-list", ":lang=ja", "family"], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim() : "not asked";
  log(`[check] this computer's own Japanese fonts: ${own.replaceAll("\n", ", ") || "none"}`);
  const same = alike(drawn);
  if (same.length > 0) throw new Error(`Japanese isn't drawn: ${same.join("; ")} are the same picture`);
  log(`[check] ${editor} draws ${JAPANESE.filter((t) => t !== " ").join(" ")}, each its own picture`);
}

/** Makes every call of `editor` with the program at `exe`, in a folder of its own; throws at the first that isn't as it must be. */
export function check(editor: string, exe: string, log: (line: string) => void = console.log): void {
  const calls = CALLS[editor];
  if (calls === undefined) throw new Error(`nothing is asked of ${editor}`);
  const dir = mkdtempSync(join(tmpdir(), "moss-program-"));
  try {
    for (const call of calls) {
      const at = performance.now();
      const r = Bun.spawnSync([exe, ...call.args], { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const said = r.stdout.toString();
      if (r.exitCode !== 0) throw new Error(`${call.args.join(" ")} ended with ${r.exitCode}: ${(r.stderr.toString() || said).trim().slice(0, 600)}`);
      if (call.says !== undefined && !said.includes(call.says)) throw new Error(`${call.args.join(" ")} doesn't say ${call.says}: ${said.slice(0, 600)}`);
      let size = "";
      if (call.makes !== undefined) {
        const bytes = readFileSync(join(dir, call.makes));
        if (bytes.length === 0 || !bytes.toString("latin1").startsWith(call.begins ?? "")) throw new Error(`${call.args.join(" ")} made no .${call.makes.split(".").at(-1)} file`);
        size = `, ${bytes.length} bytes`;
      }
      log(`[check] ${call.args.slice(0, 2).join(" ")}: ${Math.round(performance.now() - at)} ms${size}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const flag = (n: string): string => process.argv[process.argv.indexOf(n) + 1] ?? "";
  const [editor, dir] = [flag("--editor"), flag("--dir")];
  try {
    const exe = resolve(dir, `${editor}-cli${process.platform === "win32" ? ".exe" : ""}`);
    check(editor, exe);
    checkJapanese(editor, exe);
    console.log(`[check] ${editor}'s program does what MOSS asks of it`);
  } catch (e) {
    console.error(`[check] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
