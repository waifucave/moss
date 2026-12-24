// The runner's offscreen page has no WindowServer material. Blur the test pattern in
// Chromium to inspect foreground contrast. Nothing here is loaded by the tray.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useLayoutEffect, useRef } from "react";
import { botPixels, defaultGaze, gazes } from "../main/bot-item";
import { chevronPixels } from "../../../desktop/src/main/icons";
import { markFrame, panelFrame, panelTarget } from "../../../../packages/app-release/src/menu-motion";
import { sessionButton, watchSessionList, workRow } from "../../../desktop/src/core/menu-row";
import { workPixels } from "../../../../packages/app-release/src/menu-work";
import { codeShard, recentCode, shardPixels } from "../../../desktop/src/code-menu";
import { botSVG } from "@waifucave/moss-plugin-sdk/ui/shards";
import { MenuPanel } from "./MenuPanel";

function Sample({ gaze, dark, lit, large }: { gaze: keyof typeof gazes; dark: boolean; lit: boolean; large: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = large ? 36 : 18;
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    const mask = botPixels(lit, false, large ? 2 : 1, gaze);
    const image = ctx.createImageData(size, size);
    for (let i = 0; i < mask.length; i += 4) {
      image.data.fill(dark ? 255 : 0, i, i + 3);
      image.data[i + 3] = mask[i + 3]!;
    }
    ctx.putImageData(image, 0, 0);
  }, [gaze, dark, lit, large, size]);
  return <canvas ref={ref} width={size} height={size} style={{ width: large ? 72 : 18, imageRendering: "pixelated" }} />;
}

/** Two at work, as the engine lists them: a bot here, and a session of another environment that only looks. */
const WORK = [
  { session: "s_1", kind: "bots" as const, name: "Fern", app: "Notes", looks: false, since: 1 },
  { session: "s_2", kind: "sessions" as const, name: "Check the shop page", on: "Studio", app: "Safari", looks: true, since: 2 },
];

/** The item of both apps as it is and while somebody is at work: real size and large, on both bars. */
function WorkMarks() {
  const mark = (code: boolean, working: boolean, scale: 1 | 2) => { const m = code ? shardPixels(false, undefined, scale) : botPixels(false, false, scale); return working ? workPixels(m, false, scale) : m; };
  return <div style={{ width: 560, background: "var(--list-bg)", padding: 16 }}>{[false, true].map(dark => <div key={String(dark)} style={{ background: dark ? "#252525" : "#fff", padding: 14, marginBottom: 10, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
    {[false, true].flatMap(code => [false, true].map(working => <span key={String(code) + String(working)} style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <Mask mask={mark(code, working, 1)} dark={dark} size={18} width={18} /><Mask mask={mark(code, working, 2)} dark={dark} size={36} width={72} />
    </span>))}
  </div>)}</div>;
}

function Mask({ mask, dark, size, width }: { mask: Uint8Array; dark: boolean; size: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext("2d")!, image = ctx.createImageData(size, size);
    for (let i = 0; i < mask.length; i += 4) { image.data.fill(dark ? 255 : 0, i, i + 3); image.data[i + 3] = mask[i + 3]!; }
    ctx.putImageData(image, 0, 0);
  }, [mask, dark, size]);
  return <canvas ref={ref} width={size} height={size} style={{ width, imageRendering: "pixelated" }} />;
}

export function MenuPreview({ scene }: { scene: string }) {
  if (scene === "work-marks") return <WorkMarks />;
  if (scene === "flight") return <FlightStrip />;
  if (scene === "marks") return <div style={{ width: 720, background: "var(--list-bg)", color: "var(--text)", padding: 20 }}>
    <div style={{ fontSize: 20, fontWeight: 600, marginBottom: 10 }}>MOSS　 Menu bar</div>
    <div style={{ display: "flex", textAlign: "center" }}>
      {(["A", "B", "C"] as const).map(gaze => <div key={gaze} style={{ flex: 1 }}>
        <strong>{gaze}{gaze === defaultGaze ? "   ·   Default" : ""}</strong>
        {[false, true].map(dark => <div key={String(dark)} style={{ background: dark ? "#252525" : "#fff", marginTop: 10, padding: "12px 0" }}>
          {[false, true].map(large => <div key={String(large)} style={{ display: "flex", justifyContent: "space-evenly", alignItems: "center", height: large ? 94 : 28 }}>
            {[false, true].map(lit => <Sample key={String(lit)} {...{ gaze, dark, large, lit }} />)}
          </div>)}
        </div>)}
      </div>)}
    </div>
    <div style={{ marginTop: 14 }}>Outline　 /　 Waiting　　 ·　　 18 pt and 4× detail</div>
  </div>;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  return <div style={{ width: 480, height: 620, background: "var(--bg)", position: "relative", overflow: "hidden" }}>
    <div aria-hidden style={{ opacity: dark ? .36 : .22, transform: "rotate(-16deg) scale(1.4)" }}>
      {Array.from({ length: 28 }, (_, i) => <div key={i} style={{ height: 27, borderBottom: "1px solid", whiteSpace: "nowrap" }}>
        {"Design   /   Research     09:30      " + (i % 2 ? "Weekly notes" : "Team review") + "    December    " + (i + 1)}
      </div>)}
    </div>
    <div style={{ position: "absolute", top: 24, left: 70, backdropFilter: "blur(18px)", borderRadius: 16, overflow: "hidden" }}>
      {scene === "code" || scene === "code-work" ? <CodePreview working={scene === "code-work"} /> : scene === "work" ? <MenuPanel preview="fern" work={WORK} /> : <MenuPanel preview={scene.startsWith("juniper-") ? "juniper" : scene} />}
    </div>
  </div>;
}

function SymbolImage({ down, size }: { down: boolean; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const mask = down ? chevronPixels(false, 2) : botPixels(false, false, 2);
    const ctx = ref.current!.getContext("2d")!;
    const image = ctx.createImageData(36, 36);
    for (let i = 0; i < mask.length; i += 4) {
      image.data.fill(dark ? 255 : 0, i, i + 3);
      image.data[i + 3] = mask[i + 3]!;
    }
    ctx.putImageData(image, 0, 0);
  }, [down]);
  return <canvas ref={ref} width={36} height={36} style={{ display: "block", width: size, height: size }} />;
}

// The renderer samples the actual motion functions at a right-edge placement.
function FlightStrip() {
  const item = { x: 298, y: 0, width: 28, height: 26 };
  const target = panelTarget(item, { x: 10, y: 26, width: 340, height: 224 }, 190);
  return <div style={{ display: "grid", gridTemplateColumns: "360px 360px" }}>
    {[0, 54, 108, 180, 246, 360].map(ms => {
      const t = ms / 360;
      const { bounds, alpha } = panelFrame(item, target, t, false);
      const sprite = markFrame(item, target, t);
      return <div key={ms} style={{ height: 250, position: "relative", overflow: "hidden", background: "var(--list-bg)" }}>
        <div style={{ display: "flex", padding: "4px 34px 4px 12px", justifyContent: "space-between", background: "var(--field)", fontSize: 12 }}>
          {ms} ms<SymbolImage down={ms > 0} size={18} />
        </div>
        {ms > 0 && <div className={t < .79 ? "menu-travelling" : ""} style={{ position: "absolute", left: bounds.x, top: bounds.y, transformOrigin: "top left", transform: "scale(" + bounds.width / 340 + ")", opacity: alpha, background: "var(--bg)", borderRadius: 16 }}>
          <MenuPanel preview="fern" />
        </div>}
        {ms > 0 && <div style={{ position: "absolute", left: sprite.x, top: sprite.y, opacity: sprite.opacity }}><SymbolImage down={false} size={sprite.width} /></div>}
      </div>;
    })}
  </div>;
}

function CodePreview({ working }: { working: boolean }) {
  const ref = useRef<HTMLDivElement>(null), work = useRef<HTMLDivElement>(null);
  const design = codeShard();
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  useLayoutEffect(() => {
    const rows = recentCode([
      ["Status bar motion", "Desktop", "prompting"],
      ["Compare the timing of the transition on the external display", "Studio", "ready"],
      ["Publish preview", "Website", "idle"],
      ["Check colour contrast", "Desktop", "idle"],
      ["Map labels", "Atlas", "idle"],
      ["Update examples", "Documentation", "idle"],
      ["Review drafts", "Studio", "idle"],
    ].map(([title, root, status], i) => ({ id: String(i), title, root, status: status!, updatedAt: 10 - i, ...(i === 1 ? { needsYou: { cards: 1, questions: 0 } } : {}) })));
    if (working) work.current!.replaceChildren(...WORK.map(w => workRow(w, async () => {})));
    ref.current!.replaceChildren(...rows.map(row => sessionButton(row, () => {})));
    return watchSessionList(ref.current!);
  }, []);
  return <div className="menu-bar-panel" style={{ "--tint": design.seam } as React.CSSProperties}>
    <link rel="stylesheet" href="code-menu.css" />
    <button className="menu-full icon-button" aria-label="New session"><MossIcon name="plus" size={17} /></button>
    <div className="menu-face"><img alt="Waiting for you" src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(botSVG(design, { size: 36, piece: dark ? "#fff" : "#111" }))} /></div>
    <span className="menu-name">MOSS Code</span>
    {working && <div className="menu-work" ref={work} />}
    <div id="running" ref={ref} />
  </div>;
}
