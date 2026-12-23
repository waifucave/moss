// The mockup's own page: a Mac window that holds MOSS's real window (app.tsx) in a page of its own, so every size counts as it would
// there. What is chosen above it stays in the address. The iPad and the iPhone are looked at in the iOS Simulator, with the real app.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

/** What the window's page is told. */
export interface Setup { theme: "light" | "dark"; /** One bar across the window's top, a try. */ bar?: boolean }
interface Choice { look: "light" | "dark"; mac: "usual" | "small"; bar: "off" | "on"; scale: "fit" | "real" }

const FIRST: Choice = { look: "light", mac: "usual", bar: "off", scale: "fit" };
const PICKS: { key: keyof Choice; name: string; of: [value: string, words: string][] }[] = [
  { key: "look", name: "Look", of: [["light", "Light"], ["dark", "Dark"]] },
  { key: "mac", name: "Window", of: [["usual", "Usual"], ["small", "Small"]] },
  { key: "bar", name: "Top bar", of: [["off", "Off"], ["on", "On"]] },
  { key: "scale", name: "Scale", of: [["fit", "Fit"], ["real", "Real size"]] },
];
const MACS = { usual: { w: 1180, h: 780 }, small: { w: 760, h: 600 } };

function fromAddress(): Choice {
  const said = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  const ok = PICKS.flatMap((p) => (p.of.some(([v]) => v === said[p.key]) ? [[p.key, said[p.key]]] : []));
  return { ...FIRST, ...(Object.fromEntries(ok) as Partial<Choice>) };
}

function Screen({ setup }: { setup: Setup }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const now = useRef(setup);
  now.current = setup;
  const say = (): void => frame.current?.contentWindow?.postMessage(now.current, location.origin);
  useEffect(say, [setup.theme, setup.bar]);
  useEffect(() => {
    const ready = (e: MessageEvent<{ ready?: boolean }>): void => { if (e.origin === location.origin && e.data?.ready === true) say(); };
    window.addEventListener("message", ready);
    return () => window.removeEventListener("message", ready);
  }, []);
  return <iframe ref={frame} title="MOSS on a Mac" src="/app" style={{ inset: 0 }} />;
}

function Mac({ c }: { c: Choice }) {
  const { w, h } = MACS[c.mac];
  return (
    <div className="mac" style={{ width: w, height: h }}>
      <Screen setup={{ theme: c.look, bar: c.bar === "on" }} />
      <span className="lights" data-bar={c.bar === "on" ? "" : undefined} aria-hidden="true"><i /><i /><i /></span>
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
  const { w, h } = MACS[c.mac];
  const scale = c.scale === "real" ? 1 : Math.min(1, (size.w - 48) / w, (size.h - 40) / h);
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
          <div className="devices" style={{ width: w, height: h, scale: String(scale) }}><Mac c={c} /></div>
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById("stage")!).render(<Stage />);
