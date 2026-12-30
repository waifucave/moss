import { iconComponent, MossIcon, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import type { SettingsSection } from "./types";

export const SECTION_ICONS: Record<SettingsSection, ReturnType<typeof iconComponent>> = {
  account: iconComponent("account", 16, "cl-settings-icon"),
  keys: iconComponent("key", 16, "cl-settings-icon"),
  models: iconComponent("chip", 16, "cl-settings-icon"),
  devices: iconComponent("devices", 16, "cl-settings-icon"),
  appearance: iconComponent("palette", 16, "cl-settings-icon"),
  notifications: iconComponent("bell", 16, "cl-settings-icon"),
  coding: iconComponent("file-text", 16, "cl-settings-icon"),
  plugins: iconComponent("plugin", 16, "cl-settings-icon"),
  tools: iconComponent("tools", 16, "cl-settings-icon"),
  opensky: iconComponent("computer-use", 16, "cl-settings-icon"),
  telemetry: iconComponent("chart", 16, "cl-settings-icon"),
  privacy: iconComponent("document-lock", 16, "cl-settings-icon"),
  levels: iconComponent("shield", 16, "cl-settings-icon"),
};
export const IconBack = iconComponent("arrow-left", 16, "cl-settings-icon");
export const IconMenuBar = iconComponent("menu-bar", 16, "cl-settings-icon");
export const IconVoice = iconComponent("microphone", 16, "cl-settings-icon");
export const IconChevron = iconComponent("chevron-down", 16, "cl-settings-icon");
export const IconToolType = iconComponent("prompt", 16, "cl-settings-icon");
export const IconClose = iconComponent("close", 18, "cl-settings-icon");
export const IconSun = iconComponent("sun", 18, "cl-settings-icon");
export const IconMoon = iconComponent("moon", 18, "cl-settings-icon");
export const IconSearch = iconComponent("search", 16, "cl-settings-icon");
export const IconCheck = iconComponent("check", 16, "cl-settings-icon");
const sections = new Map<string, MossIconName>([
  ["moss/character", "character"], ["moss/voice", "microphone"],
  ["moss/usage", "chart"], ["moss/delegation", "link"],
  ["moss/browser", "browser"], ["moss/browser-view", "browser"], ["moss/canvas", "canvas"],
  ["scene", "cube"], ["scene-files", "folder"], ["office", "sheet"], ["creative", "design"], ["whiteboard", "board"],
  ["preview", "preview"], ["vscode", "code"], ["media", "video"], ["mochi-maker", "mochi"],
]);

export function IconPlugin({ section }: { section: string }) {
  const plugin = section.split("#", 1)[0]!.replace(/^moss-/, "moss/");
  return <MossIcon name={sections.get(plugin) ?? "plugin"} size={16} className="cl-settings-icon" />;
}

/** The tabs of a bot's own panel in MOSS, drawn as Settings' are: its face, model, visual answers, routines, the local network, instructions, memory, and archive or delete. */
export const BOT_TAB_ICONS = {
  face: iconComponent("smile", 16, "cl-settings-icon"),
  model: iconComponent("chip", 16, "cl-settings-icon"),
  "visual-answers": iconComponent("grid", 16, "cl-settings-icon"),
  routines: iconComponent("clock", 16, "cl-settings-icon"),
  "local-network": iconComponent("wifi", 16, "cl-settings-icon"),
  instructions: iconComponent("file-text", 16, "cl-settings-icon"),
  memory: iconComponent("brain", 16, "cl-settings-icon"),
  archive: iconComponent("archive", 16, "cl-settings-icon"),
} as const;
