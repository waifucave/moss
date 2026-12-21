import art from "./icons.json" with { type: "json" };

export type MossIconName = keyof typeof art.paths;
export const mossIconNames = Object.keys(art.paths) as readonly MossIconName[];

/** The control owns its name and hit area. Every drawing uses the same pen and inherits the surrounding ink. */
export function MossIcon({ name, size = 16, className }: { name: MossIconName; size?: number | string; className?: string }) {
  return (
    <svg data-moss-icon={name} className={className} width={size} height={size} viewBox={`0 0 ${art.grid} ${art.grid}`}
      aria-hidden="true" focusable="false">
      <path d={art.paths[name]} fill="none" stroke="currentColor" strokeWidth={art.stroke} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
