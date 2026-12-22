import { useLayoutEffect, useRef } from "react";
import { makeBot, MATERIALS, step, wake, type Bot, type Mood, type Shape } from "@waifucave/moss-plugin-sdk/ui/faces";
import { renderFace, renderPaint, tones, type Material } from "../../../../../packages/plugin-sdk/src/ui/faces/materials";
import type { Story } from "./story";

const bots = ([
  ["tile", "coral"], ["drop", "gold"], ["dome", "mint"], ["loaf", "orchid"],
] as const).map(look);
// The neutral bot (black in light mode, white in dark) between two others.
const beside = ([["tile", "coral"], ["dome", "ink"], ["drop", "sky"]] as const).map(look);
function look([shape, color]: readonly [Shape, string]) { return makeBot(shape, { shape, color, eyes: "round", temper: "steady" }); }

// Study only. Keep the horizon below the eyes, with a bright reflection against a dark cut.
const metal: Parameters<typeof renderPaint>[4] = fill => {
  const tint = tones(fill);
  return { kind: "linear", rim: tint(0.9), stops: [
    [0, tint(-0.57)], [0.09, tint(0.82)], [0.21, tint(-0.17)], [0.44, tint(0.27)],
    [0.61, tint(0.92)], [0.61, tint(-0.72)], [0.71, tint(-0.52)], [0.87, fill],
    [0.96, tint(0.7)], [1, tint(-0.39)],
  ] };
};

const finishes = [...MATERIALS, "metal"] as const;
function Sheet({ mood, bots: drawn = bots }: { mood: Mood; bots?: Bot[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    let visible = false;
    function draw() {
      const theme = document.documentElement.dataset.theme;
      if (!visible || canvas.dataset.drawn === theme) return;
      const ctx = canvas.getContext("2d")!;
      const dark = theme === "dark";
      // Pose each body once, then compare exactly the same frame across all finishes.
      const poses = drawn.map(bot => {
        const life = wake(bot, mood);
        for (let i = 0; i < 82; i++) step(bot, life, 1 / 30);
        return { bot, life };
      });
      const surface = dark ? "#1c1b19" : "#fcfbf7";
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.fillStyle = surface;
      ctx.fillRect(0, 0, 800, 824);
      ctx.fillStyle = dark ? "#fcfbf7" : "#1c1b19";
      ctx.font = "600 18px system-ui";
      ctx.fillText(`Living bots   /   ${mood}     ·     120 px + 24 px`, 20, 32);
      finishes.forEach((finish, row) => {
        const y = 44 + row * 128;
        ctx.font = "500 15px system-ui";
        ctx.fillText(finish === "metal" ? "Metal study" : finish[0]!.toUpperCase() + finish.slice(1), 20, y + 65);
        poses.forEach(({ bot, life }, column) => {
          for (const size of [120, 24]) {
            const small = size === 24;
            const view = { x: 114 + column * 170 + (small ? 121 : 0), y: y + (small ? 82 : 0), size, dark, surface };
            if (finish === "metal") renderPaint(ctx, bot, life, view, metal);
            else renderFace(ctx, bot, life, view, finish);
          }
        });
      });
      canvas.dataset.drawn = theme;
    }
    // Only the shard that scrolls a sheet into view needs to paint it.
    const visibility = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      draw();
    });
    visibility.observe(canvas);
    const observer = new MutationObserver(draw);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    canvas.addEventListener("measure-materials", measure);
    return () => { visibility.disconnect(); observer.disconnect(); canvas.removeEventListener("measure-materials", measure); };
  }, [mood, drawn]);
  return <canvas ref={ref} width={1600} height={1648} style={{ display: "block", width: 800, height: 824 }} aria-label={`Bot materials, ${mood}`} />;
}

// Time a moving pose on a separate canvas. Flush each batch before stopping the clock.
function measure(event: Event) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const bot = bots[0]!;
  const batch = (material: Material, size: number) => {
    const life = wake(bot, "thinking");
    const start = performance.now();
    for (let i = 0; i < 120; i++) {
      ctx.clearRect(0, 0, size, size);
      step(bot, life, 1 / 30);
      renderFace(ctx, bot, life, { size }, material);
    }
    ctx.getImageData(0, 0, 1, 1);
    return (performance.now() - start) * 1000 / 120;
  };
  const timings: Record<string, number> = {};
  for (const size of [24, 120]) {
    canvas.width = canvas.height = size;
    for (const material of MATERIALS) {
      batch(material, size);
      timings[`${size}/${material}`] = Math.round(Array.from({ length: 5 }, () => batch(material, size)).sort((a, b) => a - b)[2]!);
    }
  }
  (event.target as HTMLCanvasElement).dataset.timings = JSON.stringify(timings);
}

export const materialStories: Story[] = (["idle", "thinking", "asleep"] as const).map(mood => ({
  id: `materials/${mood}`, title: `Bot materials · ${mood}`, width: 800, height: 824,
  subject: "canvas", render: () => <Sheet mood={mood} />,
})).concat((["idle", "asleep", "done"] as const).map(mood => ({
  id: `materials/neutral-${mood}`, title: `The neutral bot · ${mood}`, width: 800, height: 824,
  subject: "canvas", render: () => <Sheet mood={mood} bots={beside} />,
})));
