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
  /** Match the turn indicator's explicit motion setting in a still or live gallery. */
  calm?: boolean;
}

// The frame stays still. The last subpaths are the cursor or the pointer in the same 24-unit coordinates.
// Keyframes give milliseconds, x, y, opacity and the drawn fraction of the cursor.
function MovingTool({ name, size = 16, className, calm }: Omit<Props, "name" | "running"> & { name: Moving }) {
  const part = useRef<SVGPathElement>(null);
  const { path, strokeWidth, viewBox } = iconArt(name);
  const lines = path.split(/ (?=M)/);
  const { fixed, frames } = motion[name];
  useEffect(() => {
    const target = part.current;
    const host = target?.ownerDocument.defaultView;
    if (!target || !host?.matchMedia || !target.animate) return;
    const doc = target.ownerDocument;
    const reduce = host.matchMedia("(prefers-reduced-motion: reduce)");
    let stop: (() => void) | undefined;
    let disposed = false;
    let visible = typeof host.IntersectionObserver !== "function";
    const update = () => {
      stop?.();
      stop = undefined;
      if (disposed || !visible || (calm ?? reduce.matches) || doc.visibilityState === "hidden" || doc.documentElement.hasAttribute("data-moss-paused")) return;
      const loop = target.animate(frames.map(([ms, x, y, opacity, length]) => ({
        offset: ms! / motion.duration, transform: `translate(${x}px, ${y}px)`, opacity: opacity!,
        ...(name === "terminal" ? { strokeDashoffset: String(1 - length!) } : {}),
      })), { duration: motion.duration, iterations: Infinity, easing: "linear" });
      // An infinite loop has no completion to await. Take the current promise only when
      // cancelling it ourselves. A still capture can independently cancel and restart
      // the same animation, replacing its finished promise while the tool stays mounted.
      stop = () => {
        void loop.finished.catch((error: unknown) => {
          if ((error as { name?: string })?.name !== "AbortError") throw error;
        });
        loop.cancel();
      };
    };
    // A long conversation, or a panel in the background, can have many mounted tools.
    // Keep only visible calls on the browser's animation timeline.
    const observer = typeof host.IntersectionObserver === "function" ? new host.IntersectionObserver(entries => {
      visible = entries.at(-1)?.isIntersecting === true;
      update();
    }) : undefined;
    observer?.observe(target.ownerSVGElement ?? target);
    update();
    reduce.addEventListener("change", update);
    doc.addEventListener("visibilitychange", update);
    doc.addEventListener("moss:visibilitychange", update);
    return () => {
      disposed = true;
      observer?.disconnect();
      reduce.removeEventListener("change", update);
      doc.removeEventListener("visibilitychange", update);
      doc.removeEventListener("moss:visibilitychange", update);
      stop?.();
    };
  }, [name, frames, calm]);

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

export function ToolIcon({ name, running, calm, ...props }: Props) {
  return running && hasToolMotion(name)
    ? <MovingTool {...props} name={name} calm={calm} />
    : <MossIcon {...props} name={name} />;
}
