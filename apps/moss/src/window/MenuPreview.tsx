// The runner's offscreen page has no WindowServer material. Blur the test pattern in
// Chromium to inspect foreground contrast. Nothing here is loaded by the tray.
import { useLayoutEffect, useRef } from "react";
import { botPixels, defaultGaze, gazes } from "../main/bot-item";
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

export function MenuPreview({ scene }: { scene: string }) {
  if (scene === "marks") return <div style={{ width: 720, background: "#eeeeec", color: "#222", padding: 20 }}>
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
      <MenuPanel preview={scene} />
    </div>
  </div>;
}
