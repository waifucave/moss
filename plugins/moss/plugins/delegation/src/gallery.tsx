// The "Other apps" section in light and dark, for the gallery (rendered to PNGs in CI, never on a desk).
import type { ReactElement, ReactNode } from "react";
import { DelegationView } from "./DelegationView";
import { t } from "./strings";

export interface DelegationStory {
  id: string;
  title: string;
  width: number;
  height: number;
  theme?: string;
  render: () => ReactNode;
}

function Page({ children }: { children: ReactNode }): ReactElement {
  return (
    <div style={{ boxSizing: "border-box", width: "100%", height: "100%", padding: 24, background: "var(--moss-color-surface, #FFFFFF)", overflow: "hidden" }}>
      <h3 style={{ margin: "0 0 12px", font: "400 15px var(--moss-font-sans, system-ui, sans-serif)", color: "var(--moss-color-text, #1C1B22)" }}>{t("moss.delegation.title")}</h3>
      {children}
    </div>
  );
}

const COMMAND = "/Users/sam/.moss/bin/daemon/moss-core";
// A home moved to another disk: a long path with a space, to show the lines wrap and the shell lines quote it.
const LONG_COMMAND = "/Volumes/Work Disk/home-folders/sam/.moss/bin/daemon/moss-core";

export const DELEGATION_STORIES: DelegationStory[] = [
  { id: "delegation/settings-light", title: "Settings → Other apps, with the engine's command, light", width: 720, height: 1720, theme: "base-light", render: () => <Page><DelegationView command={COMMAND} copy={() => undefined} /></Page> },
  { id: "delegation/settings-dark", title: "Settings → Other apps, with the engine's command (a long path with a space), dark", width: 720, height: 1720, theme: "base-dark", render: () => <Page><DelegationView command={LONG_COMMAND} copy={() => undefined} /></Page> },
  { id: "delegation/settings-plain-light", title: "Settings → Other apps, no command reported (plain moss), light", width: 720, height: 1720, theme: "base-light", render: () => <Page><DelegationView copy={() => undefined} /></Page> },
  { id: "delegation/settings-plain-dark", title: "Settings → Other apps, no command reported (plain moss), dark", width: 720, height: 1720, theme: "base-dark", render: () => <Page><DelegationView copy={() => undefined} /></Page> },
];
