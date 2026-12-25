// A part's place while the part isn't in it: being prepared (its plugin's page is still being built), and not started. The app's own words and stylesheet
// (`apps/desktop/src/layer`), each in a document of its own as in the window, its frame as tall as it says.
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { sayInPlace, sayPreparing } from "../../../../../../apps/desktop/src/layer/place";
import layerCss from "../../../../../../apps/desktop/src/layer/layer.css" with { type: "text" };
import type { GalleryStory } from "./main";

function Place({ spot, failed, fill }: { spot: string; failed: boolean; fill?: boolean }): ReactElement {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const el = frame.current!, doc = el.contentDocument!, style = doc.createElement("style"), root = doc.createElement("div");
    const around = getComputedStyle(el), tokens = Object.fromEntries(["text", "text-muted", "text-secondary"].map((n) => [n, around.getPropertyValue(`--moss-color-${n}`)]));
    style.textContent = `${layerCss}\n:root { ${Object.entries(tokens).map(([n, v]) => `--moss-color-${n}: ${v};`).join(" ")} --moss-font-sans: ${around.getPropertyValue("--moss-font-sans")}; }`;
    root.id = "moss-root";
    doc.head.append(style);
    doc.body.append(root);
    const reportSize = (h: number): void => { if (fill !== true) el.style.height = `${h}px`; };
    if (failed) sayInPlace(root, "This part couldn't start. Its plugin may need an update.", { reportSize });
    else sayPreparing(root, { spot, tokens: {} }, reportSize);
  }, [spot, failed, fill]);
  return <iframe ref={frame} data-place={spot} style={{ display: "block", border: 0, width: "100%", ...(fill === true ? { flex: "1 1 0", minHeight: 0 } : {}), background: "transparent" }} />;
}

const line = "1px solid var(--moss-color-hairline)";
const Card = ({ title, children, height }: { title: string; children: ReactNode; height?: number }): ReactElement => (
  <div style={{ display: "flex", flexDirection: "column", border: line, borderRadius: 12, overflow: "hidden", ...(height === undefined ? {} : { height }) }}>
    <div style={{ padding: "10px 12px", borderBottom: line, fontWeight: 500 }}>{title}</div>
    {children}
  </div>
);

function Places({ failed }: { failed: boolean }): ReactElement {
  return (
    <div style={{ boxSizing: "border-box", width: "100%", height: "100%", padding: 20, display: "flex", flexDirection: "column", gap: 16, background: "var(--moss-color-surface)", color: "var(--moss-color-text)", font: "13px var(--moss-font-sans)" }}>
      <Card title="Side panel" height={150}><Place spot="panel" failed={failed} fill /></Card>
      <Card title="A section of Settings"><Place spot="settings.section" failed={failed} /></Card>
      {failed ? null : (
        <div data-message-box style={{ border: line, borderRadius: 16, padding: "12px 14px" }}>
          <div style={{ color: "var(--moss-color-text-placeholder)", paddingBottom: 14 }}>Message</div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span>+</span><div style={{ width: 28 }}><Place spot="composer.action" failed={false} /></div><span style={{ marginInlineStart: "auto" }}>Send</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** The sentence is whole in its frame, and the button's place is empty. */
const ready = (failed: boolean) => async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 100));
  for (const el of document.querySelectorAll<HTMLIFrameElement>("[data-place]")) {
    const words = el.contentDocument!.getElementById("moss-root")!, r = words.firstElementChild!.getBoundingClientRect(), button = el.dataset.place === "composer.action";
    if (button ? el.clientHeight !== 0 || words.textContent !== "" : r.height < 12 || r.bottom > el.clientHeight + 1) throw new Error(`${el.dataset.place} (${failed ? "failed" : "preparing"}): ${el.clientHeight} px for ${Math.round(r.height)} px of ${JSON.stringify(words.textContent)}`);
  }
};

export const PART_PLACE_STORIES: GalleryStory[] = (["light", "dark"] as const).flatMap((look) => [false, true].map((failed): GalleryStory => ({
  id: `part-place/${failed ? "not-started" : "preparing"}-${look}`,
  title: failed ? `A plugin's part that couldn't start, ${look}` : `A plugin's part whose page is still being built, ${look}: a sentence where there is room, nothing for a button`,
  width: 460, height: failed ? 290 : 390, theme: `base-${look}`, ready: ready(failed), render: () => <Places failed={failed} />,
})));
