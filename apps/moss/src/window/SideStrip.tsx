// The strip on the right: the bots' strip mirrored, with what belongs to the open bot (its screen, another computer's screen, its memory,
// its settings). It takes the bots' place: while it stands open the bots are away. It starts wide enough for each
// entry's name beside its icon; an entry that shows something widens it and leaves the icons.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import * as T from "../../../../plugins/moss/plugins/shell/client/panel-tabs";
import { ENVIRONMENT_SCREEN, SidePanel, type EnvironmentTab } from "./panel/SidePanel";
import type { BotRow } from "../shared/view";

export type SideEntry = "screen" | "environment" | "memory";
const ENTRIES: { id: SideEntry; name: string; icon: "monitor" | "devices" | "memory"; kind: string }[] = [
  { id: "screen", name: "Screen", icon: "monitor", kind: "screen" },
  { id: "environment", name: "Another computer", icon: "devices", kind: ENVIRONMENT_SCREEN },
  { id: "memory", name: "Memory", icon: "memory", kind: "memory" },
];

export function SideStrip(props: { open: boolean; at?: SideEntry; bot: BotRow; environment: EnvironmentTab; onAt: (to: SideEntry | undefined) => void; onSettings: () => void }) {
  const shown = props.open ? ENTRIES.find((e) => e.id === props.at) : undefined;
  return (
    <aside className="side" aria-label={`More of ${props.bot.name}`} inert={!props.open}>
      {shown !== undefined ? (
        <section className="side__page">
          <h2>{shown.name}</h2>
          <SidePanel key={`${props.bot.id}-${shown.id}`} bot={props.bot} environment={props.environment} kept={new Map([[props.bot.id, T.front(T.fromKinds([shown.kind]), shown.kind)]])} onClose={() => props.onAt(undefined)} />
        </section>
      ) : null}
      <nav className="side__rail">
        {ENTRIES.map((e) => (
          <button key={e.id} type="button" className="rail-button" aria-label={e.name} title={e.name} aria-pressed={props.at === e.id} onClick={() => props.onAt(props.at === e.id ? undefined : e.id)}>
            <MossIcon name={e.icon} size={22} /><span aria-hidden="true">{e.name}</span>
          </button>
        ))}
        <button type="button" className="rail-button side__last" aria-label={`${props.bot.name}'s settings`} title={`${props.bot.name}'s settings`} onClick={props.onSettings}><MossIcon name="controls" size={22} /><span aria-hidden="true">Settings</span></button>
      </nav>
    </aside>
  );
}

/** The button at the very corner that opens it. */
export function SideButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  return <button type="button" className="round-button" aria-label={open ? "Close the sidebar" : "Open the sidebar"} title="Sidebar" aria-expanded={open} onClick={onOpen}><MossIcon name="panel" size={22} /></button>;
}
