import type { CSSProperties } from "react";
import { iconArt, type MossIconName } from "./art";
export { mossIconNames, type MossIconName } from "./art";

export interface MossIconProps {
  name: MossIconName;
  size?: number | string;
  className?: string;
  style?: CSSProperties;
  /** Fill a selected state, such as a saved bookmark, with the same ink. */
  selected?: boolean;
  "data-glyph"?: string;
  "data-spin"?: string;
}

/** The control owns its name and hit area. Every drawing uses the same pen and inherits the surrounding ink. */
export function MossIcon({ name, size = 16, selected = false, ...props }: MossIconProps) {
  const drawing = iconArt(name);
  return (
    <svg {...props} data-moss-icon={name} width={size} height={size} viewBox={drawing.viewBox}
      aria-hidden="true" focusable="false">
      <path d={drawing.path} fill={selected ? "currentColor" : "none"} stroke="currentColor" strokeWidth={drawing.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** For a part that keeps a table of components, such as the Settings tabs. */
export function iconComponent(name: MossIconName, size: number, className: string) {
  const Icon = () => <MossIcon name={name} size={size} className={className} />;
  Icon.displayName = `MossIcon(${name})`;
  return Icon;
}
