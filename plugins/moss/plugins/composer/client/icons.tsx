// Decorative. The control or text beside each icon carries the label.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { ArrowUp, Check, ChevronDown, Cloud, Monitor, Moon, Plus, Server, Smartphone, Square, X, type LucideIcon } from "lucide-react";

function icon(Glyph: LucideIcon, size: number, fill = false) {
  const Icon = () => (
    <Glyph
      className="cl-composer-icon"
      size={size}
      strokeWidth={size >= 18 ? 1.75 : 2}
      fill={fill ? "currentColor" : "none"}
      aria-hidden="true"
      focusable="false"
    />
  );
  Icon.displayName = `Icon(${Glyph.displayName ?? "lucide"})`;
  return Icon;
}

export const IconPlus = icon(Plus, 18);
export const IconArrowUp = icon(ArrowUp, 16);
export const IconStop = icon(Square, 12, true);
export const IconMic = iconComponent("microphone", 18, "cl-composer-icon");
export const IconCross = icon(X, 12);
export const IconFile = iconComponent("file", 16, "cl-composer-icon");
export const IconChevronDown = icon(ChevronDown, 14);
export const IconCheck = icon(Check, 14);
export const IconMoon = icon(Moon, 16);
export const IconShield = iconComponent("shield", 14, "cl-composer-icon");
/** An environment's kind on the attached pill: a cloud computer, a phone, a headless server, else a computer with a screen. */
export const IconCloud = icon(Cloud, 14);
export const IconPhone = icon(Smartphone, 14);
export const IconServer = icon(Server, 14);
export const IconMonitor = icon(Monitor, 14);
