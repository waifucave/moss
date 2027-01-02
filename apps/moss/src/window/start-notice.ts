// What the start page's card says while MOSS isn't its engine's release: main's words for it (release.ts `releaseBanner`), with the button that helps.
import type { StartNotice } from "@waifucave/moss-plugin-sdk/start";
import type { MossView } from "../shared/view";

export function startNotice(view: Pick<MossView, "connection" | "update">, install: () => void): StartNotice | undefined {
  const { kind, title, reason } = view.connection;
  if (title === undefined || reason === undefined || (kind !== "behind" && kind !== "connecting" && kind !== "starting-engine")) return undefined;
  const button = view.update?.button;
  return { title, line: reason, others: view.connection.asks === true, ...(button !== undefined ? { action: { label: button, run: install } } : {}) };
}
