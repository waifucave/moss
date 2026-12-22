// The colours a card may wear, by name. The ten are the names of the bots' faces (the faces kit's PALETTE); their values,
// one for the light theme and one for the dark, live in `styles.css` (the card palette block), never here: the view only
// puts a name on an element (`data-accent`) and the stylesheet answers it. An unknown name is no name: the card keeps
// its default.

/** The bots' ten face colours, in the faces kit's own order (a fixed order is what the further series follow). */
export const COLOUR_NAMES = ["gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris"] as const;
export type ColourName = (typeof COLOUR_NAMES)[number];

/** The bots' neutral colour, which flips with the appearance. A face can bring it; a program can't name it. */
const NEUTRAL = "ink";

/** Only a face supplied by the host can contribute a custom colour. The
 * program's own picks still go through the catalogue of ten names. */
export type ReplyAccent = ColourName | typeof NEUTRAL | `#${string}`;
export function faceAccent(face: { colorName: string; color: string }): ReplyAccent | undefined {
  return face.colorName === "custom" && /^#[a-f0-9]{6}$/i.test(face.color)
    ? face.color as ReplyAccent : face.colorName === NEUTRAL ? NEUTRAL : colourName(face.colorName);
}

/** A value as a colour name, or undefined when it is none of the ten (an unknown name falls back to the default). */
export function colourName(value: unknown): ColourName | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  return (COLOUR_NAMES as readonly string[]).includes(name) ? (name as ColourName) : undefined;
}

/** The colour each series of a chart wears.
 *  - With no accent (an agent's reply, which has no bot face), a series wears only the colour it picked; the others stay
 *    neutral, told apart by shade and dash as before.
 *  - With an accent, the first series (without a pick) wears it, and the rest take the next names in the fixed order,
 *    skipping the accent and every name a series of this chart picked. When the names run out they begin again (still
 *    skipping the accent): every series also has its own dash and marker, so none depends on its hue.
 *  `picks[i]` is what series `i` asked for. */
export function seriesColours(accent: ReplyAccent | undefined, picks: readonly (ColourName | undefined)[]): (ReplyAccent | undefined)[] {
  if (accent === undefined) return [...picks];
  const taken = new Set<ColourName>(picks.filter((p): p is ColourName => p !== undefined));
  const free = COLOUR_NAMES.filter((n) => n !== accent && !taken.has(n));
  const cycle = COLOUR_NAMES.filter((n) => n !== accent);
  let next = 0;
  return picks.map((pick, i) => {
    if (pick !== undefined) return pick;
    if (i === 0) return accent;
    const name = free.length > 0 ? free[next % free.length]! : cycle[next % cycle.length]!;
    next += 1;
    return name;
  });
}
