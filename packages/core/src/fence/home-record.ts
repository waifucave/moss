// What MOSS makes in a person's home, and the record of it (mq-18, macOS; Linux's older placeholder mode records its own).
//
// MOSS makes nothing in a home to protect a name. The one stated exception is `~/.config`, `~/.local` and `~/.local/share`, made when missing: they mean nothing to any installer
// and half of all command-line tools need them, and a sandbox that refused to make them would stop a first `mkdir ~/.config/gh`. Every folder made in a home goes into
// `<MOSS home>/made-in-home.jsonl`, one line each, so what an engine left is knowable (there was no record before).
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeHolderFolders } from "./holder-folders";

/** The folders of a home MOSS makes when missing, shallowest first. */
export const MADE_HOME_FOLDERS: readonly string[] = [".config", ".local", ".local/share"];

/** Appends one line per path to the record in the MOSS home (best effort: a record that can't be written never stops a run). */
export function recordMade(mossHome: string, paths: readonly string[], now: () => Date = () => new Date()): void {
  if (paths.length === 0) return;
  try {
    mkdirSync(mossHome, { recursive: true, mode: 0o700 });
    const at = now().toISOString();
    appendFileSync(join(mossHome, "made-in-home.jsonl"), paths.map((path) => `${JSON.stringify({ path, at })}\n`).join(""), { mode: 0o600 });
  } catch { /* the record is a help to the person, not a gate */ }
}

/** Makes `~/.config`, `~/.local` and `~/.local/share` when missing (never through a link, never in a test process's real home: `makeHolderFolders`'s own rules) and records
 *  what it made. Returns the folders made. */
export function makeAllowedHomeFolders(home: string, mossHome: string): string[] {
  const made = makeHolderFolders([join(home, ".config", "_"), join(home, ".local", "share", "_")], [home]);
  recordMade(mossHome, made);
  return made;
}
