// The person's Theme choice as this app last heard it from the engine, kept beside the app's own settings: a window opens in it
// before the engine answers, so a dark window never opens light first. The engine's word is still the one that counts.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Look = "light" | "dark" | "system";
const asLook = (value: unknown): Look => (value === "light" || value === "dark" ? value : "system");

export function readLastLook(folder: string): Look {
  try { return asLook((JSON.parse(readFileSync(join(folder, "last-look.json"), "utf8")) as { theme?: unknown }).theme); } catch { return "system"; }
}

export function keepLastLook(folder: string, theme: unknown): void {
  if (readLastLook(folder) === asLook(theme)) return;
  try { writeFileSync(join(folder, "last-look.json"), JSON.stringify({ theme: asLook(theme) })); } catch { /* the next start opens in the OS's own look */ }
}
