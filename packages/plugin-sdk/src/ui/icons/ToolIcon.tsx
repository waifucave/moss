import { useEffect, useId, useRef } from "react";
import { MossIcon, type MossIconProps } from "./index";
import { iconArt, iconInk } from "./art";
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

// Each output row types from the left as it rises. At the edges, take
// characters off and bring them on whole, without a sliced-off chevron.
function terminalInk(root: SVGGElement, reset: number) {
  const { duration, arrowEnd, cursorEnd, returnAt, left, right, rows } = motion.terminal;
  const ink = (selector: string, from: number, to: number, visible: number, full?: number) => {
    const node = root.querySelector(selector)!;
    const at = (ms: number, opacity: number) => ({
      offset: ms / duration, opacity,
      ...(full === undefined ? {} : { strokeDashoffset: ms < full ? `${right - left}px` : "0px" }),
    });
    const rest = 1 - visible;
    return node.animate([
      at(0, rest), at(from, rest), at(from, visible),
      ...(full === undefined ? [] : [at(full, visible)]),
      at(to, visible), at(to, rest), at(duration, rest),
    ], { duration, iterations: Infinity, easing: "linear" });
  };
  return [
    ink("[data-arrow]", arrowEnd, reset, 0),
    ink("[data-cursor]", cursorEnd, reset, 0),
    ...rows.map(({ start, full, end }, i) => ink(`[data-output="${i}"]`, start, end, 1, full)),
    ink("[data-next-prompt]", returnAt, reset, 1),
  ];
}

// The frame stays still. The terminal scrolls one strip of ink, with the same
// prompt at either end. The pointer keeps its own timing and travel.
function MovingTool({ name, size = 16, className, calm }: Omit<Props, "name" | "running"> & { name: Moving }) {
  const part = useRef<SVGGElement>(null);
  const id = useId();
  const { path, viewBox, grid } = iconArt(name);
  const lines = path.split(/ (?=M)/);
  const { fixed, frames, duration } = motion[name];
  const scroll = name === "terminal" ? motion.terminal : null;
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
      const poses = frames.map(([ms, x, y]) => ({
        offset: ms! / duration, transform: `translate(${x}px, ${y}px)`,
      }));
      const tracks: Animation[] = [];
      if (scroll) {
        // Two keyframes at the landing instant give a discrete wrap. The copy
        // rolls in, then the original path holds still at its exact pixel origin.
        // Keeping a translated <use> on screen can round the same path differently.
        const landing = frames.findIndex(([, , y]) => y === -scroll.advance);
        tracks.push(...terminalInk(target, frames[landing]![0]!));
        const home = poses[0]!.transform;
        poses.splice(landing + 1, poses.length, { offset: poses[landing]!.offset, transform: home }, { offset: 1, transform: home });
      }
      tracks.push(target.animate(poses, { duration, iterations: Infinity, easing: "linear" }));
      // An infinite loop has no completion to await. Take the current promise only when
      // cancelling it ourselves. A still capture can independently cancel and restart
      // the same animation, replacing its finished promise while the tool stays mounted.
      stop = () => tracks.forEach(loop => {
        void loop.finished.catch((error: unknown) => {
          if ((error as { name?: string })?.name !== "AbortError") throw error;
        });
        loop.cancel();
      });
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
  }, [name, frames, duration, scroll, calm]);

  return (
    <svg data-moss-icon={name} className={className} width={size} height={size} viewBox={viewBox}
      aria-hidden="true" focusable="false">
      <path d={lines.slice(0, fixed).join(" ")} {...iconInk} />
      {scroll && <defs>
        <clipPath id={id + "-screen"}>
          <rect x={scroll.inset} y={scroll.inset} width={grid - 2 * scroll.inset} height={grid - 2 * scroll.inset} />
        </clipPath>
      </defs>}
      <g clipPath={scroll ? `url(#${id}-screen)` : undefined}>
        <g ref={part} data-tool-motion={name}>
          {scroll ? <>
            <g data-first-prompt="">
              <g data-arrow=""><path id={id + "-arrow"} d={lines[fixed]} {...iconInk} /></g>
              <g data-cursor=""><path id={id + "-cursor"} d={lines[fixed + 1]} {...iconInk} /></g>
            </g>
            {scroll.rows.map(({ y }, i) => <line key={y} data-output={i} x1={scroll.left} y1={y}
              x2={scroll.right} y2={y} opacity={0} strokeDasharray={`${scroll.right - scroll.left} ${grid}`} {...iconInk} />)}
            <g data-next-prompt="" opacity={0} transform={`translate(0 ${scroll.advance})`}>
              <use href={`#${id}-arrow`} />
              <use href={`#${id}-cursor`} />
            </g>
          </> : <path d={lines.slice(fixed).join(" ")} {...iconInk} />}
        </g>
      </g>
    </svg>
  );
}

export function ToolIcon({ name, running, calm, ...props }: Props) {
  return running && hasToolMotion(name)
    ? <MovingTool {...props} name={name} calm={calm} />
    : <MossIcon {...props} name={name} />;
}
