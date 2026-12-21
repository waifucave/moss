// Decorative. The control or text beside each icon carries the label.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileDiff,
  FileText,
  GitPullRequest,
  Image,
  Laptop,
  Maximize2,
  PanelRight,
  Puzzle,
  X,
  type LucideIcon,
} from "lucide-react";

function icon(Glyph: LucideIcon, size: number) {
  const Icon = () => <Glyph className="cl-panel-icon" size={size} strokeWidth={size >= 18 ? 1.75 : 2} aria-hidden="true" focusable="false" />;
  Icon.displayName = `Icon(${Glyph.displayName ?? "lucide"})`;
  return Icon;
}

// The bar's toggles and the panel headers.
export const IconSession = icon(PanelRight, 18);
export const IconTerminal = iconComponent("terminal", 18, "cl-panel-icon");
export const IconDiff = icon(FileDiff, 18);
export const IconGlobe = iconComponent("browser", 18, "cl-panel-icon");
export const IconFolder = iconComponent("folder", 18, "cl-panel-icon");
export const IconMore = icon(Ellipsis, 18);
export const IconClose = icon(X, 18);
export const IconExpand = icon(Maximize2, 16);
export const IconPlugin = icon(Puzzle, 18);
// Rows.
export const IconChevronDown = icon(ChevronDown, 14);
export const IconChevronRight = icon(ChevronRight, 14);
export const IconComputer = icon(Laptop, 16);
export const IconLevel = iconComponent("shield", 16, "cl-panel-icon");
export const IconFolderRow = iconComponent("folder", 16, "cl-panel-icon");
export const IconBranch = iconComponent("branch", 16, "cl-panel-icon");
export const IconPage = icon(FileText, 16);
export const IconFile = iconComponent("file", 16, "cl-panel-icon");
export const IconImage = icon(Image, 16);
export const IconDiffRow = icon(FileDiff, 16);
export const IconPullRequest = icon(GitPullRequest, 16);
export const IconAgent = icon(Bot, 16);
