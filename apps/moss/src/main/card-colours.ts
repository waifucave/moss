// The colours of a card's answers (the owner, 2026-12-24): every answer that says yes stands filled in the bot's own colour, with black or white
// letters, whichever reads better on it: the bright one ("all bright orange"), the same in light and dark; a black bot is white in dark. The values are the reply cards' (the conversation plugin's styles.css, "card palette"), one for each look.
import { makeBot } from "@waifucave/moss-plugin-sdk/faces-kit";

export interface AnswerFill { fill: string; ink: string }
/** The two looks' fills; the page follows the window's. */
export interface AnswerColours { light: AnswerFill; dark: AnswerFill }

export const ANSWER_FILLS: Readonly<Record<string, readonly [light: string, dark: string]>> = {
  gold: ["#A97715", "#E5A72E"], coral: ["#EC421E", "#F0694C"], sky: ["#1981E7", "#4A9CEC"], mint: ["#2E906A", "#3DBE8B"], violet: ["#8B68EE", "#9A7BF0"],
  lagoon: ["#198E97", "#1FB2BE"], lime: ["#708A27", "#A2C73B"], orchid: ["#BE54CE", "#C86FD6"], ember: ["#D15F0C", "#F4893A"], iris: ["#5F70E2", "#6878E4"],
  // A black bot is white in dark; so is a card that is no bot's.
  ink: ["#141414", "#FAFAFA"],
};

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => { const x = parseInt(hex.slice(i, i + 2), 16) / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const on = (fill: string): AnswerFill => { const l = luminance(fill) + 0.05; return { fill, ink: l / 0.05 >= 1.05 / l ? "#000000" : "#FFFFFF" }; };

/** A bot's, by the face it shows; none given: MOSS's own card. */
export function answerColours(bot?: { name: string; face?: unknown }): AnswerColours {
  const face = bot === undefined ? undefined : makeBot(bot.name, (bot.face ?? {}) as Parameters<typeof makeBot>[1]);
  const own = face?.colorName === "custom" && /^#[a-f0-9]{6}$/i.test(face.color) ? ([face.color, face.color] as const) : undefined;
  const name = face?.colorName ?? "ink", [light, dark] = own ?? ANSWER_FILLS[name] ?? ANSWER_FILLS["ink"]!;
  return { light: on(ANSWER_FILLS[name] === undefined || name === "ink" ? light : dark), dark: on(dark) };
}
