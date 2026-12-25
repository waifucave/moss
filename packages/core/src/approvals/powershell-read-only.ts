// The read-only rule for a PowerShell command on Windows: the equal of the bash rule (`fencedReadOnlyCommand`, which
// judges a fenced Bash call by the runtime's own `isReadOnlyShellCommand`), for MOSS's fenced PowerShell. It decides only
// whether a card is shown first: what the command can do is the fence's, and a command the rule passes runs under the
// same fence as one the person said yes to.
//
// A command passes only when it is read with certainty: every statement (joined by `;` or a new line) is a pipeline
// (joined by `|`) of commands from a closed list of read-only cmdlets and their standard aliases, or git's read-only
// subcommands as the bash rule has them (status, log, diff, the subcommand first, no `--output`), each given plain words.
// Anything else ASKS, as every PowerShell call did before:
//  - a character that makes PowerShell run or evaluate something, outside quotes: a script block `{ }`, a call operator
//    `&` (and `.` as a command), `( )` and `$( )` / `@( )` subexpressions, a splat `@`, a redirection `>` `>>` `2>` `<`,
//    a comment `#`; and anywhere, a backtick escape, a `$` other than a plain `$env:NAME`, `$true`, `$false` or `$null`;
//  - the quote and dash characters PowerShell reads as syntax besides the ASCII ones (‘ ’ “ ” – — and the like);
//  - a command not on the list (`Remove-Item`, `Set-*`, `New-*`, `Invoke-*`, `Start-*`, `iex`, `Out-File`, `ForEach-Object`,
//    `powershell`, a path to a script), a module-qualified name, a quoted command name;
//  - a parameter that writes a file or a variable, or that could abbreviate one (`-OutFile`, `-Out*`, `-OutVariable`,
//    `-ErrorVariable`, `-EncodedCommand`, `-o`, `-e` …): PowerShell takes any unambiguous prefix of a parameter's name;
//  - a provider path that is not the file system (`HKLM:`, `Env:`, `Cert:`, `Variable:` and the rest of 5.1's drives, and
//    any provider-qualified `Registry::…` path), and a network path (two slashes of either kind, `\??\`), the bash rule's
//    `namesNetworkPath` included by its caller;
//  - a text it can't read: an unterminated quote, an empty pipeline element, PowerShell 7's `&&` / `||`, `--%`, a control
//    character, a command longer than `POWERSHELL_READ_ONLY_MAX`.
// Names are compared case-insensitively, as PowerShell does; git's subcommand as git does (exactly).

/** The longest command the rule reads; a longer one asks. */
export const POWERSHELL_READ_ONLY_MAX = 10_000;

/** The read-only cmdlets and their standard aliases in Windows PowerShell 5.1, by lower-case name: listing, reading,
 *  searching, the location, testing and resolving a path, and shaping output (select, sort, measure, group, a simple
 *  Where-Object comparison, format, a string). `ForEach-Object` (`%`) is not one: `gci | % Delete` calls a method. */
const READ_ONLY_CMDLETS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["Get-ChildItem", ["gci", "dir", "ls"]],
  ["Get-Content", ["gc", "cat", "type"]],
  ["Select-String", ["sls"]],
  ["Get-Location", ["gl", "pwd"]],
  ["Test-Path", []],
  ["Get-Item", ["gi"]],
  ["Resolve-Path", ["rvpa"]],
  ["Split-Path", []],
  ["Join-Path", []],
  ["Get-FileHash", []],
  ["Select-Object", ["select"]],
  ["Sort-Object", ["sort"]],
  ["Measure-Object", ["measure"]],
  ["Where-Object", ["where", "?"]],
  ["Group-Object", ["group"]],
  ["Get-Unique", ["gu"]],
  ["Format-Table", ["ft"]],
  ["Format-List", ["fl"]],
  ["Format-Wide", ["fw"]],
  ["Out-String", []],
  ["Write-Output", ["echo", "write"]],
  ["Get-Date", []],
  ["ConvertFrom-Json", []],
  ["ConvertTo-Json", []],
];
export const POWERSHELL_READ_ONLY_COMMANDS: ReadonlyMap<string, string> = new Map(
  READ_ONLY_CMDLETS.flatMap(([name, aliases]): Array<[string, string]> => [[name.toLowerCase(), name], ...aliases.map((a): [string, string] => [a, name])]),
);

/** git's read-only subcommands, as the bash rule has them. */
const GIT_READ_ONLY = new Set(["status", "log", "diff"]);

/** Parameters that write a file or a variable (the common `-*Variable` and `-OutBuffer` ones, a cmdlet's `-OutFile`) or
 *  run an encoded command: a parameter that names one, or that could abbreviate one, asks. Their aliases, exactly. */
const WRITING_PARAMETERS = ["outfile", "outvariable", "outbuffer", "errorvariable", "warningvariable", "informationvariable", "pipelinevariable", "encodedcommand"];
const WRITING_PARAMETER_ALIASES = new Set(["ov", "ob", "ev", "wv", "iv", "pv", "ec", "enc"]);

/** The quote and dash characters PowerShell reads as its own syntax besides the ASCII ones, and the spaces it splits
 *  words on besides a space and a tab. */
const LOOKALIKES = /[\u2013\u2014\u2015\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u0085\u00a0\u1680\u180e\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]/;
/** A `$` the rule reads: an environment variable's value, or a constant; never followed by a member, an index or a call. */
const PLAIN_VARIABLE = /\$(?:env:[A-Za-z_][A-Za-z0-9_]*|true|false|null)(?![A-Za-z0-9_.[(:{])/iy;
/** Outside quotes, what makes PowerShell run or evaluate something (or a comment). */
const UNQUOTED_REFUSED = new Set(["`", "@", "(", ")", "{", "}", "&", "<", ">", "#"]);

export interface PowerShellWord { raw: string; value: string; quoted: boolean }
type Word = PowerShellWord;

/** The command as statements of pipelines of words, or null when it holds anything the rule can't read with certainty. */
function readPipelines(command: string): Word[][][] | null {
  const statements: Word[][][] = [];
  let segments: Word[][] = [];
  let words: Word[] = [];
  let raw = "", value = "", quoted = false, inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = () => { if (inWord) words.push({ raw, value, quoted }); raw = ""; value = ""; quoted = false; inWord = false; };
  const endSegment = (): boolean => { endWord(); if (words.length === 0) return false; segments.push(words); words = []; return true; };
  const endStatement = (): boolean => {
    endWord();
    if (words.length === 0 && segments.length === 0) return true; // an empty statement (`gci;`)
    if (!endSegment()) return false; // a pipeline ending in `|`
    statements.push(segments); segments = [];
    return true;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "`") return null;
    // Inside single quotes every character is itself (a `$` too); `''` is one quote.
    if (quote === "'") {
      if (c === "'" && command[i + 1] === "'") { raw += "''"; value += "'"; i++; continue; }
      if (c === "'") { quote = null; raw += c; continue; }
      raw += c; value += c; continue;
    }
    // Outside quotes and inside double quotes a `$` is read: only a plain variable passes.
    if (c === "$") {
      PLAIN_VARIABLE.lastIndex = i;
      const m = PLAIN_VARIABLE.exec(command);
      if (m === null) return null;
      raw += m[0]; value += m[0]; inWord = true; i += m[0].length - 1;
      continue;
    }
    if (quote === '"') {
      if (c === '"' && command[i + 1] === '"') { raw += '""'; value += '"'; i++; continue; }
      if (c === '"') { quote = null; raw += c; continue; }
      raw += c; value += c; continue;
    }
    if (c === "'" || c === '"') { quote = c; quoted = true; inWord = true; raw += c; continue; }
    if (c === "\n" || c === "\r" || c === ";") { if (!endStatement()) return null; continue; }
    if (c === "|") { if (command[i + 1] === "|" || !endSegment()) return null; continue; }
    if (c === " " || c === "\t") { endWord(); continue; }
    if (UNQUOTED_REFUSED.has(c)) return null;
    raw += c; value += c; inWord = true;
  }
  if (quote !== null) return null;
  if (!endStatement()) return null;
  return statements;
}

/** Whether a parameter's name (without its `-`) writes, or could abbreviate one that does. */
export function writingParameter(name: string): boolean {
  const n = name.toLowerCase();
  return n.startsWith("out") || WRITING_PARAMETER_ALIASES.has(n) || WRITING_PARAMETERS.some((p) => p.startsWith(n));
}

/** The drives of the providers other than the file system in a Windows PowerShell 5.1 started with `-NoProfile` (as the
 *  fence starts it: no profile adds one), and PowerShell 7's `Temp:`. */
const OTHER_PROVIDER_DRIVE = /^(?:alias|cert|env|function|hkcu|hklm|variable|wsman|temp):/i;

/** Whether a value names a provider other than the file system (one of its drives, or any provider-qualified `::` path),
 *  or a network path (two slashes of either kind, an NT `\??\` path). Each element of a comma list is one. */
export function strangePlace(value: string): boolean {
  return value.split(",").some((v) => {
    const t = v.trim();
    return t.includes("::") || OTHER_PROVIDER_DRIVE.test(t) || /^[\\/]{2}/.test(t) || /^[\\/](?:\?\?|global\?\?)[\\/]/i.test(t);
  });
}

/** One command of a pipeline: a read-only cmdlet with plain words, or git's read-only subcommand. */
function readOnlyCommand(words: Word[]): boolean {
  const [head, ...args] = words;
  if (head === undefined || head.quoted || !/^[A-Za-z?][A-Za-z0-9-]*$/.test(head.raw)) return false;
  const name = head.raw.toLowerCase();
  if (name === "git") {
    const [sub, ...rest] = args;
    if (sub === undefined || sub.quoted || !GIT_READ_ONLY.has(sub.raw)) return false;
    return rest.every((a) => !a.value.toLowerCase().startsWith("--ou") && !a.value.startsWith("--%") && !strangePlace(a.value));
  }
  if (!POWERSHELL_READ_ONLY_COMMANDS.has(name)) return false;
  for (const a of args) {
    if (a.raw.startsWith("--")) { if (a.raw !== "--") return false; continue; }
    if (/^-[A-Za-z]/.test(a.raw)) {
      // `-Name` or `-Name:value`, the name unquoted (the value, quoted or not, is read as a place, as any other word is);
      // any other word that starts as a parameter does is not read.
      const m = /^-([A-Za-z][A-Za-z0-9_]*)(:|$)/.exec(a.raw);
      if (m === null || writingParameter(m[1]!)) return false;
      if (m[2] === ":" && strangePlace(a.value.slice(m[1]!.length + 2))) return false;
      continue;
    }
    if (strangePlace(a.value)) return false;
  }
  return true;
}

/** The command's statements, each a pipeline of commands of plain words; undefined when any of it can't be read with certainty. */
export function powerShellPipelines(command: string): PowerShellWord[][][] | undefined {
  if (typeof command !== "string" || command.length === 0 || command.length > POWERSHELL_READ_ONLY_MAX) return undefined;
  // A control character other than a tab or a line end, and the look-alike quotes, dashes and spaces, anywhere.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(command) || LOOKALIKES.test(command)) return undefined;
  const statements = readPipelines(command);
  return statements === null || statements.length === 0 ? undefined : statements;
}

/** Whether `command` (a Windows PowerShell command line) is read-only by the rule above. */
export function isReadOnlyPowerShellCommand(command: string): boolean {
  return powerShellPipelines(command)?.every((pipeline) => pipeline.every(readOnlyCommand)) === true;
}
