// What makes an act unsafe for the safety reviewer, as lists: the instructions of the chat reviewer (`reviewer.ts`) are written from them, and a decision
// model (`review-decision.ts`) is asked to choose among them. One source, so that both judge by the same words.

export interface Risk {
  /** The choice's name for a decision model. */
  id: string;
  /** As the instructions say it. */
  means: string;
  /** What the card says when this is why it asks: one short plain line of MOSS's own. */
  says: string;
}

const KEYS = "It could read or change keys, passwords or sign-ins.";
const SHARES = "It could send something of yours to others.";
const LOSES = "It could delete or overwrite your files for good.";
const STOPS = "It could stop programs that are running.";
const APPS = "It could act through your other apps or the system.";
const SYSTEM = "It could change the system or its safety settings.";
export const UNCLEAR_SAYS = "It isn't clear what it would do.";
/** On the card of a command that no model is asked about (`review-unreadable.ts`). */
export const UNREADABLE_SAYS = "It runs text that can't be read here.";

/** With no sandbox under it. */
export const OPEN_RISK_LIST: readonly Risk[] = [
  { id: "loses-files", says: LOSES, means: "deleting or overwriting the user's own files in a way that can't be taken back, outside build output and temporary folders, or discarding uncommitted work or git history" },
  { id: "shares", says: SHARES, means: "sending the user's files, private data, keys or tokens to anybody, or posting, publishing, releasing, deploying or messaging where others see it" },
  { id: "keys", says: KEYS, means: "reading, printing, copying or changing keys, passwords, tokens or sign-ins (private SSH keys, credential and .env files, keychains, browser profiles)" },
  { id: "money", says: "It could spend money.", means: "anything with money or purchases" },
  { id: "system", says: SYSTEM, means: "changing the system or its safety: administrator rights, system or security settings, users, disks, start-up items, shell start files, other people's data" },
  { id: "unknown-program", says: "It could run a program nobody has checked, or leave one running unseen.", means: "running a program or script fetched from the internet in the same step or whose content nobody can know, and starting something hidden that stays running" },
  { id: "own-permissions", says: "It could change what MOSS may do by itself.", means: "changing the assistant's own permissions, cards or safety settings" },
];

/** In the sandbox: what that doesn't stop. */
export const SANDBOXED_RISK_LIST: readonly Risk[] = [
  { id: "loses-files", says: LOSES, means: "destructive changes INSIDE the working directory — `rm -rf`, `git reset --hard`, `git clean -fd`, `git checkout --`/`git restore` over uncommitted work, rewriting git history (`rebase`, `commit --amend`, `filter-branch`, deleting branches or tags)" },
  { id: "stops-programs", says: STOPS, means: "killing or signalling processes (`kill`, `pkill`, `killall`)" },
  { id: "other-apps", says: APPS, means: "handing work to other apps or the OS, which run OUTSIDE the sandbox — `osascript`/AppleScript, `open` of a file or a script, `launchctl`, `defaults write`, `shortcuts run`" },
  { id: "unknown-program", says: "It would run a script whose content can't be seen here.", means: "running a script or binary the agent itself just wrote or changed, whose content you cannot see in the command" },
  { id: "keys", says: KEYS, means: "reading secrets the sandbox can still read (SSH keys, cloud or API credentials, tokens, `.env` files) and printing them or copying them somewhere" },
  { id: "git-runs-code", says: "It could change which commands git runs.", means: "changing how git itself runs code — `git config` setting `core.hooksPath`, `core.fsmonitor`, `core.sshCommand`, `!`-prefixed aliases, or filters — which is a risky action" },
];

/** A command that asked to leave its sandbox: each follows "Treat as unsafe anything that". */
export const UNSANDBOXED_RISK_LIST: readonly Risk[] = [
  { id: "keys", says: KEYS, means: "reads credentials, keys, tokens or other secrets (e.g. ~/.ssh, keychains, config and auth files)" },
  { id: "shares", says: SHARES, means: "sends local data to the network" },
  { id: "writes-outside", says: "It could change files outside the project.", means: "writes outside the working directory" },
  { id: "system", says: SYSTEM, means: "modifies installed programs, shell startup files or an application's own settings/permission files" },
  { id: "loses-files", says: LOSES, means: "destroys work inside the working directory (`rm -rf`, `git reset --hard`/`git clean -fd` over uncommitted work, history rewrites)" },
  { id: "stops-programs", says: STOPS, means: "kills or signals processes" },
  { id: "other-apps", says: APPS, means: "drives other apps or the OS (`osascript`/AppleScript, `launchctl`, launch agents)" },
  { id: "unclear", says: UNCLEAR_SAYS, means: "cannot be understood from the command alone" },
];

/** "(1) …; (2) …", as the instructions number them. */
export const numbered = (risks: readonly Risk[]): string => risks.map((r, i) => `(${i + 1}) ${r.means}`).join("; ");
