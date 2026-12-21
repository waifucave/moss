import { useEffect, useRef } from "react";
import { MossIcon, type MossIconProps } from "./index";
import { iconArt } from "./art";
import type { ToolIconName } from "./tool";
import motion from "./tool-motion.json" with { type: "json" };

type Moving = "terminal" | "computer-use";

export function hasToolMotion(name: ToolIconName): name is Moving {
  return name === "terminal" || name === "computer-use";
}

interface Props extends Pick<MossIconProps, "size" | "className"> {
  name: ToolIconName;
  running: boolean;
}

// The frame stays still. The last subpaths are the cursor or the pointer in the same 24-unit coordinates.
// Keyframes give milliseconds, x, y, opacity and the drawn fraction of the cursor.
function MovingTool({ name, size = 16, className }: Omit<Props, "name"> & { name: Moving }) {
  const part = useRef<SVGPathElement>(null);
  const { path, strokeWidth, viewBox } = iconArt(name);
  const lines = path.split(/ (?=M)/);
  const { fixed, frames } = motion[name];
  useEffect(() => {
    const target = part.current;
    const host = target?.ownerDocument.defaultView;
    if (!target || !host?.matchMedia || !target.animate) return;
    const reduce = host.matchMedia("(prefers-reduced-motion: reduce)");
    let play: Animation | undefined;
    const update = () => {
      play?.cancel();
      if (reduce.matches) return;
      play = target.animate(frames.map(([ms, x, y, opacity, length]) => ({
        offset: ms! / motion.duration, transform: `translate(${x}px, ${y}px)`, opacity: opacity!,
        ...(name === "terminal" ? { strokeDashoffset: String(1 - length!) } : {}),
      })), { duration: motion.duration, iterations: Infinity, easing: "linear" });
    };
    update();
    reduce.addEventListener("change", update);
    return () => { reduce.removeEventListener("change", update); play?.cancel(); };
  }, [name, frames]);

  return (
    <svg data-moss-icon={name} className={className} width={size} height={size} viewBox={viewBox}
      aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={lines.slice(0, fixed).join(" ")} />
      <path ref={part} data-tool-motion={name} d={lines.slice(fixed).join(" ")}
        {...(name === "terminal" ? { pathLength: 1, strokeDasharray: "1 1" } : {})} />
    </svg>
  );
}

export function ToolIcon({ name, running, ...props }: Props) {
  return running && hasToolMotion(name)
    ? <MovingTool {...props} name={name} running />
    : <MossIcon {...props} name={name} />;
}
