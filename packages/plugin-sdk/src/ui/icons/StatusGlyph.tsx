import { MossIcon, type MossIconName, type MossIconProps } from "./index";

// The existing names are part of the island's public component API.
const icons = {
  hand: "hand", bolt: "bolt", question: "question", link: "link", lock: "lock",
  xmark: "close", check: "check", open: "open", chevronLeft: "chevron-left",
  chevronRight: "chevron-right", chevronDown: "chevron-down", checkCircle: "check-circle",
  clock: "clock", info: "info", sync: "sync",
} as const satisfies Record<string, MossIconName>;

export type StatusGlyphName = keyof typeof icons;
export interface StatusGlyphProps extends Omit<MossIconProps, "name"> {
  name: StatusGlyphName;
}

export function StatusGlyph({ name, size = "1em", ...rest }: StatusGlyphProps) {
  return <MossIcon {...rest} name={icons[name]} size={size} data-glyph={name} />;
}

export function kindGlyph(kind: "approval" | "link" | "question"): StatusGlyphName {
  return kind === "approval" ? "hand" : kind;
}
