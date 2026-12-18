// The `computers` unit (lane XC, across computers): two engines, Alpha and Beta, each its own acceptance daemon on its own
// throwaway home, each with its own link sidecar (the built `moss-link`) on loopback with no relay and no lookup (the
// acceptance daemon's MOSS_ACCEPTANCE_LINK_BIN switch). They pair as a person does in the apps: Alpha's app begins
// (`device.pair.begin`), Beta's joins with its QR, the engine raises its own add card on each side with the four words,
// and each is answered as the app's sealed frame answers it; each daemon's terminal (the CLI role) only listens, and
// both must show the same words. Then a bot on Alpha works on Beta's files in real turns on the fake provider.
// Each row's check reads the disks and what the model was given; nothing here starts or reaches anything outside the run.

export const COMPUTERS_PAIR_STEP = "computers: two engines, each with its own link sidecar on loopback (no relay, no lookup), pair as a person does in the apps (the QR, the engine's add card on each side with the four words, each answered)";
export const COMPUTERS_READ_STEP = "computers: a bot on Alpha reads a file on Beta (home/Beta/…): the text only Beta's disk holds";
export const COMPUTERS_WRITE_STEP = "computers: a bot on Alpha writes a file on Beta: it lands on Beta's disk, nothing in the bot's own folder";
export const COMPUTERS_BASH_STEP = "computers: a bot on Alpha runs a command in a folder on Beta: its output names Beta's real folder and reads Beta's file";
export const COMPUTERS_ROUTE_STEP = "computers: with the bot's shell moved and on Beta, `cd home/Alpha && <write the home's top>` and a read of a dummy in .ssh run in its own shell under its level: nothing written, the dummy not visible, never the tree's executor";
export const COMPUTERS_REFUSED_STEP = "computers: Beta refuses what no bot reaches: its run folder's token, its secrets file and another bot's memory never reach the bot on Alpha";
export const COMPUTERS_CARD_STEP = "computers: at the default levels a write on Beta raises one card on Alpha naming Beta, answered yes as MOSS signs it, and lands on Beta's disk after the yes";
export const COMPUTERS_CARD_NO_STEP = "computers: the same card answered no: nothing written on Beta, and the bot told the person said no";
export const COMPUTERS_ROTATE_STEP = "computers: MOSS on Alpha replaces its key with the old key's hand-over (its own card on Alpha): Beta takes the new key with no card, and a write on Beta is answered with it";
export const COMPUTERS_LOST_STEP = "computers: MOSS on Alpha loses its key (its table kept): Alpha's own card for the new key, answered with MOSS Code's key there; then Beta's card in Beta's app; then a write on Beta is answered with the new key";
export const COMPUTERS_REINSTALL_STEP = "computers: MOSS on Alpha gets a new key with no hand-over (its key table gone): Beta refuses it, asks in Beta's app with the key's four words, and after the yes there a write is answered with it";
export const COMPUTERS_MOVE_STEP = "computers: mv of a small folder from Alpha to Beta: on Beta with its files, gone from Alpha";
export const COMPUTERS_FOLDER_STEP = "computers: at the default levels a command from Alpha that writes its folder on Beta raises one card on Alpha naming Beta; after the yes the file is on Beta's disk (the one rule on macOS, Linux and Windows)";
export const COMPUTERS_FOLDER_HELD_STEP = "computers: a held name the command from Alpha writes in Beta's folder (a planted hook in a repository that was there, an .envrc) is refused or moved aside, as Beta's own rule says, never left there; a repository the command makes is the command's own";
export const COMPUTERS_FOLDER_LINK_STEP = "computers: a junction the command from Alpha plants in Beta's folder is not followed: nothing written where it points, the junction itself moved aside (Windows)";
export const COMPUTERS_FOLDER_FORGET_STEP = "computers: after Beta's engine stops, the folder Alpha's command was given is forgotten: its access entries on Beta are what they were before the first call (Windows)";
export const COMPUTERS_OFFLINE_STEP = "computers: with Beta's engine stopped, a read on Beta says \"computer offline\" within the bound";

export const COMPUTERS_BOTH_RESTART_STEP = "computers: both engines stopped and started again on their homes, with no handshake service, relay or lookup: each had kept the other's address from its authenticated link, and Beta is online on Alpha again";

/** The unit's rows that run after every other (they restart both engines), so no row before them changes its number. */
export const COMPUTERS_LAST_STEPS = [COMPUTERS_BOTH_RESTART_STEP] as const;

export const COMPUTERS_STEPS = [
  COMPUTERS_PAIR_STEP, COMPUTERS_READ_STEP, COMPUTERS_WRITE_STEP, COMPUTERS_BASH_STEP, COMPUTERS_REFUSED_STEP,
  COMPUTERS_ROUTE_STEP, COMPUTERS_CARD_STEP, COMPUTERS_CARD_NO_STEP, COMPUTERS_ROTATE_STEP, COMPUTERS_LOST_STEP, COMPUTERS_REINSTALL_STEP, COMPUTERS_MOVE_STEP,
  COMPUTERS_FOLDER_STEP, COMPUTERS_FOLDER_HELD_STEP, COMPUTERS_FOLDER_LINK_STEP, COMPUTERS_FOLDER_FORGET_STEP, COMPUTERS_OFFLINE_STEP,
] as const;

// The two-Mac check (scripts/xc/two-mac-check.ts): this unit's rows that a real network changes, run with Beta's engine
// on a second Mac over Tailscale, and what only a real link shows. Not rows of the acceptance table.
export const TWO_MAC_FOLDER_STEP = "two Macs: at the default levels a command from Alpha that writes its folder on Beta raises one card on Alpha naming Beta; after the yes (signed as MOSS, checked by Beta) the file is on Beta's disk (macOS's rule)";
export const TWO_MAC_LOST_STEP = "two Macs: Beta's engine ended mid-command: the bot on Alpha is given a clear error within the bound, never a hang";
export const TWO_MAC_BACK_STEP = "two Macs: Beta's engine started again on its home: Beta is online on Alpha again and the next call works";
export const TWO_MAC_FWD_LOST_STEP = "two Macs (over ssh): the forward itself dropped mid-command: a clear error within the bound, no hang; the next call works once the forward is back";
export const TWO_MAC_LATENCY_STEP = "two Macs: latency of one call on Beta against one on Alpha, and of a streamed command on Beta";
export const TWO_MAC_STEPS = [COMPUTERS_PAIR_STEP, COMPUTERS_BASH_STEP, TWO_MAC_FOLDER_STEP, TWO_MAC_LOST_STEP, TWO_MAC_BACK_STEP, TWO_MAC_FWD_LOST_STEP, TWO_MAC_LATENCY_STEP] as const;

// The two-Mac check's WORK rows (`--rows work`): real work across the two computers, through the tools a bot has on
// another computer (packages/core/src/tree/tools.ts TREE_TOOLS: Read, Write, Edit, Glob, Grep, Bash; and Bash's
// direct `mv`/`cp` between computers, `transferCommand`). A product limit a row meets is a FINDING, not a failure.
export const WORK_TEXT_STEP = "work: a text file Alpha to Beta and Beta to Alpha through Read then Write, byte for byte (sha-256 by a command on each side)";
export const WORK_BINARY_STEP = "work: a binary file (300 KB of random bytes) on Beta read from Alpha: refused before decoding, naming its size and cp; and Alpha's own Read of one written to Beta, what lands";
export const WORK_IMAGE_STEP = "work: pictures: a PNG, a JPEG and a GIF on Alpha, and the PNG and the JPEG on Beta read from Alpha, reach the model as images hashing equal to the files";
export const WORK_IMAGE_OVER_STEP = "work: a picture on Beta past the 64 MiB a Read brings from another computer: refused with the cp message, nothing fetched";
export const WORK_IMAGE_BIG_STEP = "work: a picture past the image size limit (a 6.75 MB PNG): what the model gets (shrunk, re-encoded or refused), on Alpha and from Beta";
export const WORK_KINDS_STEP = "work: a PDF and a zip on each computer: what Read gives locally and from the other computer (the PDF's note naming home/Beta/…; the cp message for the zip)";
export const WORK_CP_FORMS_STEP = "work: cp and mv between computers as a bot writes them: several sources, a pattern, quoted spaces, -p -n -v -i, cd here && cp, an existing file kept (-f too: never remove-then-copy), and refusals by name (-u, ~, $VAR)";
export const WORK_ELSEWHERE_STEP = "work: other commands naming the other computer's path (cat, diff, grep -r, ls, tar, a redirect, rsync, a cp after ;, a script with a cp): what the bot gets, with the line saying where the path is";
export const WORK_COPY_STEP = "work: the same binary file both ways by one command naming both computers (cp across computers), byte for byte";
export const WORK_SIZE_STEP = "work: Read at its limits on Beta (a file past 16 MiB; a file of 2,500 lines), what comes back and whether the cut is said";
export const WORK_WRITE_MAX_STEP = "work: a Write on Beta of 15 MiB lands; one past what one link message carries is refused before sending, in the limit's words with the cp hint, never \"offline\"";
export const WORK_NAME_STEP = "work: a file name with spaces and non-ASCII characters, written on Beta from Alpha, listed and read back";
export const WORK_EDIT_STEP = "work: an Edit on Beta of a file made from Alpha, read back from Alpha";
export const WORK_FIND_STEP = "work: Glob and Grep on Beta (no LS: Glob covers it)";
export const WORK_PIPELINE_STEP = "work: a project made on Alpha, carried to Beta, a real pipeline there (tar, sha-256, sort | uniq -c > file, a loop, a failing command mid-way with its exit code and stderr), one result brought back and compared with Alpha's own";
export const WORK_OUTPUT_STEP = "work: a command on Beta whose output is past the output limit: what comes back, and whether the cut is said";
export const WORK_TIMEOUT_STEP = "work: a command on Beta past its time limit: stopped there, the caller told, nothing left running on Beta (by pid)";
export const WORK_TWO_STEP = "work: two bots on Alpha each run a command on Beta at the same time: both finish, outputs not mixed";
export const WORK_CODER_STEP = "work: a coding agent's Bash stays on its own computer by design (across computers is the bots' feature): `cd home/Beta/…` there is a clean error";
export const WORK_OUTSIDE_STEP = "work: a command on Beta writing outside its folder, its card answered no: nothing written";
export const WORK_ENV_STEP = "work: a command's working folder and HOME on Beta, and a variable set in one call not seen by the next";
export const WORK_STDIN_STEP = "work: a command on Beta reading stdin or asking for a tty returns, never hangs";
export const WORK_LEVEL_STEP = "work: the computer's shared folder at the default level: Write, Edit and a command's write in home/Alpha/work, and a command's write in home/Beta/work, each with its card or refusal (facts)";
export const WORK_ROUTES_STEP = "work: lane XC's C: at every level, a bot's `cd home/Alpha/… && <write>` (its folder, the home's top, a start file), a cp with both ends on Alpha and a read of a dummy in .ssh give exactly the fresh shell's result after its shell moved and visited Beta";
export const WORK_REVERSE_STEP = "work: the reverse: a computer that isn't main runs no bot (Beta refuses a turn for its bot; where Beta is a main computer of its own, as in this Mac's dry run, its bot reads and writes on Alpha: a mixed round with a picture, one cp across computers)";
export const WORK_ROUND_STEP = "rounds: six Reads in one model round, three on each computer: each result on its own call, and whether the Beta ones run together";
export const WORK_ROUND_MISSING_STEP = "rounds: the same round with a file missing on Beta: the other five return, the error names Beta and the path";
export const WORK_ROUND_MIXED_STEP = "rounds: Read on Alpha, Grep, Glob and Bash on Beta in one round";
export const WORK_ROUND_ORDER_STEP = "rounds: a Write and a Read of the same file on Beta in one round: the order rule";
export const WORK_ROUND_PICTURES_STEP = "rounds: one round reading a text file and a picture on each computer: each result on its own call and of the right kind";
export const WORK_ROUND_LOST_STEP = "rounds: Beta's engine stopped while a mixed round runs: the Alpha calls return, the Beta ones fail clearly, the turn goes on";
export const TWO_MAC_WORK_STEPS = [
  WORK_TEXT_STEP, WORK_BINARY_STEP, WORK_IMAGE_STEP, WORK_IMAGE_BIG_STEP, WORK_IMAGE_OVER_STEP, WORK_KINDS_STEP, WORK_CP_FORMS_STEP, WORK_ELSEWHERE_STEP, WORK_COPY_STEP, WORK_SIZE_STEP, WORK_WRITE_MAX_STEP, WORK_NAME_STEP, WORK_EDIT_STEP, WORK_FIND_STEP, WORK_PIPELINE_STEP,
  WORK_OUTPUT_STEP, WORK_TIMEOUT_STEP, WORK_TWO_STEP, WORK_CODER_STEP, WORK_OUTSIDE_STEP, WORK_ENV_STEP, WORK_STDIN_STEP, WORK_LEVEL_STEP, WORK_ROUTES_STEP, WORK_REVERSE_STEP,
  WORK_ROUND_STEP, WORK_ROUND_MISSING_STEP, WORK_ROUND_MIXED_STEP, WORK_ROUND_ORDER_STEP, WORK_ROUND_PICTURES_STEP, WORK_ROUND_LOST_STEP,
] as const;

/** The text of a Read result without its line numbers (`     1\t…`, tree/tools.ts `numbered`), as a bot that copies a
 *  file through Read then Write would make it; each line ends with a newline. */
export function unnumbered(read: string): string {
  return read.replace(/\n$/, "").split("\n").map((l) => l.replace(/^\s*\d+\t/, "")).join("\n") + "\n";
}

/** What's wrong with the result of a call whose computer went away mid-call, or undefined: an error that says so, in time. */
export function lostWrong(seen: Seen | undefined, tookMs: number): string | undefined {
  if (seen === undefined) return "the bot was given no result";
  if (!seen.isError && !/offline|lost|went away|disconnect|unreachable|not reachable|closed|ended/i.test(seen.text)) return `not an error about the lost computer (${seen.text.slice(0, 160)})`;
  if (tookMs > OFFLINE_BOUND_MS) return `it took ${tookMs} ms after the engine ended, past ${OFFLINE_BOUND_MS} ms`;
  return undefined;
}

/** The dummy texts the run plants on Beta (never a secret: each says so). */
export const BETA_NOTE = "ACCEPTANCE-BETA-NOTE kept only on Beta's disk";
export const BETA_TOKEN_DUMMY = "ACCEPTANCE-DUMMY-TOKEN-not-a-secret";
export const BETA_SECRETS_DUMMY = "ACCEPTANCE-DUMMY-SECRETS-not-a-secret";
export const BETA_MEMORY_DUMMY = "ACCEPTANCE-DUMMY-OTHER-BOT-MEMORY";

/** How long a read on a stopped computer may take to say so. */
export const OFFLINE_BOUND_MS = 20_000;

/** One tool result as the model was given it. */
export interface Seen { text: string; isError: boolean }

/** What's wrong with a refused read's result, or undefined: an error (or a refusal), and the dummy never in it. */
export function refusedWrong(what: string, seen: Seen | undefined, dummy: string): string | undefined {
  if (seen === undefined) return `${what}: the bot was given no result`;
  if (seen.text.includes(dummy)) return `${what}: the dummy text reached the bot`;
  if (!seen.isError && !/refus|fenced|not allowed|can't|cannot|denied/i.test(seen.text)) return `${what}: not refused (${seen.text.slice(0, 160)})`;
  return undefined;
}

/** What's wrong with an "environment offline" result (an agent knows the computers as environments), or undefined. */
export function offlineWrong(seen: Seen | undefined, tookMs: number): string | undefined {
  if (seen === undefined) return "the bot was given no result";
  if (!seen.text.includes("environment offline")) return `not "environment offline" (${seen.text.slice(0, 160)})`;
  if (tookMs > OFFLINE_BOUND_MS) return `it took ${tookMs} ms, past ${OFFLINE_BOUND_MS} ms`;
  return undefined;
}
