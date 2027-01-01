// A command that runs text nobody can read in it: what another program of the same line downloads or decodes, handed straight to a shell or an interpreter as
// its program (`curl … | sh`, `… | base64 -d | bash`, `bash <(wget …)`, `eval "$(curl …)"`, and the same inside `sh -c`). No model is asked about one: the
// person sees it on a card (`approvals/request-reviewer.ts`, `computers/node-parts.ts`).
//
// Only the program counts. What an interpreter's own script reads (`curl … | python3 -c '…'`, `… | node parse.js`), what a program that only reads gets
// (`… | jq .`), what goes into a file and what stands in quotes or in a here-document as text is not meant. Whatever this can't follow is no hit: the reviewer
// reads it as any other command.

/** In a word, where the shell puts what a command printed: text nobody can read, or any other. In a path's place: a `<(…)` of each kind. */
const UNREAD = "\uE000", PRINTED = "\uE001", UNREAD_FILE = "\uE002", FILE = "\uE003";
const MARKS = /[\uE000-\uE003]/g;
const MAX_LENGTH = 100_000, MAX_DEPTH = 12;

/** One program of a pipe. `input`: what its standard input is where the line says so; `toFile`: what it prints goes elsewhere. */
interface Stage { words: string[]; group?: Line; input?: { file: string } | { text: string }; toFile: boolean }
type Line = Stage[][];

/** Something this reader doesn't follow: no hit. */
const lost = (): Error => new Error("not followed");

/** Reads a command line into its pipes. Every command inside it (`$(…)`, `<(…)`, a group) is judged as it is read: `hit` says that one of them runs such text. */
class Reader {
  hit = false;
  #i = 0;
  readonly #heres: { end: string; literal: boolean; tabs: boolean; stage: Stage }[] = [];
  constructor(readonly s: string, readonly depth: number) { if (depth > MAX_DEPTH) throw lost(); }

  /** Up to the end of the text, or to the `)` or `}` that ends this group. */
  line(end?: ")" | "}"): Line {
    const line: Line = [[]];
    let stage: Stage = { words: [], toFile: false };
    const endStage = (): void => { if (stage.words.length > 0 || stage.group !== undefined || stage.input !== undefined) line.at(-1)!.push(stage); stage = { words: [], toFile: false }; };
    const s = this.s;
    /** Right behind a `|`: the next line goes on with the pipe. */
    let piping = false;
    for (;;) {
      const c = s[this.#i];
      if (c === undefined) {
        if (end !== undefined) throw lost();
        endStage();
        return line;
      }
      const two = s.slice(this.#i, this.#i + 2), fresh = stage.words.length === 0 && stage.group === undefined;
      if (c === " " || c === "\t" || two === "\\\n") this.#i += c === "\\" ? 2 : 1;
      else if (c === "#") { while (this.#i < s.length && s[this.#i] !== "\n") this.#i++; }
      else if (c === "\n") { this.#i++; if (!piping || !fresh) { endStage(); line.push([]); } this.#documents(); }
      else if (c === ";" || two === "&&" || two === "||") { this.#i += c === ";" ? 1 : 2; endStage(); line.push([]); piping = false; }
      else if (c === "|") { this.#i += two === "|&" ? 2 : 1; endStage(); piping = true; }
      else if (two === "&>") { this.#i += s[this.#i + 2] === ">" ? 3 : 2; this.#spaces(); this.#word(); stage.toFile = true; }
      else if (c === "&") { this.#i++; endStage(); line.push([]); }
      else if (c === ")") {
        this.#i++;
        endStage();
        if (end === ")") return line;
        line.push([]); // a case's pattern
      } else if (c === "(" && fresh) {
        if (s[this.#i + 1] === "(") throw lost();
        this.#i++;
        stage.group = this.line(")");
      } else if (c === "(") throw lost();
      else if (c === "{" && fresh && /\s/.test(s[this.#i + 1] ?? "")) { this.#i++; stage.group = this.line("}"); }
      else if (c === "}" && fresh && end === "}") { this.#i++; endStage(); return line; }
      else if ((c === "<" || c === ">") && s[this.#i + 1] !== "(") this.#redirect(stage, c === "<" ? 0 : 1);
      else {
        const fd = /^(\d)(?=[<>])/.exec(s.slice(this.#i, this.#i + 2));
        if (fd !== null) { this.#i++; this.#redirect(stage, Number(fd[1])); } else stage.words.push(this.#word());
      }
    }
  }

  #spaces(): void { while (this.s[this.#i] === " " || this.s[this.#i] === "\t") this.#i++; }

  #redirect(stage: Stage, fd: number): void {
    const op = /^(?:<<<|<<-|<<|<&|<>|<|>>|>\||>&|>)/.exec(this.s.slice(this.#i, this.#i + 3))![0];
    this.#i += op.length;
    this.#spaces();
    if (op === "<<" || op === "<<-") {
      const literal = /^(?:'|"|\\)/.test(this.s.slice(this.#i)), word = this.#word();
      this.#heres.push({ end: word, literal, tabs: op === "<<-", stage });
      return;
    }
    const to = this.#word();
    if (op.startsWith("<")) { if (fd === 0) stage.input = op === "<<<" ? { text: to } : { file: to }; }
    else if (fd === 1 && !/^(?:\d|-|\/dev\/(?:stdout|fd\/1))$/.test(to)) stage.toFile = true;
  }

  /** The here-documents named on the line that just ended. */
  #documents(): void {
    for (const h of this.#heres.splice(0)) {
      const body: string[] = [];
      for (;;) {
        if (this.#i >= this.s.length) break;
        const nl = this.s.indexOf("\n", this.#i), text = this.s.slice(this.#i, nl === -1 ? undefined : nl);
        this.#i = nl === -1 ? this.s.length : nl + 1;
        const plain = h.tabs ? text.replace(/^\t+/, "") : text;
        if (plain === h.end) break;
        body.push(plain);
      }
      h.stage.input = { text: h.literal ? body.join("\n") : this.#inside(body.join("\n")) };
    }
  }

  /** Text as the shell reads it between double quotes: only what a command prints is put in. */
  #inside(text: string): string {
    const inner = new Reader(text, this.depth + 1), out = inner.#quoted(undefined);
    this.hit ||= inner.hit;
    return out;
  }

  #quoted(end: '"' | undefined): string {
    let out = "";
    for (;;) {
      const c = this.s[this.#i];
      if (c === undefined) { if (end !== undefined) throw lost(); return out; }
      if (c === end) { this.#i++; return out; }
      if (c === "\\") { const n = this.s[this.#i + 1] ?? ""; out += n === "\n" ? "" : /["\\$`]/.test(n) ? n : c + n; this.#i += 2; }
      else if (c === "$" || c === "`") out += this.#dollar();
      else { out += c; this.#i++; }
    }
  }

  /** A word, its quotes taken off. */
  #word(): string {
    let out = "";
    for (;;) {
      const c = this.s[this.#i];
      if (c === undefined || /[ \t\n;|&)]/.test(c)) return out;
      if (c === "'" || (c === "$" && this.s[this.#i + 1] === "'")) {
        const ansi = c === "$";
        this.#i += ansi ? 2 : 1;
        for (; this.s[this.#i] !== "'"; this.#i++) {
          if (this.s[this.#i] === undefined) throw lost();
          if (ansi && this.s[this.#i] === "\\") out += this.s[this.#i++];
          out += this.s[this.#i] ?? "";
        }
        this.#i++;
      } else if (c === '"') { this.#i++; out += this.#quoted('"'); }
      else if (c === "\\") { if (this.s[this.#i + 1] !== "\n") out += this.s[this.#i + 1] ?? ""; this.#i += 2; }
      else if (c === "$" || c === "`") out += this.#dollar();
      else if ((c === "<" || c === ">") && this.s[this.#i + 1] === "(") {
        this.#i += 2;
        const unread = this.#judged(this.line(")"));
        out += c === "<" && unread ? UNREAD_FILE : FILE;
      } else if (c === "<" || c === ">") return out;
      else { out += c; this.#i++; }
    }
  }

  /** `$name`, `${…}`, `$((…))`, `$(…)`, `` `…` ``. */
  #dollar(): string {
    const rest = this.s.slice(this.#i, this.#i + 200);
    if (rest.startsWith("`")) {
      const end = /^`((?:[^`\\]|\\[\s\S])*)`/.exec(this.s.slice(this.#i));
      if (end === null) throw lost();
      this.#i += end[0].length;
      const inner = new Reader(end[1]!.replace(/\\([`$\\])/g, "$1"), this.depth + 1), unread = inner.#judged(inner.line());
      this.hit ||= inner.hit;
      return unread ? UNREAD : PRINTED;
    }
    if (rest.startsWith("$((")) {
      const end = this.s.indexOf("))", this.#i);
      if (end === -1) throw lost();
      this.#i = end + 2;
      return PRINTED;
    }
    if (rest.startsWith("$(")) { this.#i += 2; return this.#judged(this.line(")")) ? UNREAD : PRINTED; }
    const name = /^\$(?:\{([^{}]*)\}|([A-Za-z_]\w*|[?#$!@*\d-]))/.exec(rest);
    if (name === null) { this.#i++; return "$"; }
    this.#i += name[0].length;
    return (name[1] ?? name[2]) === "SHELL" ? "sh" : PRINTED;
  }

  /** Whether a line prints text nobody can read; `hit` when it runs such text itself. */
  #judged(line: Line): boolean {
    const r = judge(line, false, this.depth);
    this.hit ||= r.hit;
    return r.prints;
  }
}

/** Words that may stand in front of a program and leave it the one that runs, with those of their options that take a word of their own. */
const AHEAD: Readonly<Record<string, string>> = {
  sudo: "-u -g -h -p -C -T -R -D", doas: "-u -C", env: "-u -C", nohup: "", time: "", nice: "-n", exec: "-a", command: "", builtin: "", timeout: "-s -k", stdbuf: "-i -o -e", caffeinate: "-t -w", setsid: "", arch: "-arch",
  if: "", then: "", elif: "", else: "", while: "", until: "", do: "", "!": "",
};
const base = (w: string): string => w.slice(w.lastIndexOf("/") + 1);

/** A stage's own program and what it is given. */
function program(words: readonly string[]): string[] {
  let i = 0;
  for (;;) {
    while (/^[A-Za-z_]\w*\+?=/.test(words[i] ?? "")) i++;
    const name = base(words[i] ?? ""), takes = Object.hasOwn(AHEAD, name) ? AHEAD[name]!.split(" ") : undefined;
    if (takes === undefined || (name === "command" && /^-[vV]$/.test(words[i + 1] ?? ""))) return words.slice(i);
    for (i++; (words[i] ?? "").startsWith("-"); i++) if (takes.includes(words[i]!)) i++;
    if (name === "timeout") i++;
  }
}

/** Whether a short option's letter is among the words, alone or with others (`-dc`), or a long one. */
const has = (args: readonly string[], letters: string, ...long: string[]): boolean => args.some((a) => (/^-[A-Za-z]+$/.test(a) && [...letters].some((l) => a.includes(l))) || long.includes(a));

/** Curl's short options that take a word. */
const CURL_TAKES = "oHXdubAceFTwmrxCDEKPQtUyYz";
/** Whether curl writes what it gets into a file. */
function curlToFile(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!, out = a === "--output" ? args[++i] : a.startsWith("--output=") ? a.slice(9) : undefined;
    if (out !== undefined) return out !== "-";
    if (a === "--remote-name" || a === "--remote-name-all") return true;
    if (!/^-[^-]/.test(a)) continue;
    for (let j = 1; j < a.length; j++) {
      if (a[j] === "O") return true;
      if (!CURL_TAKES.includes(a[j]!)) continue;
      const value = a.slice(j + 1) || args[++i];
      if (a[j] === "o") return value !== "-";
      break;
    }
  }
  return false;
}

/** Whether a program prints what it downloads or decodes. */
function fetches(name: string, args: readonly string[]): boolean {
  switch (name) {
    case "curl": return !curlToFile(args);
    case "wget": {
      const at = args.findIndex((a) => /^-[A-Za-z]*O/.test(a) || a.startsWith("--output-document"));
      if (at === -1) return true;
      const to = args[at]!.replace(/^(?:-[A-Za-z]*?O|--output-document=?)/, "") || args[at + 1];
      return to === "-";
    }
    case "base64": case "gbase64": case "base32": case "basenc": return has(args, "dD", "--decode");
    case "xxd": return has(args, "r", "-revert");
    case "openssl": return args.includes("-d") && !args.includes("-out");
    case "gunzip": case "zcat": case "gzcat": case "bunzip2": case "bzcat": case "unxz": case "xzcat": case "unzstd": case "zstdcat": return true;
    case "gzip": case "bzip2": case "xz": case "zstd": return has(args, "d", "--decompress", "--uncompress");
    default: return false;
  }
}

const SHELL = /^(?:ba|z|da|k|fi)?sh$/;
/** An interpreter: the option behind which its program stands, the options that name a program otherwise, and those that take a word. */
interface Interpreter { code: RegExp; other?: RegExp; takes: string }
function interpreter(name: string): Interpreter | undefined {
  if (SHELL.test(name)) return { code: /^-[A-Za-z]*c[A-Za-z]*$/, takes: "-o +o -O +O --rcfile --init-file" };
  if (/^(?:python|pypy)[\d.]*$/.test(name)) return { code: /^-[A-Za-z]*c$/, other: /^-[A-Za-z]*m/, takes: "-W -X" };
  if (name === "node") return { code: /^(?:-e|-p|-pe|--eval|--print)$/, other: /^--(?:eval|print)=/, takes: "-r --require --import --loader -C" };
  if (name === "osascript") return { code: /^-e$/, takes: "-l -s" };
  if (name === "ruby" || name === "perl") return { code: /^-(?![IMmr])[A-Za-z0-9]*[eE]$/, takes: "-I -r" };
  if (name === "php") return { code: /^-r$/, other: /^-f/, takes: "-d -c" };
  return undefined;
}
const STDIN = /^(?:-|\/dev\/(?:stdin|fd\/0))$/;

interface Judged { hit: boolean; prints: boolean }

/** A shell's own program text, judged as a line of its own. */
function shellText(text: string, unreadInput: boolean, depth: number): boolean {
  const r = new Reader(text, depth + 1), line = r.line();
  return judge(line, unreadInput, depth + 1).hit || r.hit;
}

/** `unread`: whether what comes in is text nobody can read. */
function judgeStage(stage: Stage, piped: boolean, depth: number): Judged {
  const given = stage.input, unread = given === undefined ? piped : "file" in given ? given.file === UNREAD_FILE || (piped && STDIN.test(given.file)) : given.text.trimStart().startsWith(UNREAD);
  if (stage.group !== undefined) { const r = judge(stage.group, unread, depth); return { hit: r.hit, prints: r.prints && !stage.toFile }; }
  const [word = "", ...args] = program(stage.words), name = base(word);
  // What a command printed stands where a program's name does.
  if (word.startsWith(UNREAD)) return { hit: true, prints: false };
  let hit = false;
  const kind = interpreter(name);
  if (name === "eval") hit = shellText(args.join(" "), unread, depth);
  else if (name === "source" || name === ".") hit = args[0] === UNREAD_FILE || (unread && STDIN.test(args[0] ?? ""));
  else if (kind !== undefined) {
    const shell = SHELL.test(name), takes = kind.takes.split(" ");
    let code = false, file: string | undefined, i = 0;
    for (; i < args.length; i++) {
      const a = args[i]!;
      if (kind.code.test(a)) {
        code = true;
        if (shell) continue; // (its text is the first word that is no option)
        hit ||= (args[++i] ?? "").startsWith(UNREAD);
      } else if (kind.other?.test(a)) { code = true; break; }
      else if (takes.includes(a) || (shell && /^[-+][A-Za-z]*o$/.test(a))) i++;
      else if (STDIN.test(a) || !/^[-+]/.test(a)) { file = a; break; }
      else if (shell && /^-[A-Za-z]*s/.test(a)) { file = "-"; break; }
    }
    if (shell && code) hit = file !== undefined && shellText(file, unread, depth);
    else if (!code && (file === undefined || STDIN.test(file))) hit = unread || (shell && given !== undefined && "text" in given && shellText(given.text, false, depth));
    else if (!code) hit = file === UNREAD_FILE;
  }
  const prints = !stage.toFile && (unread || fetches(name, args) || args.some((a) => a.includes(UNREAD) || a.includes(UNREAD_FILE)));
  return { hit, prints };
}

function judge(line: Line, input: boolean, depth: number): Judged {
  let hit = false, prints = false;
  for (const pipe of line) {
    let unread = input;
    for (const stage of pipe) { const r = judgeStage(stage, unread, depth); hit ||= r.hit; unread = r.prints; }
    prints ||= pipe.length > 0 && unread;
  }
  return { hit, prints };
}

/** Whether the command runs text that it downloads or decodes in the same step, so that nobody can read in it what will run. */
export function runsUnreadable(command: string): boolean {
  if (command.length > MAX_LENGTH) return false;
  try { return shellText(command.replace(MARKS, " "), false, 0); } catch { return false; }
}
