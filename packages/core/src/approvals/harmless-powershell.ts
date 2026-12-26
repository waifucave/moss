// The harmless commands of Windows PowerShell 5.1: `harmless-command.ts` for that shell, narrower. Only what plainly looks, written in plain words: a closed list
// of commands and their standard aliases, git's and gh's reading commands (the same as bash's), the folder a command moves to. The strict reader of
// `powershell-read-only.ts` splits the line, so a script block, a subexpression, a call, a redirection, a variable it doesn't know, a share or another
// provider's drive is never one. Whatever isn't known for certain goes to the reviewer.
import { win32 } from "node:path";
import { gitReads, ghReads, KEY_NAME } from "./harmless-command";
import { powerShellPipelines, strangePlace, writingParameter, type PowerShellWord } from "./powershell-read-only";

export interface PowerShellScope {
  /** Where the command starts, a full Windows path. */
  cwd: string;
  home: string;
  /** Whether a path holds a key or a sign-in, or the person's own read rules name it. */
  secret: (path: string) => boolean;
  /** Whether such a place may lie somewhere below a folder: asked where a command goes through everything there. */
  holds: (folder: string) => boolean;
}

const names = (list: Readonly<Record<string, string>>): ReadonlyMap<string, string> =>
  new Map(Object.entries(list).flatMap(([name, aliases]) => [name, ...aliases.split(" ").filter(Boolean)].map((n) => [n.toLowerCase(), name])));
/** What a pipeline may begin with. */
export const LOOKS = names({
  "Get-ChildItem": "gci dir ls", "Get-Content": "gc cat type", "Select-String": "sls", "Get-Item": "gi", "Test-Path": "", "Resolve-Path": "rvpa", "Split-Path": "", "Join-Path": "", "Get-FileHash": "",
  "Get-Location": "gl pwd", "Get-Date": "", "Get-Process": "gps ps", "Get-Service": "gsv", "Get-Command": "gcm", "Get-Alias": "gal", "Write-Output": "echo write", "Write-Host": "",
});
/** What may stand behind a pipe: it shapes or searches what comes in. (A command that would open files by the names coming in is not one.) */
export const SHAPES = names({
  "Select-Object": "select", "Sort-Object": "sort", "Measure-Object": "measure", "Where-Object": "where ?", "Group-Object": "group", "Get-Unique": "gu", "Get-Member": "gm", "Format-Table": "ft", "Format-List": "fl",
  "Format-Wide": "fw", "Out-String": "", "Out-Null": "", "ConvertFrom-Json": "", "ConvertTo-Json": "", "Select-String": "sls",
});
const MOVES = new Set(["set-location", "cd", "chdir", "sl"]);
/** Programs that say who and where this is, and those asked for nothing but their version. */
const SAYS = new Set(["whoami", "hostname"]);
const VERSIONED = new Set(["git", "gh", "node", "npm", "pnpm", "yarn", "bun", "deno", "python", "py", "pip", "uv", "cargo", "rustc", "go", "dotnet", "java", "ruby", "php"]);
const PLAIN_ENV = /^\$env:(?:USERNAME|USERPROFILE|COMPUTERNAME|OS|PATH|TEMP|TMP|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|PSModulePath|ProgramFiles|SystemRoot)$/i;
const HOME_ENV = /^\$env:USERPROFILE(?=$|[\\/])/i;
const WILD = /[*?[]/;

class Judge {
  #cwd: string;
  constructor(readonly o: PowerShellScope) { this.#cwd = o.cwd; }

  #atHome(text: string): string { return text.replace(HOME_ENV, () => this.o.home).replace(/^~(?=$|[\\/])/, () => this.o.home); }

  /** A word's text as a full path; undefined where that isn't certain (a drive without its root, a short name). */
  #place(text: string): string | undefined {
    const t = this.#atHome(text);
    if (/^[A-Za-z]:(?![\\/])/.test(t) || /~\d/.test(t)) return undefined;
    return win32.resolve(this.#cwd, t);
  }

  /** Whether what a word may name (itself, or each part of a list) is known and holds no key, nor lies where the person's rules reach. */
  #open(text: string): boolean {
    return [text, ...text.split(",")].map((t) => t.trim()).filter((t) => t !== "").every((t) => {
      // Windows opens `name.` and `name:stream` as `name`.
      const plain = this.#atHome(t).replace(/^(..[^:]*):.*$/s, "$1").replace(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, "");
      const place = this.#place(plain);
      if (place === undefined || strangePlace(t) || KEY_NAME.test(plain.replaceAll("\\", "/")) || this.o.secret(place)) return false;
      const wild = plain.search(WILD);
      if (wild === -1) return true;
      const folder = this.#place(plain.slice(0, wild).replace(/[^\\/]*$/, "") || ".");
      return folder !== undefined && !this.o.holds(folder);
    });
  }

  /** A variable is known only as the home, or as `$true`, `$false`, `$null`. */
  #known(w: PowerShellWord): boolean { return !/\$env:/i.test(w.value) || (HOME_ENV.test(w.value) && !/\$env:/i.test(w.value.slice(1)) && !w.raw.includes("'")); }

  /** `searched`: what it lists is opened by a search behind it, as if it went through the folder itself. */
  #cmdlet(name: string, args: PowerShellWord[], searched = false): boolean {
    let deep = searched && name === "Get-ChildItem";
    const places: string[] = [];
    for (const a of args) {
      if ((name === "Write-Output" || name === "Write-Host") && PLAIN_ENV.test(a.value) && !a.raw.includes("'")) continue;
      if (!this.#known(a)) return false;
      if (a.raw === "--") continue;
      if (a.raw.startsWith("--")) return false;
      let text = a.value;
      if (/^-[A-Za-z]/.test(a.raw)) {
        const m = /^-([A-Za-z][A-Za-z0-9_]*)(:|$)/.exec(a.raw);
        if (m === null || writingParameter(m[1]!)) return false;
        const p = m[1]!.toLowerCase();
        // Another computer, or another account's sign-in.
        if (p === "cn" || "computername".startsWith(p) || "credential".startsWith(p)) return false;
        if (name === "Get-ChildItem" && (p === "s" || "recurse".startsWith(p) || "depth".startsWith(p))) deep = true;
        if (m[2] === "") continue;
        text = a.value.slice(p.length + 2);
      }
      if (!this.#open(text) || (name === "Get-Content" && WILD.test(text))) return false;
      places.push(text);
    }
    return !deep || [".", ...places].every((t) => { const p = this.#place(t); return p !== undefined && !this.o.holds(p); });
  }

  /** git or gh: the words as the program gets them. */
  #program(name: "git" | "gh", args: PowerShellWord[]): boolean {
    for (const a of args) {
      // PowerShell 5.1 hands these on in other pieces than they are written in.
      if (/\$env:/i.test(a.value) || a.raw.startsWith("--%") || /"|\s.*\\$/s.test(a.value) || (!a.quoted && a.value.split(",").slice(1).some((x) => x.startsWith("-")))) return false;
      if (strangePlace(a.value)) return false;
      if (a.value.startsWith("-")) continue;
      for (const t of [a.value, a.value.slice(a.value.indexOf(":") + 1)]) {
        if (KEY_NAME.test(t.replaceAll("\\", "/"))) return false;
        const p = this.#place(t);
        if (p !== undefined && this.o.secret(p)) return false;
      }
    }
    const t = args.map((a) => a.value);
    if (name === "gh") return ghReads(t);
    let at = 0;
    while (t[at] === "--no-pager" || t[at] === "-P" || (t[at] === "-C" && t[at + 1] !== undefined)) at += t[at] === "-C" ? 2 : 1;
    return t[at] !== undefined && gitReads(t[at]!, t.slice(at + 1));
  }

  #moves(args: PowerShellWord[]): boolean {
    const to = args.filter((a) => !/^-(?:Literal)?Path$/i.test(a.raw));
    if (to.length !== 1 || to[0]!.raw.startsWith("-") || /[*?[,+]/.test(to[0]!.value) || !this.#known(to[0]!) || !this.#open(to[0]!.value)) return false;
    this.#cwd = this.#place(to[0]!.value)!;
    return true;
  }

  pipeline(parts: PowerShellWord[][]): boolean {
    let parsed = false;
    return parts.every((ws, i) => {
      const [head, ...args] = ws as [PowerShellWord, ...PowerShellWord[]];
      if (head.quoted) return false;
      const word = head.value.toLowerCase();
      if (i > 0) {
        const name = SHAPES.get(word);
        // What was read from JSON can name a file for the search behind it to open.
        if (name === undefined || (name === "Select-String" && parsed)) return false;
        parsed ||= name === "ConvertFrom-Json";
        return this.#cmdlet(name, args);
      }
      if (MOVES.has(word)) return parts.length === 1 && this.#moves(args);
      if (SAYS.has(word)) return args.length === 0;
      if (VERSIONED.has(word) && args.length === 1 && /^(?:--version|-v|-V|-version)$/.test(args[0]!.raw)) return true;
      if (word === "git" || word === "gh") return this.#program(word, args);
      const name = LOOKS.get(word);
      return name !== undefined && this.#cmdlet(name, args, parts.slice(1).some((p) => SHAPES.get(p[0]!.value.toLowerCase()) === "Select-String"));
    });
  }
}

/** Whether a Windows PowerShell command plainly only looks. False is no verdict: the reviewer reads it. */
export function harmlessPowerShell(command: string, scope: PowerShellScope): boolean {
  if (!/^[A-Za-z]:[\\/]/.test(scope.cwd)) return false;
  const statements = powerShellPipelines(command);
  if (statements === undefined || statements.length > 64) return false;
  const judge = new Judge(scope);
  return statements.every((s) => judge.pipeline(s));
}
