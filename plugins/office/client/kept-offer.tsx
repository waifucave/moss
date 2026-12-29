// "Plan.docx has changes from 14:32 that weren't saved.": the panel's question when the file it opened has a copy of unsaved work (kept.ts). It lies over the
// document and takes no key: somebody may be typing as it comes, and what they type goes on into the document (the question then waits, kept.ts).
import type { CSSProperties } from "react";
import { kitText, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";

/** When a copy is from: the hour, with its day when that isn't today. */
export function keptWhen(at: number, now = Date.now()): string {
  const then = new Date(at), hour = { hour: "numeric", minute: "2-digit" } as const;
  return then.toDateString() === new Date(now).toDateString() ? then.toLocaleTimeString(windowLanguage(), hour) : then.toLocaleString(windowLanguage(), { month: "short", day: "numeric", ...hour });
}
/** What a panel says once its work came back by itself. */
export const keptBack = (at: number): string => kitText("moss.kit.editor.keptBack", { time: keptWhen(at) });

const button: CSSProperties = { flex: "none", height: 30, padding: "0 12px", border: 0, borderRadius: 8, font: "inherit", cursor: "pointer" };

export function KeptOffer({ offer, why, onKeep, onDiscard }: { offer: { name: string; at: number; changed?: true; stopped?: true } | undefined; /** "Keep" didn't work, and why (for the log of a test; the person reads that it didn't). */ why?: string; onKeep(): void; onDiscard(): void }) {
  if (offer === undefined) return null;
  const text = [kitText("moss.kit.editor.keptOffer", { name: offer.name, time: keptWhen(offer.at) }), ...(offer.changed === true ? [kitText("moss.kit.editor.keptChanged")] : []), ...(offer.stopped === true ? [kitText("moss.kit.editor.keptStopped")] : [])].join(windowLanguage().startsWith("ja") ? "" : " ");
  return (
    <PanelAsk text={text} data={{ "data-kept-offer": offer.name }} {...(why !== undefined ? { why: kitText("moss.kit.editor.keptFailed") } : {})}
      other={{ label: kitText("moss.kit.editor.discard"), press: onDiscard, data: { "data-kept-discard": "" } }} main={{ label: kitText("moss.kit.editor.keep"), press: onKeep, data: { "data-kept-keep": "" } }} />
  );
}

interface AskButton { label: string; press(): void; data?: Record<`data-${string}`, string> }

/** A question over a panel's document, with its two answers. */
export function PanelAsk({ text, why, other, main, data }: { text: string; why?: string; other: AskButton; main: AskButton; data?: Record<`data-${string}`, string> }) {
  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 5, display: "grid", placeItems: "center", padding: 12, background: "color-mix(in srgb, var(--moss-color-canvas, #fff) 60%, transparent)" }}>
      <div role="alertdialog" aria-label={text} {...data} style={{
        width: "min(340px, 100%)", boxSizing: "border-box", padding: 16, borderRadius: 14, fontSize: 13, lineHeight: 1.45, overflowWrap: "anywhere",
        background: "var(--moss-color-float, #fff)", color: "var(--moss-color-text, #1f1f1f)", border: "1px solid var(--moss-color-hairline, rgba(127,127,127,.25))", boxShadow: "var(--moss-shadow-float, 0 8px 24px #00000022)",
      }}>
        <p style={{ margin: "0 0 14px" }}>{text}</p>
        {why !== undefined ? <p role="alert" style={{ margin: "0 0 14px" }}>{why}</p> : null}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" {...other.data} onClick={other.press} style={{ ...button, background: "var(--moss-color-control, #ececec)", color: "inherit" }}>{other.label}</button>
          <button type="button" {...main.data} onClick={main.press} style={{ ...button, background: "var(--moss-color-accent-fill, #1f1f1f)", color: "var(--moss-color-accent-contrast, #fff)", fontWeight: 600 }}>{main.label}</button>
        </div>
      </div>
    </div>
  );
}
