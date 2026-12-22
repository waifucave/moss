// The settings window's line icons: Lucide's (ISC, `LICENSES/lucide-react.txt`), drawn in the text colour
// around them, 16 px at Lucide's 2 stroke (a 1.3 px line, as the reference app's). Decorative: each is
// hidden from assistive tech, and the control or text beside it carries the meaning.
import { ArrowLeft, Boxes, ChevronDown, FileLock, Mic, PanelTop, Terminal, Archive, Bell, Brain, Check, Cpu, FileText, KeyRound, LayoutGrid, MonitorSmartphone, Palette, Puzzle, Search, ShieldCheck, Smile, User, Wrench, X, type LucideIcon } from "lucide-react";
import type { SettingsSection } from "./types";

function icon(Glyph: LucideIcon, size = 16) {
  const Icon = () => <Glyph className="cl-settings-icon" size={size} strokeWidth={2} aria-hidden="true" focusable="false" />;
  Icon.displayName = `Icon(${Glyph.displayName ?? "lucide"})`;
  return Icon;
}

export const SECTION_ICONS: Record<SettingsSection, () => ReturnType<ReturnType<typeof icon>>> = {
  account: icon(User),
  keys: icon(KeyRound),
  models: icon(Boxes),
  devices: icon(MonitorSmartphone),
  appearance: icon(Palette),
  notifications: icon(Bell),
  plugins: icon(Puzzle),
  tools: icon(Wrench),
  privacy: icon(FileLock),
  levels: icon(ShieldCheck),
};
export const IconBack = icon(ArrowLeft);
export const IconMenuBar = icon(PanelTop);
export const IconVoice = icon(Mic);
export const IconChevron = icon(ChevronDown);
export const IconToolType = icon(Terminal);
export const IconClose = icon(X, 18);
export const IconSearch = icon(Search);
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
