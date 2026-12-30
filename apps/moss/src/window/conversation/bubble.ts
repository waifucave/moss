/** The person's own bubble and Send in a bot's conversation: white on the bot's colour, in both looks. The values are the iPhone's and the iPad's
 *  (CardPalette.swift, the light ones), on which white reads the same for all ten, 3.9 to 1 at least. */
const FILLS: Record<string, string> = {
  gold: "#A97715", coral: "#EC421E", sky: "#1981E7", mint: "#2E906A", violet: "#8B68EE", lagoon: "#198E97", lime: "#708A27", orchid: "#BE54CE", ember: "#D15F0C", iris: "#5F70E2",
};

const light = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => { const x = parseInt(hex.slice(i, i + 2), 16) / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/** The fill for a bot's colour by name, or for one the person picked themselves (`#RRGGBB`), darkened as far as white needs. */
export function bubbleFill(accent: string): string | undefined {
  const named = FILLS[accent];
  if (named !== undefined || !/^#[a-f0-9]{6}$/i.test(accent)) return named;
  let hex = accent;
  for (let keep = 1; 1.05 / (light(hex) + 0.05) < 3.9 && keep > 0; keep -= 0.04) hex = `#${[1, 3, 5].map((i) => Math.round(parseInt(accent.slice(i, i + 2), 16) * keep).toString(16).padStart(2, "0")).join("")}`;
  return hex;
}

/** What approves wears the bot's bright colour as it is in the look that is on, its words black, or white where that reads better. */
export function approval(accent: string | undefined): { fill: string; ink: string } {
  if (accent !== undefined && accent in FILLS) return { fill: `var(--bot-${accent})`, ink: "#000000" };
  if (accent !== undefined && /^#[a-f0-9]{6}$/i.test(accent)) return { fill: accent, ink: light(accent) < 0.179 ? "#FFFFFF" : "#000000" };
  return { fill: "var(--text)", ink: "var(--surface)" };
}
