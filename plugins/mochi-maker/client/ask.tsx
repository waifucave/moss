import { kitText as viewText } from "@waifucave/moss-plugin-sdk/ui";
// The panel's own question before a folder or a file is picked. MOSS opens its picker only for the page the person's press
// landed in, and the editor's menus are in a frame of their own: so the panel asks, and the press on its button opens the picker.
// It comes when the folder is needed, so a render that took a minute can't be too late for it either.
import { useEffect, useRef } from "react";
import { appearanceOf } from "../../../vendor/craft/host-theme";
import { quiet } from "./controls";

/** `careful`: a yes loses something, so Cancel has the keyboard. */
export interface Ask { text: string; button: string; careful?: true }

/** Asks, and does `go` inside the person's press; undefined when they said no. */
export type PressFor = <T>(ask: Ask, go: () => Promise<T>) => Promise<T | undefined>;

export interface Asking extends Ask { yes(): void; no(): void }

/** `show` draws the question that is open (undefined: none). A new question takes the place of an open one, which is then a no. */
export function pressFor(show: (asking: Asking | undefined) => void): PressFor {
  let open: Asking | undefined;
  return (ask, go) => {
    open?.no();
    return new Promise((resolve, reject) => {
      const end = () => { if (open === mine) { open = undefined; show(undefined); } };
      const mine: Asking = {
        ...ask,
        // The picker is asked for here, in the press itself.
        yes: () => { const picked = go(); end(); picked.then(resolve, reject); },
        no: () => { end(); resolve(undefined); },
      };
      open = mine;
      show(mine);
    });
  };
}

export function AskCard({ asking, tokens }: { asking: Asking; tokens: Readonly<Record<string, string | number>> }) {
  const yes = useRef<HTMLButtonElement | null>(null), no = useRef<HTMLButtonElement | null>(null);
  useEffect(() => (asking.careful ? no : yes).current?.focus(), [asking]);
  const look = quiet(appearanceOf(tokens) === "dark"), ink = (name: keyof typeof look) => String(tokens[look[name]] ?? "");
  const button = { border: 0, borderRadius: 8, height: 30, padding: "0 12px", font: "inherit", cursor: "pointer" } as const;
  return (
    <div
      onKeyDown={(e) => { if (e.key === "Escape") asking.no(); }}
      style={{ position: "absolute", inset: 0, zIndex: 1, display: "grid", placeItems: "center", padding: 10, background: `color-mix(in srgb, ${ink("ground")} 60%, transparent)` }}
    >
      <div
        role="dialog" aria-label={asking.text} data-mochi-ask=""
        style={{ width: "min(320px, 100%)", boxSizing: "border-box", padding: 16, borderRadius: 14, background: ink("card"), color: ink("text"), fontSize: 13, boxShadow: "0 1px 2px #00000022, 0 8px 24px #00000022" }}
      >
        <p style={{ margin: "0 0 14px" }}>{asking.text}</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
          <button ref={no} type="button" onClick={asking.no} style={{ ...button, background: ink("field"), color: ink("text") }}>{viewText("moss.kit.editor.cancel")}</button>
          <button ref={yes} type="button" onClick={asking.yes} style={{ ...button, background: ink("main"), color: ink("main-ink"), fontWeight: 600 }}>{asking.button}</button>
        </div>
      </div>
    </div>
  );
}
