// MOSS's own parent plugin for a tree of a few of its plugins: its manifest without the page the phones draw a bot's character with, which is made of
// plugins such a tree leaves out.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeParentPlugin(to: string): void {
  const { contributes: { figures: _page, ...contributes }, ...parent } = JSON.parse(readFileSync(join(import.meta.dir, "../../../../plugins/moss/moss.json"), "utf8")) as { contributes: Record<string, unknown> };
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "moss.json"), JSON.stringify({ ...parent, contributes }));
}
