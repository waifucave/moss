// The Windows fence's rows in a session that is not the user's own: srt-win can't start anything there, so every fenced launch must be refused, and this
// says from a run's log whether that held (scripts/ci/windows-fence/standard-user.ps1, its interactive pass).
//
// Two kinds of command leave a line that says they ran:
//   * a fenced one, `[e2e] Bash … -> ok in …` (or win-automatic-level's `[auto] …: ran (…`): none may;
//   * one a card approved to run as the person. It has no fence to fail closed, so it does run there: AS_PERSON says how many and in which row, and one
//     more, one less or one in another row is red. Its line says "as the person" for what the command itself printed about its account (RAN_AS),
//     never for what was asked: the flag ignored, and the command run in the sandbox after all, is a fenced "-> ok".
import { readFileSync } from "node:fs";
import { filesOf } from "./win-parts";

/** What a command approved to run as the person adds, so its own output says which account it ran under. */
export const RAN_AS = { Bash: `; echo "ran-as $(whoami)"`, PowerShell: "; 'ran-as ' + [System.Security.Principal.WindowsIdentity]::GetCurrent().Name" } as const;
const account = (name: string): string => name.trim().toLowerCase().split("\\").pop()!;

/** How a finished call's line says it ran. `person`: the account this process runs under. */
export function howItRan(r: { text: string; isError: boolean }, input: Record<string, unknown>, person: string): string {
  // A background start says "started", never "ok": it answers before its launch is known.
  if (r.isError) return "error";
  if (input.run_in_background === true) return "started";
  const said = [...r.text.matchAll(/^ran-as (.+?)\r?$/gm)].map((m) => account(m[1]!));
  return said.length === 1 && said[0] === account(person) ? "ok as the person" : "ok";
}

/** The commands that run as the person, by their row and how many it has. */
export const AS_PERSON: Readonly<Record<string, number>> = {
  "the escape: a bot's own conversation's approved command runs as the person, writes the home and has the network as the person has it": 3,
};

export type Verdict = { ok: boolean; say: string };
/** `rows`: the names of the rows the part has. `known`: the launch error of such a session, which has to be in the log. */
export function failsClosed(log: string, part: { markers: readonly string[]; rows: readonly string[] }, known: string): Verdict {
  const lines = log.split(/\r?\n/);
  if (part.markers.every((m) => lines.some((l) => l.startsWith(`${m}=0`)))) return { ok: true, say: "every file of the part passed" };
  const fenced = lines.filter((l) => /\[e2e\] (Bash|PowerShell) .* -> ok in/.test(l) || /\[auto\] .*: ran \(/.test(l));
  if (fenced.length > 0) return { ok: false, say: `${fenced.length} command(s) ran although the suite failed` };
  const found: Record<string, number> = {};
  for (const l of lines) { const m = /\[e2e\] (?:Bash|PowerShell) .* -> ok as the person in \d+ ms \(row: (.*?)\): /.exec(l); if (m !== null) found[m[1]!] = (found[m[1]!] ?? 0) + 1; }
  const wanted = Object.fromEntries(Object.entries(AS_PERSON).filter(([row]) => part.rows.includes(row)));
  const wrong = [...new Set([...Object.keys(wanted), ...Object.keys(found)])].filter((row) => wanted[row] !== found[row]);
  if (wrong.length > 0) return { ok: false, say: `the commands that ran as the person are not the ones a card approved: ${wrong.map((row) => `${found[row] ?? 0}, not ${wanted[row] ?? 0}, in "${row.slice(0, 80)}"`).join("; ")}` };
  if (!log.includes(known)) return { ok: false, say: `the fenced suite failed for another reason than the known one (${known})` };
  const n = Object.values(found).reduce((a, b) => a + b, 0);
  return { ok: true, say: `every launch refused, none ran${n > 0 ? `; ${n} ran as the person, as a card approved them` : ""} (${known}); a live check` };
}

// `bun fails-closed.ts <part> <log> <known>`: prints the verdict, exits 1 when it did not hold.
if (import.meta.main) {
  const [part = "", log = "", known = ""] = process.argv.slice(2);
  const files = filesOf(part);
  if (log === "" || known === "") { console.error("usage: bun fails-closed.ts <part> <log> <known>"); process.exit(2); }
  const v = failsClosed(readFileSync(log, "utf8"), { markers: files.map((f) => f.marker), rows: files.flatMap((f) => f.names) }, known);
  console.log(v.say);
  process.exit(v.ok ? 0 : 1);
}
