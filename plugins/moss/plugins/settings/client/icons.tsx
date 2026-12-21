// Decorative. The control or text beside each icon carries the label.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { ArrowLeft, PanelTop, Terminal, Archive, Brain, Check, Cpu, FileText, KeyRound, LayoutGrid, MonitorSmartphone, Palette, Puzzle, Smile, Wrench, X, type LucideIcon } from "lucide-react";
import type { SettingsSection } from "./types";

function icon(Glyph: LucideIcon, size = 16) {
  const Icon = () => <Glyph className="cl-settings-icon" size={size} strokeWidth={2} aria-hidden="true" focusable="false" />;
  Icon.displayName = `Icon(${Glyph.displayName ?? "lucide"})`;
  return Icon;
}

export const SECTION_ICONS: Record<SettingsSection, () => ReturnType<ReturnType<typeof icon>>> = {
  account: iconComponent("account", 16, "cl-settings-icon"),
  keys: icon(KeyRound),
  devices: icon(MonitorSmartphone),
  appearance: icon(Palette),
  notifications: iconComponent("bell", 16, "cl-settings-icon"),
  plugins: icon(Puzzle),
  tools: icon(Wrench),
  levels: iconComponent("shield", 16, "cl-settings-icon"),
};
export const IconBack = icon(ArrowLeft);
export const IconMenuBar = icon(PanelTop);
export const IconToolType = icon(Terminal);
export const IconClose = icon(X, 18);
export const IconSearch = iconComponent("search", 16, "cl-settings-icon");
export const IconCheck = icon(Check);
export const IconPlugin = icon(Puzzle);

/** The tabs of a bot's own panel in MOSS, drawn as Settings' are: its face, model, visual answers, instructions, memory, and archive or delete. */
export const BOT_TAB_ICONS = {
  face: icon(Smile),
  model: icon(Cpu),
  "visual-answers": icon(LayoutGrid),
  instructions: icon(FileText),
  memory: icon(Brain),
  archive: icon(Archive),
} as const;
