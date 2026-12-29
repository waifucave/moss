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
    check(editor, resolve(dir, `${editor}-cli${process.platform === "win32" ? ".exe" : ""}`));
    console.log(`[check] ${editor}'s program does what MOSS asks of it`);
  } catch (e) {
    console.error(`[check] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
