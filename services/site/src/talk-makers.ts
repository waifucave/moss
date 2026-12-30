// The companies a person can talk through live, as the plugins in this repository name them: each fills `moss.voice.conversations`. A page that names
// them (`{{talk-makers}}`) takes them from there when it is built, so one that is added is on the page with the plugin.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./config";

type Name = string | { en: string; ja?: string };

export function talkMakers(lang: "en" | "ja" = "en", root = REPO_ROOT): string[] {
  const names = new Set<string>();
  for (const file of ["plugins/*/moss.json", "plugins/*/plugins/*/moss.json"].flatMap((g) => [...new Bun.Glob(g).scanSync({ cwd: root })])) {
    const { contributes } = JSON.parse(readFileSync(join(root, file), "utf8")) as { contributes?: Record<string, unknown> };
    for (const { name } of (contributes?.["moss.voice.conversations"] ?? []) as { name: Name }[]) names.add(typeof name === "string" ? name : (name[lang] ?? name.en));
  }
  if (names.size === 0) throw new Error("no plugin fills moss.voice.conversations: a page can't say who a talk goes through");
  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

/** Them as a sentence has them: "A, B or C", and in Japanese "A、B、C". */
export function talkMakersSaid(lang: "en" | "ja" = "en", root = REPO_ROOT): string {
  const all = talkMakers(lang, root);
  return lang === "ja" ? all.join("、") : all.length === 1 ? all[0]! : `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;
}
