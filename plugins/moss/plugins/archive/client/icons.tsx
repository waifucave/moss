// Decorative. The control or text beside each icon carries the label.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { Archive, type LucideIcon } from "lucide-react";

function icon(Glyph: LucideIcon, size = 16) {
  const Icon = () => <Glyph className="cl-archive-icon" size={size} strokeWidth={2} aria-hidden="true" focusable="false" />;
  Icon.displayName = `Icon(${Glyph.displayName ?? "lucide"})`;
  return Icon;
}

export const IconSearch = iconComponent("search", 16, "cl-archive-icon");
export const IconArchive = icon(Archive, 20);
