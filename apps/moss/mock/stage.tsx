// The mockup's own page: a Mac window and an iPad next to each other, drawn to one scale, each holding MOSS's real window (app.tsx) in a
// page of its own, so every size counts as it would there. What is chosen above them stays in the address.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

export type Mode = "full" | "window" | "third";
/** What a device's page is told. */
export interface Setup { theme: "light" | "dark"; keyboard: boolean; shortcuts: boolean; mode: Mode }
interface Choice { show: "both" | "mac" | "ipad"; look: "light" | "dark"; mac: "usual" | "small"; ipad: "11" | "13"; turn: "wide" | "tall"; mode: Mode; keyboard: "on" | "off"; shortcuts: "off" | "on"; scale: "fit" | "real" }

const FIRST: Choice = { show: "both", look: "light", mac: "usual", ipad: "11", turn: "wide", mode: "full", keyboard: "on", shortcuts: "off", scale: "fit" };
const PICKS: { key: keyof Choice; name: string; of: [value: string, words: string][] }[] = [
  { key: "show", name: "Show", of: [["both", "Both"], ["mac", "Mac"], ["ipad", "iPad"]] },
  { key: "look", name: "Look", of: [["light", "Light"], ["dark", "Dark"]] },
  { key: "mac", name: "Mac window", of: [["usual", "Usual"], ["small", "Small"]] },
  { key: "ipad", name: "iPad", of: [["11", "11 inch"], ["13", "13 inch"]] },
  { key: "turn", name: "Held", of: [["wide", "Wide"], ["tall", "Tall"]] },
  { key: "mode", name: "On the iPad", of: [["full", "Full screen"], ["window", "Narrow window"], ["third", "A third"]] },
  { key: "keyboard", name: "Keyboard", of: [["on", "Attached"], ["off", "None"]] },
  { key: "shortcuts", name: "Shortcuts", of: [["off", "Hidden"], ["on", "Shown"]] },
  { key: "scale", name: "Scale", of: [["fit", "Fit"], ["real", "Real size"]] },
];
const MACS = { usual: { w: 1180, h: 780 }, small: { w: 760, h: 600 } };
const IPADS = { "11": { w: 1210, h: 834 }, "13": { w: 1376, h: 1032 } };
const RIM = 16, GAP = 44;

function fromAddress(): Choice {
  const said = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  const ok = PICKS.flatMap((p) => (p.of.some(([v]) => v === said[p.key]) ? [[p.key, said[p.key]]] : []));
  return { ...FIRST, ...(Object.fromEntries(ok) as Partial<Choice>) };
}

function Screen({ device, setup, style }: { device: "mac" | "ipad"; setup: Setup; style: React.CSSProperties }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const now = useRef(setup);
  now.current = setup;
  const say = (): void => frame.current?.contentWindow?.postMessage(now.current, location.origin);
  useEffect(say, [setup.theme, setup.keyboard, setup.shortcuts, setup.mode]);
  useEffect(() => {
    const ready = (e: MessageEvent<{ ready?: string }>): void => { if (e.origin === location.origin && e.data?.ready === device) say(); };
    window.addEventListener("message", ready);
    return () => window.removeEventListener("message", ready);
  }, [device]);
  return <iframe ref={frame} title={device === "mac" ? "MOSS on a Mac" : "MOSS on an iPad"} src={`/app?device=${device}`} style={style} />;
}

function Mac({ c }: { c: Choice }) {
  const { w, h } = MACS[c.mac];
  return (
    <div className="mac" style={{ width: w, height: h }}>
      <Screen device="mac" setup={{ theme: c.look, keyboard: true, shortcuts: false, mode: "full" }} style={{ inset: 0 }} />
      <span className="lights" aria-hidden="true"><i /><i /><i /></span>
    </div>
  );
}

const ipadSize = (c: Choice): { w: number; h: number } => { const { w, h } = IPADS[c.ipad]; return c.turn === "wide" ? { w, h } : { w: h, h: w }; };

/** Where MOSS stands on the iPad's screen. */
function placeOf(c: Choice): { left: number; top: number; width: number; height: number } {
  const { w, h } = ipadSize(c);
  if (c.mode === "full") return { left: 0, top: 0, width: w, height: h };
  if (c.mode === "third") return { left: 0, top: 0, width: Math.round(w / 3) - 4, height: h };
  const width = Math.min(620, w - 120), height = Math.min(700, h - 150);
  return { left: Math.round((w - width) / 2), top: 56, width, height };
}

function IPad({ c }: { c: Choice }) {
  const { w, h } = ipadSize(c);
  const at = placeOf(c);
  return (
    <div className="ipad" style={{ width: w + 2 * RIM, height: h + 2 * RIM }}>
      <div className="ipad__screen" data-mode={c.mode} data-look={c.look} style={{ width: w, height: h }}>
        {c.mode === "third" ? <div className="ipad__other" style={{ left: at.width + 8 }}>Another app</div> : null}
        <div className="ipad__app" style={at}>
          <Screen device="ipad" setup={{ theme: c.look, keyboard: c.keyboard === "on", shortcuts: c.shortcuts === "on", mode: c.mode }} style={{ inset: 0 }} />
          {c.mode !== "full" ? <span className="dots" aria-hidden="true" style={{ top: c.mode === "third" ? 38 : 12 }}><i /><i /><i /></span> : null}
        </div>
        <div className="ipad__status" aria-hidden="true"><span>9:41 &nbsp;Tue Jan 6</span><span>100%</span></div>
        <div className="ipad__home" aria-hidden="true" />
      </div>
    </div>
  );
}

function Stage() {
  const [c, setC] = useState(fromAddress);
  const room = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1200, h: 700 });
  useEffect(() => { const back = (): void => setC(fromAddress()); window.addEventListener("hashchange", back); return () => window.removeEventListener("hashchange", back); }, []);
  useLayoutEffect(() => {
    const seen = new ResizeObserver(([e]) => setSize({ w: e!.contentRect.width, h: e!.contentRect.height }));
    seen.observe(room.current!);
    return () => seen.disconnect();
  }, []);
  const pick = (key: keyof Choice, value: string): void => {
    const next = { ...c, [key]: value } as Choice;
    setC(next);
    history.replaceState(null, "", `#${new URLSearchParams({ ...next })}`);
  };
  const mac = c.show !== "ipad" ? MACS[c.mac] : undefined;
  const pad = c.show !== "mac" ? ipadSize(c) : undefined;
  // Next to each other or one above the other: whichever shows them larger in the room there is.
  const padW = pad !== undefined ? pad.w + 2 * RIM : 0, padH = pad !== undefined ? pad.h + 2 * RIM : 0;
  const gap = mac !== undefined && pad !== undefined ? GAP : 0;
  const row = { w: (mac?.w ?? 0) + padW + gap, h: Math.max(mac?.h ?? 0, padH) };
  const column = { w: Math.max(mac?.w ?? 0, padW), h: (mac?.h ?? 0) + padH + gap };
  const fit = (of: { w: number; h: number }): number => Math.min(1, (size.w - 48) / of.w, (size.h - 40) / of.h);
  const stacked = fit(column) > fit(row);
  const { w, h } = stacked ? column : row;
  const scale = c.scale === "real" ? 1 : fit({ w, h });
  return (
    <>
      <header>
        {PICKS.map((p) => (
          <fieldset key={p.key}>
            <legend>{p.name}</legend>
            {p.of.map(([value, words]) => <label key={value}><input type="radio" name={p.key} checked={c[p.key] === value} onChange={() => pick(p.key, value)} />{words}</label>)}
          </fieldset>
        ))}
      </header>
      <div className="room" ref={room}>
        <div style={{ width: w * scale, height: h * scale }}>
          <div className="devices" style={{ width: w, height: h, gap: GAP, flexDirection: stacked ? "column" : "row", scale: String(scale) }}>
            {mac !== undefined ? <Mac c={c} /> : null}
            {pad !== undefined ? <IPad c={c} /> : null}
          </div>
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById("stage")!).render(<Stage />);
