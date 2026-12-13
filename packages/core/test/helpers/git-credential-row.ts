// A made-up Git Credential Manager entry for the Windows rows that ask whether a command can use the person's own saved Git login
// (parity/windows-user/outside-sandbox.test.ts, fence/win-fenced.e2e.test.ts). The host is a reserved name no real login uses, the
// user and password are made up per run, and every function answers true or false: nothing here prints, returns or logs the password.
import { randomBytes } from "node:crypto";

export interface DummyEntry { readonly host: string; readonly user: string; readonly password: string }

export const dummyEntry = (): DummyEntry => ({ host: "l13-row.invalid", user: "row", password: randomBytes(12).toString("hex") });

/** Git's own helper pinned to the manager, with any helper the person's config lists first cleared, for a probe that must not depend on the config. */
const MANAGER = ["-c", "credential.helper=", "-c", "credential.helper=manager"];
const QUIET = { GCM_INTERACTIVE: "never", GIT_TERMINAL_PROMPT: "0" };

function git(args: readonly string[], stdin: string): { ok: boolean; out: string } {
  try {
    const r = Bun.spawnSync(["git", ...MANAGER, ...args], { stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe", env: { ...process.env, ...QUIET } });
    return { ok: r.exitCode === 0, out: r.stdout.toString() };
  } catch { return { ok: false, out: "" }; }
}

/** The person stores the entry, as the process that runs this (the person). True when git accepted it. */
export const storeEntry = (e: DummyEntry): boolean => git(["credential", "approve"], `protocol=https\nhost=${e.host}\nusername=${e.user}\npassword=${e.password}\n\n`).ok;

/** The person's own `git credential fill` for the host: true when the stored password comes back. */
export const personFinds = (e: DummyEntry): boolean => {
  const r = git(["credential", "fill"], `protocol=https\nhost=${e.host}\n\n`);
  return r.ok && r.out.split(/\r?\n/).includes(`password=${e.password}`);
};

/** The person removes the entry (twice is harmless). */
export const removeEntry = (e: DummyEntry): void => { git(["credential", "reject"], `protocol=https\nhost=${e.host}\nusername=${e.user}\n\n`); };

/** The Git Bash command a bot runs to ask the same question: prints FOUND when a password for the host comes back, MISSING when none does,
 *  NOGIT when git itself isn't there. It never prints the password and holds no secret. */
export const askCommand = (e: DummyEntry): string => [
  "if ! git --version >/dev/null 2>&1; then echo NOGIT; exit 0; fi",
  `printf 'protocol=https\\nhost=${e.host}\\n\\n' | GCM_INTERACTIVE=never GIT_TERMINAL_PROMPT=0 git -c credential.helper= -c credential.helper=manager credential fill 2>/dev/null | grep -q '^password=.' && echo FOUND || echo MISSING`,
].join("\n");

/** What a command's output says, as one word: FOUND, MISSING, NOGIT, or REFUSED when the tool refused the launch. */
export const answerOf = (r: { text: string; isError?: boolean }): "FOUND" | "MISSING" | "NOGIT" | "REFUSED" | "OTHER" => {
  if (r.text.includes("was refused")) return "REFUSED";
  const t = r.text.trim();
  return t === "FOUND" || t === "MISSING" || t === "NOGIT" ? t : "OTHER";
};
