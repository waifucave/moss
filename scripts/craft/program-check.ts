// A staged command-line program (stage-cli.ts) does what MOSS's bots ask of it, on the system it was built for: the calls are
// the ones plugins/office/host/headless.ts and plugins/creative/host/photo.ts make, on files made here. Runs on the build's runner.
//
//   bun scripts/craft/program-check.ts --editor <id> --dir <staged folder> [--pictures <folder>]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** One call: its arguments, what its answer must hold, the file it makes and how that file begins, and one it must leave as it is. */
export interface Call { args: string[]; says?: string; makes?: string; begins?: string; keeps?: string }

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
    // A copy of the open document at a path of its own: the picture it was opened from stays as it is.
    { args: ["run", "next.pcraft", "--cmd", "layer.new.layer", "--cmd", "file.saveACopy", "--params", JSON.stringify({ path: "kept.psd" })], makes: "kept.psd", begins: "8BPS", keeps: "next.pcraft" },
    { args: ["commands"], says: "image.adjustments.invert" },
  ],
};

/** One text on a page or a picture as each program draws it, ending with it in `out.png`: the program's own calls, or another
 *  program's (Sheets draws only a PDF, so the runner's `pdftoppm` makes the picture; it is asked on Linux alone). */
export const DRAWS: Readonly<Record<string, (text: string) => { with?: string; args: string[] }[]>> = {
  gridcraft: (text) => [{ args: ["run", "--cmd", cmd("cell.set", { cell: "A1", input: text }), "--out", "one.xlsx"] },
    // Sheets cuts a text at the edge of what is printed: a value further right leaves it room.
    { args: ["run", "--in", "one.xlsx", "--cmd", cmd("cell.set", { cell: "F1", input: "42" }), "--out", "wide.xlsx"] }, { args: ["convert", "wide.xlsx", "one.pdf"] },
    { with: "pdftoppm", args: ["-png", "-singlefile", "-r", "144", "-W", "1100", "-H", "260", "one.pdf", "out"] }],
  wordcraft: (text) => [{ args: ["run", "--cmd", cmd("edit.pasteText", { text }), "--save", "one.docx"] }, { args: ["render", "one.docx", "out.png"] }],
  deckcraft: (text) => [{ args: ["run", "--cmd", cmd("slide.new", { layout: "titleOnly", title: text }), "--export", "out.png"] }],
  photocraft: (text) => [{ args: ["run", "--new", JSON.stringify({ width: 1000, height: 160 }), "--cmd", "type.create", "--params", JSON.stringify({ text, x: 30, y: 96, size: 48 }), "--out", "out.png"] }],
};

/** The same text in the PDF Documents and Slides make, which they draw on their own way: a picture of its page, on Linux. */
const PAGES: typeof DRAWS = Object.fromEntries((["wordcraft", "deckcraft"] as const).map((editor) => [editor, (text) => [
  { args: editor === "wordcraft" ? ["run", "--cmd", cmd("edit.pasteText", { text }), "--save", "one.docx"] : ["run", "--cmd", cmd("slide.new", { layout: "titleOnly", title: text }), "--save", "one.pptx"] },
  { args: ["convert", editor === "wordcraft" ? "one.docx" : "one.pptx", "one.pdf"] },
  // A new deck begins with a slide of its own: the text is on the second.
  { with: "pdftoppm", args: ["-png", "-singlefile", "-r", "72", "-f", editor === "wordcraft" ? "1" : "2", "one.pdf", "out"] }]]));

/** Kanji, hiragana and katakana, and a space for a page with nothing on it. */
export const JAPANESE = [..."見積春東あのカタ "];
/** Emoji, for the programs that carry a face for them; Sheets leaves them out of its PDFs. */
export const EMOJI = [..."😀🎉🚀🐱🍎 "];
export const DRAWS_EMOJI: readonly string[] = ["wordcraft", "deckcraft", "photocraft"];
/** A place among the emoji that holds none: no face draws it, and a program leaves it out, as it would a newer emoji. */
export const NO_EMOJI = "\u{1FAFF}";
/** What the picture kept of each program says. */
export const SAMPLE = "見積書　春の予定　カタカナ　😀🎉🚀";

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

/** Draws every character of JAPANESE with the program (and of EMOJI); throws when two come out the same, or one as nothing.
 *  With `pictures`, SAMPLE is kept there as `<editor>.png` for a person to look at. */
export function checkDrawing(editor: string, exe: string, log: (line: string) => void = console.log, o: { pictures?: string; platform?: NodeJS.Platform } = {}): void {
  const draw = DRAWS[editor], linux = (o.platform ?? process.platform) === "linux";
  if (draw === undefined || (!linux && draw("").some((c) => c.with !== undefined))) return;
  const dir = mkdtempSync(join(tmpdir(), "moss-drawing-"));
  const drawn = (text: string, how = draw): Uint8Array => {
    for (const c of how(text)) {
      const r = Bun.spawnSync([c.with ?? exe, ...c.args], { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(`${c.args.join(" ")} ended with ${r.exitCode}: ${(r.stderr.toString() || r.stdout.toString()).trim().slice(0, 600)}`);
    }
    const png = readFileSync(join(dir, "out.png"));
    rmSync(join(dir, "out.png"));
    return png;
  };
  const same = (texts: readonly string[]): string[] => alike(new Map(texts.map((t) => [t, pixelsOf(drawn(t))])));
  try {
    // On a computer with no such font of its own (the Linux runners), what is drawn comes from the program's own faces.
    const own = (of: string): string => (linux ? Bun.spawnSync(["fc-list", of, "family"], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim().replaceAll("\n", ", ") || "none" : "not asked");
    log(`[check] this computer's own Japanese fonts: ${own(":lang=ja")}; emoji fonts: ${own(":charset=1f600")}`);
    for (const [what, texts, must] of [["Japanese", JAPANESE, true], ["emoji", EMOJI, DRAWS_EMOJI.includes(editor)]] as const) {
      const found = same(texts);
      // What isn't drawn is left out: the same picture for two texts, and not an empty page's, is a box.
      const boxes = found.filter((l) => !l.endsWith("= nothing"));
      if (boxes.length > 0 && !must) throw new Error(`${editor} draws a box for ${what} it has no face for: ${boxes.join("; ")}`);
      if (found.length > 0 && must) throw new Error(`${what} isn't drawn: ${found.join("; ")} are the same picture`);
      log(found.length > 0 ? `[check] ${editor} has no face for ${what}: ${found.join("; ")}` : `[check] ${editor} draws ${texts.filter((t) => t !== " ").join(" ")}, each its own picture`);
    }
    // Asked where the computer's own fonts are aside: another system may have a last resort of its own.
    if (linux) {
      for (const [where, how] of [["", draw], [" in a PDF", PAGES[editor]]] as const) {
        if (how === undefined) continue;
        const nothing = pixelsOf(drawn(" ", how));
        if (pixelsOf(drawn(NO_EMOJI, how)) !== nothing) throw new Error(`${editor} draws a box for an emoji no face has${where}`);
        if (DRAWS_EMOJI.includes(editor) && pixelsOf(drawn(EMOJI[0]!, how)) === nothing) throw new Error(`${editor} leaves out ${EMOJI[0]}${where}, which it has a face for`);
      }
      log(`[check] ${editor} leaves out an emoji no face has`);
    }
    if (o.pictures !== undefined) {
      mkdirSync(o.pictures, { recursive: true });
      writeFileSync(join(o.pictures, `${editor}.png`), drawn(SAMPLE));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Makes every call of `editor` with the program at `exe`, in a folder of its own; throws at the first that isn't as it must be. */
export function check(editor: string, exe: string, log: (line: string) => void = console.log): void {
  const calls = CALLS[editor];
  if (calls === undefined) throw new Error(`nothing is asked of ${editor}`);
  const dir = mkdtempSync(join(tmpdir(), "moss-program-"));
  try {
    for (const call of calls) {
      const held = call.keeps === undefined ? undefined : readFileSync(join(dir, call.keeps));
      const at = performance.now();
      const r = Bun.spawnSync([exe, ...call.args], { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const said = r.stdout.toString();
      if (r.exitCode !== 0) throw new Error(`${call.args.join(" ")} ended with ${r.exitCode}: ${(r.stderr.toString() || said).trim().slice(0, 600)}`);
      if (call.says !== undefined && !said.includes(call.says)) throw new Error(`${call.args.join(" ")} doesn't say ${call.says}: ${said.slice(0, 600)}`);
      if (held !== undefined && !held.equals(readFileSync(join(dir, call.keeps!)))) throw new Error(`${call.args.join(" ")} changed ${call.keeps}`);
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
    checkDrawing(editor, exe, console.log, process.argv.includes("--pictures") ? { pictures: resolve(flag("--pictures")) } : {});
    console.log(`[check] ${editor}'s program does what MOSS asks of it`);
  } catch (e) {
    console.error(`[check] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
