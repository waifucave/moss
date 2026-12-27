import { windowText } from "../window-text";
// The small parts MOSS's own pages share (Settings' MOSS-only tabs, a bot's panel): a titled section, and the lines for a read on its way.
import type { ReactNode } from "react";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";

/** `note`: a short line that stays visible (a warning: lost, cost, shared). `help`: what is useful but not needed, behind the question mark beside the title. */
export function Card(props: { title: string; children: ReactNode; note?: string; help?: string; id?: string }) {
  return (
    <section className="settings-section" {...(props.id !== undefined ? { "data-settings": props.id } : {})}>
      <h2>{props.title}{props.help !== undefined ? <HelpMark text={props.help} /> : null}</h2>
      {props.note !== undefined ? <p className="muted small ma2-note">{props.note}</p> : null}
      {props.children}
    </section>
  );
}

export function Waiting(props: { what: string }) {
  return <p className="muted">{windowText("moss.bots.loadingThe")} {props.what}…</p>;
}

/** A read still on its way: draws nothing, and says so (`data-loading`), so what is pressed below it is pressed once the
 *  page has its final shape (a card arriving above a button moves it from under a press: row 107's miss). */
export function Pending() {
  return <span data-loading hidden />;
}
