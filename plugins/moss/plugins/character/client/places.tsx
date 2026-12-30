// The figure's panel beside a session (MOSS Code's window, the `panel` spot under a key of its own), with the quick switch that puts it
// on the screen as well. Its window on the screen is `screen.tsx`.
import type { EntryProps } from "@waifucave/moss-plugin-sdk";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useSetting } from "./choice";
import { Figure } from "./figure";
import { S } from "./strings";

export function FigurePanel({ props }: EntryProps<{ app?: string; session?: string }>) {
  const api = usePluginApi();
  const on = useSetting<boolean>("onScreen") === true;
  return (
    <div className="cl-figure-panel">
      <Figure place="panel" {...(typeof props.session === "string" ? { session: props.session } : {})} />
      <button type="button" className="cl-figure-panel__screen" aria-pressed={on} onClick={() => void api.settings.set("onScreen", !on).catch(() => undefined)}>{S.onScreen}</button>
    </div>
  );
}
