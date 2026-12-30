// Makes src/joined_emoji.txt, the joined emoji Unicode lists (RGI_Emoji_ZWJ_Sequence), for src/visible.rs:
//
//   scripts/pinned-bun native/phone-core/joined-emoji.ts          write the table
//   scripts/pinned-bun native/phone-core/joined-emoji.ts --check  fail if the committed table is another one
//
// The list is asked of the pinned Bun's own regular expression, the one the engine's `sealedEscape` reads (`\p{..}` with the
// v flag): candidates are built from emoji joined by U+200D and each one it matches whole is kept. Two signs: every pair there
// is. Three and more: the first and last from those the shorter ones have in that place, one place inside open to every emoji.
// Skin tones are first tried as none, the lightest and the next, then every tone is tried in every place of each sign found.
import { join } from "node:path";

const RE = /^\p{RGI_Emoji_ZWJ_Sequence}$/v;
const ZWJ = "\u200D";
const TONES = [0x1f3fb, 0x1f3fc, 0x1f3fd, 0x1f3fe, 0x1f3ff].map((c) => String.fromCodePoint(c));
const TONE = /[\u{1F3FB}-\u{1F3FF}]/gu;

/** Every emoji one place may hold: bare, with U+FE0F, and (a modifier base) with each of `tones`. */
function places(tones: readonly string[]): string[] {
  const out: string[] = [];
  for (let cp = 0x80; cp <= 0x1ffff; cp++) {
    const c = String.fromCodePoint(cp);
    if (!/\p{Emoji}/u.test(c) || /[\p{Regional_Indicator}\p{Emoji_Modifier}]/u.test(c)) continue;
    out.push(c, `${c}\uFE0F`);
    if (/\p{Emoji_Modifier_Base}/u.test(c)) out.push(...tones.map((t) => c + t));
  }
  return out;
}

/** The listed sequences, sorted. */
export function joinedSequences(): string[] {
  const all = places(TONES.slice(0, 2));
  const found: string[][] = [];
  const keep = (parts: string[]) => {
    if (RE.test(parts.join(ZWJ))) found.push(parts);
  };
  for (const a of all) for (const b of all) keep([a, b]);
  for (let n = 3; ; n++) {
    const before = found.length;
    const shorter = found.filter((p) => p.length === n - 1);
    const first = new Set(shorter.map((p) => p[0]!));
    const last = new Set([...shorter.map((p) => p[n - 2]!), ...(n === 3 ? first : [])]);
    const inner = new Set(found.filter((p) => p.length === n - 1).flatMap((p) => p.slice(1, -1)));
    for (let open = 1; open < n - 1; open++) {
      const choices = Array.from({ length: n }, (_, i) => [...(i === 0 ? first : i === n - 1 ? last : i === open ? all : inner)]);
      const build = (parts: string[]) => {
        if (parts.length === n) keep(parts);
        else for (const c of choices[parts.length]!) build([...parts, c]);
      };
      build([]);
    }
    if (found.length === before) break;
  }
  // Every tone in every place that takes one.
  const out = new Set<string>();
  const tried = new Set<string>();
  for (const parts of found) {
    const shape = parts.map((p) => p.replace(TONE, ""));
    const key = shape.join(ZWJ);
    if (tried.has(key)) continue;
    tried.add(key);
    const tone = (i: number, done: string[]) => {
      if (i === shape.length) {
        const s = done.join(ZWJ);
        if (RE.test(s)) out.add(s);
        return;
      }
      tone(i + 1, [...done, shape[i]!]);
      // A tone stands where U+FE0F stood (a person bouncing a ball).
      const base = shape[i]!.replace("\uFE0F", "");
      if (/^\p{Emoji_Modifier_Base}$/u.test(base)) for (const t of TONES) tone(i + 1, [...done, base + t]);
    };
    tone(0, []);
  }
  return [...out].sort();
}

/** The table: each sequence with `*` where a skin tone stands, so one line holds all its tones. A line that starts with `!`
 *  takes two tones that differ; any other `*` takes any of the five. Fails on a set of tones these two can't say. */
export function table(sequences: readonly string[]): string {
  const lines = new Map<string, string[][]>();
  for (const s of sequences) {
    const key = s.replace(TONE, "*");
    lines.set(key, [...(lines.get(key) ?? []), s.match(TONE) ?? []]);
  }
  const rows = [...lines].map(([key, tones]) => {
    const n = key.split("*").length - 1;
    if (tones.length === 5 ** n) return key;
    if (n === 2 && tones.length === 20 && tones.every(([a, b]) => a !== b)) return `!${key}`;
    throw new Error(`no line says the ${tones.length} tone choices of ${JSON.stringify(key)}`);
  });
  const head = [
    `// Made by native/phone-core/joined-emoji.ts (do not edit): the joined emoji Unicode ${process.versions.unicode} lists`,
    `// (RGI_Emoji_ZWJ_Sequence), as Bun ${Bun.version}'s regular expressions match them: ${sequences.length} sequences.`,
    "// `*` is one skin tone (U+1F3FB to U+1F3FF); a line starting with `!` takes two that differ. Not compared with Unicode's file.",
  ];
  return `${[...head, ...rows].join("\n")}\n`;
}

if (import.meta.main) {
  const path = join(import.meta.dir, "src/joined_emoji.txt");
  const sequences = joinedSequences();
  const text = table(sequences);
  if (process.argv.includes("--check")) {
    if ((await Bun.file(path).text()) !== text) throw new Error("src/joined_emoji.txt is not what joined-emoji.ts makes");
  } else await Bun.write(path, text);
  const by: Record<number, number> = {};
  for (const s of sequences) by[s.split(ZWJ).length] = (by[s.split(ZWJ).length] ?? 0) + 1;
  console.log(`Unicode ${process.versions.unicode}: ${sequences.length} sequences ${JSON.stringify(by)}, ${text.split("\n").length - 4} lines, ${Buffer.byteLength(text)} bytes`);
}
